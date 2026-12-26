// `capcut link` and `--project` (glossary 초안 연결, 소리 기록, #1533): the Fishcut project is the record of what a CapCut
// draft was made from, so a draft that Fishcut makes or edits is linked to a project, and the sounds the draft plays
// are recorded in it with where each came from.
//   capcut link <draft> --project <dir>        link, and record every sound the draft plays (a backfill)
//   capcut show <draft> --project <dir>        the project's references, analysis notes and the draft's sounds
//   any edit command with --project <dir>      after the write, the same link-and-record on the draft it wrote
// One routine, `linkDraft`, does the link and the records, so the backfill and the edits cannot differ. The project is
// written through the daemon (`draft.link`, one history entry, undo takes it back); the show reads `document.json`
// without the daemon, as `capcut show` of a draft does. The core command takes plain data: this module hashes the
// files and reads the local sound kit's manifest, which a command may not.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { mainTimelinePath } from "@fishcut/core/capcut/draft-folder";
import {
	type DraftAudio,
	draftAudiosOf,
	type KitEntry,
	kitManifestPath,
	parseKitManifest,
	type SoundLookups,
	soundRecordsOf,
} from "@fishcut/core/capcut/draft-sounds";
import { canonicalPath } from "@fishcut/core/capcut/draft-sync";
import {
	type DraftLink,
	type DraftSound,
	parseDocument,
	referenceAssets,
	referenceNotes,
	type VideoDocument,
} from "@fishcut/core/document";
import { sha256FileSync } from "@fishcut/core/file-hash";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { causeText, replaceControlChars } from "@fishcut/core/providers";
import { DaemonClient, defaultEndpoint, failure } from "../client.ts";
import { userPath } from "./engine.ts";

const DOCUMENT_FILE = "document.json";

export interface ProvenanceFlags {
	/** The Fishcut project folder, as typed. */
	readonly project: string;
	readonly cwd: string;
	readonly dataDir?: string | undefined;
	readonly socket?: string | undefined;
	readonly notice?: ((line: string) => void) | undefined;
}

/** sha256 of a file, read in pieces (a reference video can be large); undefined when it cannot be read. */
export function sha256File(path: string): string | undefined {
	try {
		return sha256FileSync(path);
	} catch {
		return undefined;
	}
}

/** The local sound kit of this computer (an absent or turned-off kit is no kit, not an error). */
export function kitLookup(
	env: { readonly [name: string]: string | undefined } = process.env,
	home: string = homedir(),
	notice?: (line: string) => void,
): (sha256: string) => KitEntry | undefined {
	const path = kitManifestPath(env, home);
	let table: Map<string, KitEntry> | undefined;
	if (path !== undefined && existsSync(path)) {
		try {
			table = parseKitManifest(readFileSync(path, "utf8"));
		} catch (error) {
			notice?.(
				`the local sound kit's list ${path} cannot be read, so no sound is matched to it (${causeText(error)})`,
			);
		}
	}
	return (sha) => table?.get(sha);
}

/** The draft's own facts for the link: its canonical folder, its name and id, and the sounds its segments play. */
export function readDraftSounds(root: string): {
	readonly path: string;
	readonly name: string;
	readonly draftId: string | undefined;
	readonly audios: DraftAudio[];
} {
	const path = canonicalPath(root);
	let timeline: unknown;
	try {
		timeline = JSON.parse(
			readFileSync(join(path, mainTimelinePath(path)), "utf8"),
		);
	} catch (e) {
		throw failure(
			"not_found",
			`${root} is not a readable CapCut draft folder: ${e instanceof Error ? e.message : String(e)}`,
			{ next: ["capcut", "--help"] },
		);
	}
	const id = (timeline as { id?: unknown } | null)?.id;
	return {
		path,
		name: basename(path),
		draftId: typeof id === "string" && id !== "" ? id : undefined,
		audios: draftAudiosOf(timeline, path),
	};
}

/** The project folder as typed, checked to hold a document. */
function projectDir(flags: ProvenanceFlags): string {
	const dir = userPath(flags.project, flags.cwd);
	if (!existsSync(join(dir, DOCUMENT_FILE)))
		throw failure(
			"not_found",
			`no ${DOCUMENT_FILE} in ${dir}: --project takes a Fishcut project folder`,
			{ next: ["capcut", "--help"] },
		);
	return dir;
}

export interface LinkResult {
	readonly project: { readonly id: string; readonly path: string };
	readonly draft: string;
	readonly name: string;
	/** False when the project already held exactly this (no history entry was made). */
	readonly changed: boolean;
	readonly added: readonly string[];
	readonly updated: readonly string[];
	readonly unchanged: readonly string[];
	readonly sounds: readonly DraftSound[];
}

const sameFacts = (a: DraftSound, b: DraftSound): boolean =>
	JSON.stringify({ ...a, recorded_at: "" }) ===
	JSON.stringify({ ...b, recorded_at: "" });

/**
 * Links the draft to the project and records its sounds. A sound the project already holds keeps its first
 * `recorded_at`; a sound the draft no longer plays stays recorded (the video was made from it).
 */
export async function linkDraft(
	draftInput: string,
	flags: ProvenanceFlags,
	lookups: Pick<SoundLookups, "hash" | "kit"> = {
		hash: sha256File,
		kit: kitLookup(process.env, homedir(), flags.notice),
	},
): Promise<LinkResult> {
	const dir = projectDir(flags);
	const draft = readDraftSounds(userPath(draftInput, flags.cwd));
	const client = new DaemonClient(
		defaultEndpoint({
			...(flags.dataDir ? { dataDir: flags.dataDir } : {}),
			...(flags.socket ? { socket: flags.socket } : {}),
		}),
	);
	await client.ensure({
		start: true,
		...(flags.notice ? { notice: flags.notice } : {}),
	});
	const opened = await client.requestOk("POST", "/api/projects/open", {
		path: dir,
	});
	const project = opened.project as { id: string; path?: string };
	const base = `/api/projects/${encodeURIComponent(project.id)}`;
	const doc = (await client.requestOk("GET", base)).doc as VideoDocument;
	const linkBefore = doc.draft_links?.find((l) => l.path === draft.path);
	const hashes = new Map<string, string>();
	const unreadable: string[] = [];
	for (const audio of draft.audios) {
		const hash = lookups.hash(audio.path);
		if (hash === undefined) unreadable.push(audio.path);
		else hashes.set(audio.path, hash);
	}
	if (unreadable.length > 0)
		throw failure(
			"provenance_unreadable",
			`could not read ${unreadable.length} sound file${unreadable.length === 1 ? "" : "s"} while recording the draft provenance`,
			{ details: { paths: unreadable } },
		);
	const sounds = soundRecordsOf(
		draft.audios,
		doc,
		{
			...lookups,
			hash: (path) => hashes.get(path),
		},
		new Date().toISOString(),
	);
	const known = new Map((linkBefore?.sounds ?? []).map((s) => [s.key, s]));
	const added: string[] = [];
	const updated: string[] = [];
	const unchanged: string[] = [];
	for (const s of sounds) {
		const old = known.get(s.key);
		if (!old) added.push(s.key);
		else if (sameFacts(old, s)) unchanged.push(s.key);
		else updated.push(s.key);
	}
	await client.requestOk("POST", `${base}/apply`, {
		commands: [
			{
				type: "draft.link",
				params: {
					path: draft.path,
					name: draft.name,
					...(draft.draftId === undefined ? {} : { draft_id: draft.draftId }),
					linked_at: new Date().toISOString(),
					sounds,
				},
			},
		],
		actor: "ai",
		label: "초안 연결",
	});
	const final = (await client.requestOk("GET", base)).doc as VideoDocument;
	const linkAfter = final.draft_links?.find((l) => l.path === draft.path);
	return {
		project: { id: project.id, path: project.path ?? dir },
		draft: draft.path,
		name: draft.name,
		changed: JSON.stringify(linkBefore) !== JSON.stringify(linkAfter),
		added,
		updated,
		unchanged,
		sounds: linkAfter?.sounds ?? sounds,
	};
}

const clean = (v: string | undefined): string =>
	v ? replaceControlChars(v) : "";

/** The one-line meaning of a sound's origin. */
export function originLine(s: DraftSound, doc?: VideoDocument): string {
	const src = s.source;
	switch (s.origin) {
		case "reference": {
			const asset = doc?.assets.find((a) => a.id === s.reference_id);
			return `the sound of reference ${clean(s.reference_id) || "?"}${asset?.name ? ` (${clean(asset.name)})` : ""}`;
		}
		case "library":
		case "fetched":
			return [
				`${s.origin === "library" ? "kit" : "fetched"}${src?.id ? ` ${clean(src.id)}` : ""}`,
				src?.title ? `"${clean(src.title)}"` : "",
				src?.author ? `by ${clean(src.author)}` : "",
				src?.license ? `license ${clean(src.license)}` : "",
				src?.url ? clean(src.url) : "",
			]
				.filter((x) => x !== "")
				.join(", ");
		default:
			return "a file of yours (no source known)";
	}
}

export function linkLines(r: LinkResult, doc?: VideoDocument): string[] {
	const lines = [
		`${r.changed ? "linked" : "already linked"} ${clean(r.name)} (${clean(r.draft)}) to project ${clean(r.project.path)}: ${r.sounds.length} sound${r.sounds.length === 1 ? "" : "s"} recorded (${r.added.length} new, ${r.updated.length} updated, ${r.unchanged.length} as before)`,
	];
	for (const s of r.sounds)
		lines.push(`    ${clean(s.name) || clean(s.key)}: ${originLine(s, doc)}`);
	return lines;
}

/** The project's document read from the file (the daemon saves every edit; no daemon is started to read). */
export function readProject(flags: ProvenanceFlags): {
	readonly dir: string;
	readonly doc: VideoDocument;
} {
	const dir = projectDir(flags);
	const parsed = parseDocument(readFileSync(join(dir, DOCUMENT_FILE), "utf8"), {
		kinds: createDefaultKinds(),
	});
	if (!parsed.ok)
		throw failure(
			"bad_request",
			`${DOCUMENT_FILE} of ${dir} is invalid: ${parsed.errors[0]?.path} ${parsed.errors[0]?.message}`,
			{ next: ["capcut", "--help"] },
		);
	return { dir, doc: parsed.doc };
}

export interface ProjectView {
	readonly project: { readonly name: string; readonly path: string };
	readonly references: readonly {
		readonly id: string;
		readonly name: string | null;
		readonly source_url: string | null;
		readonly uploader: string | null;
		readonly upload_date: string | null;
		readonly notes: number;
		readonly from_analysis: number;
	}[];
	readonly draft: DraftLink | null;
}

const str = (v: unknown): string | null =>
	typeof v === "string" && v !== "" ? v : null;

/** What the project records about a draft: its references with their notes, and the draft's link. */
export function projectView(
	doc: VideoDocument,
	dir: string,
	draftPath: string,
): ProjectView {
	return {
		project: { name: doc.name, path: dir },
		references: referenceAssets(doc).map((a) => {
			const notes = referenceNotes(doc, a.id);
			return {
				id: a.id,
				name: a.name ?? null,
				source_url: str(a.props.source_url),
				uploader: str(a.props.channel) ?? str(a.props.uploader),
				upload_date: str(a.props.upload_date),
				notes: notes.length,
				from_analysis: notes.filter((n) => n.author === "system").length,
			};
		}),
		draft: doc.draft_links?.find((l) => l.path === draftPath) ?? null,
	};
}

export function viewLines(
	v: ProjectView,
	doc: VideoDocument,
	draftPath: string,
): string[] {
	const lines = [
		`project ${clean(v.project.name)} (${clean(v.project.path)})`,
		v.references.length === 0
			? "references: none"
			: `references: ${v.references.length}`,
	];
	for (const r of v.references) {
		const from = [r.uploader, r.upload_date, r.source_url]
			.filter((x): x is string => x !== null)
			.map(clean)
			.join(" ");
		lines.push(
			`    ${clean(r.id)} ${clean(r.name ?? "")}${from ? ` from ${from}` : " (no link or uploader kept: it was added from a file)"}; ${r.notes} note${r.notes === 1 ? "" : "s"}${r.notes > 0 ? ` (${r.from_analysis} from analysis; read with: notes --reference ${clean(r.id)} --project ${clean(v.project.path)})` : ""}`,
		);
	}
	if (!v.draft) {
		lines.push(
			`draft ${clean(draftPath)} is not linked to this project (capcut link <draft> --project ${clean(v.project.path)})`,
		);
		return lines;
	}
	lines.push(
		`draft link: ${clean(v.draft.name)} linked ${clean(v.draft.linked_at)}; ${v.draft.sounds.length} sound${v.draft.sounds.length === 1 ? "" : "s"} recorded`,
	);
	for (const s of v.draft.sounds)
		lines.push(
			`    ${clean(s.name) || clean(s.key)}: ${originLine(s, doc)}${s.sha256 ? ` [sha256 ${s.sha256.slice(0, 12)}]` : " [file not readable when recorded]"}`,
		);
	return lines;
}
