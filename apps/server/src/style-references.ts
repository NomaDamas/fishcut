// 스타일 레퍼런스 넣기 (glossary, #1655, #2905): starting a project with a script style puts that style's references in,
// each as a copy of a video and of the notes on it, as a reference asset that sits on no track. The videos are
//  - the one the style was made from (`source_video`, a template made in 영상 분석): the reference of it in that video's
//    분석 프로젝트, and
//  - the saved discovery candidates that have the style attached (스타일 붙임), from their 받은 자리 (the project and
//    reference asset the video was downloaded into).
// A video that is both comes in once.
//
// The start is `frame.apply` with a `style` on a document that has no frame and no reference yet (the template card of
// the home screen and `create --frame F --style S` both send it through `POST /api/projects/:id/apply`), so the daemon
// does this after that command, wherever it came from. The rules:
//  - No network. Only what is stored on this machine is read: the discovery store, the analysis markers, the source
//    project's document and the video file it points at. A video that was never downloaded, or whose source project,
//    asset or file is gone or changed, is skipped with a reason; the start itself always succeeds.
//  - A video can be in several places. The person's own places (their analysis projects and 받은 자리) come before the
//    second copies a 프로젝트 묶음 brought; among them the one with the most notes, and the next one when its file is
//    not the recorded one.
//  - The source project is only read. An open project is read from memory; a closed one is read from its `document.json`
//    without opening it, so no lock is taken and nothing is written there.
//  - The document changes through commands only (`asset.add` with the reference asset, `note.add`, `note.resolve`),
//    never on a track. `note.add` gives the note the author of the batch, so a note keeps its author (a system analysis
//    note stays one, and a re-run of `reference.analyze` still replaces it): one batch per author, in this order: system
//    (the assets and the system notes), ai, human, then the resolves. Every batch has the group of the start, so one undo
//    takes the whole start back (frame, references and notes).
//  - The video file is cloned (copied where cloning is unsupported) into the project's import folder and placed like any
//    import (`placeImported`), after its sha256 matches what the source asset recorded.
//  - From a source that is an 분석 프로젝트 only the video comes over, however it was found (a marker, a 받은 자리, a
//    bundle's copy): no note, no resolve, and no text. It holds a stranger's video and words about it (speech, words on
//    screen, titles, notes of a bundle that call themselves the person's), and its chat has no shell or file tools so
//    that nothing in them gets run (`noBuiltinTools`). The new project's chat has those tools. The copy keeps the
//    numbers of the file and its video link read again; its title and channel are the template's own `source_video`, and
//    its file is renamed, since a download is named after the site's title. The report names neither its file nor its
//    folder, since an imported project's folder is named after the bundle's own text. A list of analyses that cannot be
//    read holds every source as one.
//  - From any other project the source asset's own facts and the notes are copied. The candidate's title and numbers are
//    API data with a 30-day limit and never go into a project. The 소리 분리 files and the rea-video 분석 묶음 stay in the source
//    project (a reference that was separated comes over without the three stem fields).
import {
	constants,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import type { Actor, Command, CommandInput } from "@fishcut/core/commands";
import type { DiscoveryCandidate } from "@fishcut/core/discovery";
import {
	type Asset,
	findAsset,
	type Note,
	newId,
	parseDocument,
	REFERENCE_KIND,
	referenceAssets,
	referenceNotes,
	type VideoDocument,
} from "@fishcut/core/document";
import { defined, type Json } from "@fishcut/core/kernel";
import { videoPage } from "@fishcut/core/project";
import {
	readStyleSourceVideo,
	type StyleSourceVideo,
} from "@fishcut/core/templates";
import { inside } from "./files.ts";
import {
	type AssetWorkspace,
	IMPORT_DIR,
	importName,
	placeImported,
} from "./import-file.ts";
import { hashFile } from "./media-cache.ts";
import { DOCUMENT_FILE, type Project } from "./project.ts";
import type { ProjectAnalysisStore } from "./project-analysis.ts";
import type { ProjectRegistry } from "./projects.ts";

/** History label of the entries the fill writes. */
export const STYLE_REFERENCES_LABEL = "스타일 레퍼런스 넣기";

/** The props a 소리 분리 leaves; they point into the source project's `media/stems`, which does not come along. */
const STEM_PROPS = ["vocals_path", "background_path", "separated_with"];
/** The numbers of a reference asset: all that its props give from an 분석 프로젝트, with the link read again. */
const FILE_NUMBERS = [
	"duration_us",
	"width",
	"height",
	"has_audio",
	"view_count",
];

/** What the fill asks about analyses: where they are, and whether a source project is one. */
type Analyses = Pick<ProjectAnalysisStore, "read" | "mayBeAnalysis">;

export type StyleReferenceSkipReason =
	/** The candidate has no 받은 자리: its video was never downloaded (or never linked). */
	| "not_downloaded"
	/** No 분석 프로젝트 here has the template's source video, as with a template received from someone else. */
	| "no_analysis"
	| "source_project_missing"
	| "source_unreadable"
	| "source_asset_missing"
	| "source_file_missing"
	| "source_file_changed"
	/** The commands were refused; nothing of this candidate was added. */
	| "rejected"
	| "failed";

/** Which video a row of the report is about. */
export interface StyleReferenceVideo {
	/** The saved candidate; absent for a template's source video that no tagged candidate is. */
	candidate_id?: string;
	/** Set on the video the script style was made from. */
	template_source?: true;
	/** `<platform>:<video id>` of that video, when the style records its link. */
	video_id?: string;
}

export interface StyleReferenceAdded extends StyleReferenceVideo {
	/** The new reference asset in the new project. */
	reference_id: string;
	name: string;
	notes: number;
	/** Where it came from. No folder for an 분석 프로젝트: an imported one is named after the bundle's own text. */
	from: { project_dir?: string; asset_id?: string };
}

export interface StyleReferenceSkipped extends StyleReferenceVideo {
	reason: StyleReferenceSkipReason;
	/** Where it stopped (a folder, a file, the refused command), in words for a person. */
	detail?: string;
}

/** What the start answers: the style, what came in, and what was skipped and why. */
export interface StyleReferenceReport {
	style: string;
	added: StyleReferenceAdded[];
	skipped: StyleReferenceSkipped[];
}

/** What the fill reads from the discovery store (a subset of `ReferenceDiscoveryService`). */
export interface StyleCandidates {
	styleCandidates(style: string): DiscoveryCandidate[];
}

/**
 * The script style a batch starts the document with: a `frame.apply` with a `style`, on a document that has no frame
 * and no reference yet. Undefined for any other batch (a later `frame.apply`, a batch without a style).
 */
export function startStyleOf(
	commands: CommandInput,
	doc: VideoDocument,
): string | undefined {
	if (doc.frame !== undefined) return undefined;
	if (doc.assets.some((a) => a.kind === REFERENCE_KIND)) return undefined;
	const list = Array.isArray(commands) ? commands : [commands as Command];
	for (const c of list) {
		const style = c.type === "frame.apply" ? c.params?.style : undefined;
		if (typeof style === "string" && style !== "") return style;
	}
	return undefined;
}

/** Absolute, symlinks resolved when the folder exists (as `ProjectRegistry` names an open project's folder). */
export const canonicalDir = (path: string): string => {
	const abs = resolve(path);
	try {
		return realpathSync(abs);
	} catch {
		return abs;
	}
};

interface Source {
	readonly dir: string;
	readonly asset: Asset;
	readonly notes: readonly Note[];
	readonly file: string;
	readonly sha256: string;
	/** The project is an 분석 프로젝트: only the video and its numbers come over. */
	readonly videoOnly: boolean;
}
interface Unusable {
	readonly ok: false;
	readonly reason: StyleReferenceSkipReason;
	readonly detail: string;
}
type Resolved = { readonly ok: true; readonly source: Source } | Unusable;

const unusable = (
	reason: StyleReferenceSkipReason,
	detail: string,
): Unusable => ({ ok: false, reason, detail });

/** A video that failed with `error`, in words for a person. */
const failedWith = (row: StyleReferenceVideo, error: unknown) => ({
	...row,
	reason: "failed" as const,
	detail: error instanceof Error ? error.message : String(error),
});

/** The document of a project folder, read without opening it: the open project's own, else `document.json`. */
export function readProjectDocument(
	projects: ProjectRegistry,
	dir: string,
):
	| { readonly ok: true; readonly doc: VideoDocument }
	| { readonly ok: false; readonly reason: "missing" | "unreadable" } {
	const open = projects.list().find((p) => p.dir === canonicalDir(dir));
	if (open) return { ok: true, doc: open.doc };
	const file = join(dir, DOCUMENT_FILE);
	if (!existsSync(file)) return { ok: false, reason: "missing" };
	try {
		const parsed = parseDocument(readFileSync(file, "utf8"), {
			kinds: projects.runner.kinds,
		});
		return parsed.ok
			? { ok: true, doc: parsed.doc }
			: { ok: false, reason: "unreadable" };
	} catch {
		return { ok: false, reason: "unreadable" };
	}
}

/** A reference asset of the project at `dir`, with its notes and the file it points at; why it cannot be used. */
function resolveAsset(
	analyses: Analyses,
	dir: string,
	doc: VideoDocument,
	assetId: string,
): Resolved {
	const videoOnly = analyses.mayBeAnalysis(doc.id);
	const place = placeOf(dir, videoOnly);
	const asset = findAsset(doc, assetId);
	if (!asset || asset.kind !== REFERENCE_KIND)
		return unusable(
			"source_asset_missing",
			`${madeId(assetId) ?? "the reference"} in ${place}`,
		);
	const source = asset.source;
	const file =
		source?.root === "project" ? inside(dir, source.path) : undefined;
	let isFile = false;
	try {
		// a symlink is not followed, and a folder on the way may not lead out of the project: the file is the project's own
		isFile =
			file !== undefined &&
			lstatSync(file).isFile() &&
			realpathSync(file).startsWith(`${realpathSync(dir)}${sep}`);
	} catch {}
	if (!file || !source || !isFile)
		return unusable(
			"source_file_missing",
			`${videoOnly ? "the file" : (source?.path ?? "(no file)")} of ${madeId(assetId) ?? "the reference"} in ${place}`,
		);
	return {
		ok: true,
		source: {
			dir,
			asset,
			notes: videoOnly ? [] : referenceNotes(doc, assetId),
			file,
			sha256: source.sha256,
			videoOnly,
		},
	};
}

const unreadable = (reason: "missing" | "unreadable", place: string) =>
	unusable(
		reason === "missing" ? "source_project_missing" : "source_unreadable",
		place,
	);

/** A source's folder as the report says it (see `StyleReferenceAdded.from`). */
const placeOf = (dir: string, videoOnly: boolean) =>
	videoOnly ? "an analysis project" : dir;

/** An asset id Fishcut made (`newId`), or undefined: one in a bundle's document can be words. */
const madeId = (id: string): string | undefined =>
	/^asset_[0-9a-f]{12}$/.test(id) ? id : undefined;

/** The reference asset a 받은 자리 names. */
function resolveDownload(
	analyses: Analyses,
	projects: ProjectRegistry,
	projectDir: string,
	assetId: string,
): Resolved {
	const dir = canonicalDir(projectDir);
	const read = readProjectDocument(projects, dir);
	return read.ok
		? resolveAsset(analyses, dir, read.doc, assetId)
		: // its document cannot say whether it is an analysis, so its folder is not named
			unreadable(read.reason, "the project it was downloaded into");
}

/**
 * Where the video a style was made from is in the 분석 프로젝트 of this computer: the person's own, and the second copies
 * a 프로젝트 묶음 brought. With a link it is the analysis of that video; without one (a video put in from a file) any
 * analysis that holds that very file.
 */
function analysisPlaces(
	projects: ProjectRegistry,
	analysis: Analyses,
	video: StyleSourceVideo,
	videoId: string | undefined,
	target: Project,
): { own: Resolved[]; copies: Resolved[] } {
	const own: Resolved[] = [];
	const copies: Resolved[] = [];
	const exact = (a: Asset) => a.source?.sha256 === video.sha256;
	for (const entry of analysis.read()) {
		if (entry.id === target.id) continue;
		if (videoId !== undefined && entry.video_id !== videoId) continue;
		const places = entry.copy ? copies : own;
		// the marker's folder is where it was last seen: an open project is found by its id wherever it is now, and a
		// closed one must still be that project, not one made later at the same path
		const open = projects.list().find((p) => p.id === entry.id);
		const dir = canonicalDir(open?.dir ?? entry.path);
		const read = readProjectDocument(projects, dir);
		if (!read.ok || read.doc.id !== entry.id) {
			// without a link, a project that cannot be read is not known to be this video's analysis
			if (videoId !== undefined)
				places.push(
					unreadable(read.ok ? "missing" : read.reason, placeOf(dir, true)),
				);
			continue;
		}
		const found = referenceAssets(read.doc)
			.filter(
				(a) =>
					exact(a) ||
					(videoId !== undefined &&
						videoPage(a.props.source_url)?.video_id === videoId),
			)
			.sort((a, b) => Number(exact(b)) - Number(exact(a)));
		if (found.length > 0)
			places.push(
				...found.map((a) => resolveAsset(analysis, dir, read.doc, a.id)),
			);
		else if (videoId !== undefined)
			places.push(
				unusable(
					"source_asset_missing",
					`no reference of the video in ${placeOf(dir, true)}`,
				),
			);
	}
	return { own, copies };
}

const ACTORS: readonly Actor[] = ["system", "ai", "human"];

/**
 * The commands that put one source reference into the new project, as batches in the order they must apply: the
 * assets and the system notes first, then the other authors' notes, then the resolves (a note is resolved by the actor
 * of its batch, so a resolve goes to the batch of whoever resolved it in the source).
 */
function batchesOf(
	assetCommand: Command,
	assetId: string,
	notes: readonly Note[],
): { actor: Actor; commands: Command[] }[] {
	const adds = new Map<Actor, Command[]>(ACTORS.map((a) => [a, []]));
	const resolves = new Map<Actor, Command[]>(ACTORS.map((a) => [a, []]));
	adds.get("system")?.push(assetCommand);
	for (const n of notes) {
		const id = newId("note");
		adds.get(n.author)?.push({
			type: "note.add",
			params: {
				id,
				text: n.text,
				at_us: n.at_us,
				...defined({ end_us: n.end_us }),
				reference_id: assetId,
			},
		});
		if (n.status === "resolved")
			resolves.get(n.resolution?.by ?? n.author)?.push({
				type: "note.resolve",
				params: { note_id: id, ...defined({ text: n.resolution?.text }) },
			});
	}
	return [
		...ACTORS.map((actor) => [actor, adds] as const),
		...ACTORS.map((actor) => [actor, resolves] as const),
	]
		.map(([actor, map]) => ({ actor, commands: map.get(actor) ?? [] }))
		.filter((b) => b.commands.length > 0);
}

/** A video the start should bring in: what the report calls it and every place this computer may hold it. */
interface Wanted {
	readonly row: StyleReferenceVideo;
	/** In order of trust: a later group is used only when no place of an earlier one works. */
	readonly places: readonly (readonly Resolved[])[];
	/** Why it is skipped when there is no place to look at. */
	readonly none: Unusable;
	/** Set on the template's video: what the style says about it, the only words for a copy from an analysis. */
	readonly video?: StyleSourceVideo;
}

interface Downloaded {
	readonly id: string;
	readonly places: readonly Resolved[];
}

const notDownloaded = () =>
	unusable(
		"not_downloaded",
		"no downloaded reference is recorded for this candidate (discover link)",
	);

/**
 * The video the style was made from, as one with the tagged candidates that are it (the same video id, or a download
 * that is the very file), and which candidates those are.
 */
function templateVideo(
	projects: ProjectRegistry,
	analysis: Analyses,
	video: StyleSourceVideo,
	candidates: readonly Downloaded[],
	target: Project,
): { wanted: Wanted; taken: ReadonlySet<Downloaded> } {
	const videoId = videoPage(video.url)?.video_id;
	const same = candidates.filter(
		(c) =>
			c.id === videoId ||
			c.places.some((r) => r.ok && r.source.sha256 === video.sha256),
	);
	const { own, copies } = analysisPlaces(
		projects,
		analysis,
		video,
		videoId,
		target,
	);
	return {
		wanted: {
			video,
			row: {
				template_source: true,
				...defined({
					candidate_id: (same.find((c) => c.id === videoId) ?? same[0])?.id,
					video_id: videoId,
				}),
			},
			places: [[...own, ...same.flatMap((c) => c.places)], copies],
			none:
				same.length > 0
					? notDownloaded()
					: unusable(
							"no_analysis",
							"no analysis project on this computer has the video this template was made from",
						),
		},
		taken: new Set(same),
	};
}

/**
 * Puts the references of `style` into the project `project` (just started with that style). Never throws and never
 * reads the network: a video that cannot come over is reported with its reason.
 */
export async function fillStyleReferences(
	deps: {
		discovery: StyleCandidates;
		analysis: Analyses;
		projects: ProjectRegistry;
		assetWorkspace?: AssetWorkspace;
	},
	project: Project,
	style: string,
	group: string,
): Promise<StyleReferenceReport> {
	const report: StyleReferenceReport = { style, added: [], skipped: [] };
	const candidates: Downloaded[] = [];
	try {
		for (const c of deps.discovery.styleCandidates(style)) {
			try {
				candidates.push({
					id: c.id,
					// every place it was downloaded to, the newest first
					places: [...(c.downloads ?? [])]
						.reverse()
						.map((d) =>
							resolveDownload(
								deps.analysis,
								deps.projects,
								d.project_dir,
								d.asset_id,
							),
						),
				});
			} catch (error) {
				report.skipped.push(failedWith({ candidate_id: c.id }, error));
			}
		}
	} catch (error) {
		report.skipped.push(failedWith({ candidate_id: "*" }, error));
	}

	const wanted: Wanted[] = [];
	let taken: ReadonlySet<Downloaded> = new Set();
	// only a style made from a video has one: the others read nothing more
	const video = readStyleSourceVideo(
		project.doc.template_snapshot?.style?.source_video,
	);
	if (video) {
		try {
			const made = templateVideo(
				deps.projects,
				deps.analysis,
				video,
				candidates,
				project,
			);
			wanted.push(made.wanted);
			taken = made.taken;
		} catch (error) {
			report.skipped.push(failedWith({ template_source: true }, error));
		}
	}
	for (const c of candidates)
		if (!taken.has(c))
			wanted.push({
				row: { candidate_id: c.id },
				places: [c.places],
				none: notDownloaded(),
			});

	for (const one of wanted) {
		try {
			const done = await addVideo(project, one, group, deps.assetWorkspace);
			if ("reason" in done) report.skipped.push(done);
			else report.added.push(done);
		} catch (error) {
			report.skipped.push(failedWith(one.row, error));
		}
	}
	return report;
}

/**
 * Runs `fill` and tells whether only the fill's own entries (its label, `group`) were committed meanwhile (#1919). The
 * fill waits on file reads between its entries, so another client's edit or a job's result can land in between; the
 * apply answer must not hand out a base that takes those in, because the caller never read them.
 */
export async function fillAlone<T>(
	project: Project,
	group: string,
	fill: () => Promise<T>,
): Promise<{ readonly value: T; readonly alone: boolean }> {
	let alone = true;
	// the history's own event, not `project.subscribe`: that one counts as an open window stream (`activity.streams`)
	const stop = project.history.on("committed", (e) => {
		if (e.entry?.label !== STYLE_REFERENCES_LABEL || e.entry.group !== group)
			alone = false;
	});
	try {
		const value = await fill();
		return { value, alone };
	} finally {
		stop();
	}
}

/** Puts the first usable place of one video into the project, or says why none could be. */
async function addVideo(
	project: Project,
	{ row, places, none, video }: Wanted,
	group: string,
	workspace?: AssetWorkspace,
): Promise<StyleReferenceAdded | StyleReferenceSkipped> {
	// group by group, and in a group the place with the most notes first (the first one on a tie)
	const usable = places.flatMap((group) =>
		group
			.flatMap((r) => (r.ok ? [r.source] : []))
			.sort((a, b) => b.notes.length - a.notes.length),
	);
	const [first] = usable;
	if (!first) {
		const why = places.flat().find((r): r is Unusable => !r.ok) ?? none;
		return { ...row, reason: why.reason, detail: why.detail };
	}

	const importDir = join(project.dir, IMPORT_DIR);
	mkdirSync(importDir, { recursive: true });
	for (const source of usable) {
		const tmp = join(
			importDir,
			`.import.${process.pid}.${crypto.randomUUID()}.tmp`,
		);
		try {
			copyVideo(source, tmp);
			const hashed = await hashFile(tmp);
			if (hashed.sha256 === source.sha256)
				return await addReferenceFile(
					project,
					row,
					source,
					video,
					tmp,
					hashed,
					group,
					workspace,
				);
		} finally {
			rmSync(tmp, { force: true });
		}
	}
	// every one of them holds another file than it recorded
	return {
		...row,
		reason: "source_file_changed",
		detail: `${first.videoOnly ? "the file" : basename(first.file)} in ${placeOf(first.dir, first.videoOnly)} is not the file the reference recorded`,
	};
}

/** A clone where the volume has them (the video is not read twice), else a plain copy. */
function copyVideo(source: Source, to: string): void {
	try {
		copyFileSync(source.file, to, constants.COPYFILE_FICLONE);
	} catch (error) {
		if (!source.videoOnly) throw error;
		// the system's message names the file, which an 분석 프로젝트 named after the site's title
		throw new Error(
			`the video in ${placeOf(source.dir, true)} could not be copied (${(error as NodeJS.ErrnoException).code ?? "unknown"})`,
		);
	}
}

/**
 * The name, asset name and props of the reference made from `source`. From an 분석 프로젝트 nothing written there is
 * among them; `video` is what the new document's template already says about its source.
 */
function copiedFacts(
	source: Source,
	video: StyleSourceVideo | undefined,
	sha256: string,
): { file: string; name: string; props: { [key: string]: Json } } {
	const own = source.asset.props as { [key: string]: Json };
	if (!source.videoOnly) {
		const file = importName(basename(source.file));
		return {
			file,
			name: source.asset.name ?? file,
			props: Object.fromEntries(
				Object.entries(own).filter(([k]) => !STEM_PROPS.includes(k)),
			),
		};
	}
	const ext = extname(source.file).toLowerCase();
	const file = `reference-${sha256.slice(0, 8)}${/^\.[a-z0-9]{2,4}$/.test(ext) ? ext : ".mp4"}`;
	const numbers = Object.entries(own).filter(
		([k, v]) =>
			FILE_NUMBERS.includes(k) &&
			(typeof v === "number" || typeof v === "boolean"),
	);
	return {
		file,
		name: video?.title ?? file,
		props: {
			...Object.fromEntries(numbers),
			...defined({
				source_url: videoPage(own.source_url)?.url,
				title: video?.title,
				channel: video?.channel,
			}),
		},
	};
}

/** The verified copy `tmp` of `source` as a reference of the project, with its notes. */
async function addReferenceFile(
	project: Project,
	row: StyleReferenceVideo,
	source: Source,
	video: StyleSourceVideo | undefined,
	tmp: string,
	hashed: Awaited<ReturnType<typeof hashFile>>,
	group: string,
	workspace?: AssetWorkspace,
): Promise<StyleReferenceAdded | StyleReferenceSkipped> {
	const { file, name, props } = copiedFacts(source, video, hashed.sha256);
	const placed = await placeImported(project.dir, file, tmp, hashed, workspace);
	const assetId = newId("asset");
	const batches = batchesOf(
		{
			type: "asset.add",
			params: {
				id: assetId,
				kind: REFERENCE_KIND,
				name,
				source: {
					root: "project",
					path: placed.rel,
					sha256: hashed.sha256,
					bytes: hashed.bytes,
				},
				props,
			},
		},
		assetId,
		source.notes,
	);
	for (const [i, b] of batches.entries()) {
		const applied = project.apply({
			commands: b.commands,
			actor: b.actor,
			label: STYLE_REFERENCES_LABEL,
			group,
		});
		if (applied.ok) continue;
		const refused = applied.errors
			.map((e) => `${e.type} ${e.path} ${e.code}`)
			.join(", ");
		// the first batch has the asset: refused, nothing of this video is in the document, so its file goes too
		if (i === 0 && placed.created) rmSync(placed.file, { force: true });
		return {
			...row,
			reason: "rejected",
			detail: i === 0 ? refused : `after the reference was added: ${refused}`,
		};
	}
	return {
		...row,
		reference_id: assetId,
		name,
		notes: source.notes.length,
		from: {
			...(source.videoOnly ? {} : { project_dir: source.dir }),
			...defined({
				asset_id: source.videoOnly ? madeId(source.asset.id) : source.asset.id,
			}),
		},
	};
}
