// 영상 버전 (#2205, glossary): the CapCut drafts one video has, for 모든 영상's "버전 N" and `./fishcut versions`. Nothing
// new is stored: the list is the project document's 초안 연결 (`draft_links`) that are drafts now, a folder directly inside
// a CapCut drafts folder that still holds its timeline file. A draft that was deleted or moved, and a working copy linked
// from another folder, are not versions. A CapCut draft folder is only read here, never written.
//
// The picture of a version is CapCut's own cover (`draft_cover.jpg`), with one exception: a draft copied outside CapCut
// has no cover, or still carries the cover of the draft it was copied from, until CapCut opens it. So a draft with no
// cover, and drafts of one video whose covers are the same file, are drawn instead: one frame of the draft by the poster
// lane (project-posters.ts). The drawing needs the draft as a document with its media linked beside it; that working
// folder is `<data>/cache/version-posters/<key>`. Only this computer's window and the CLI get any of it: the remote
// address may link a project to any folder (`draft.link`), so it must not read a picture back through that link.
// A draft that cannot be read or drawn has no picture, never a wrong one.
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { draftToDocument } from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { CAPCUT_DRAFTS_FOLDER } from "@fishcut/core/capcut/draft-production";
import {
	canonicalPath,
	DRAFT_COVER_FILE,
	linkDraftMedia,
	mediaByStat,
	readDraftLinkState,
	startDraftProject,
	thisMacCache,
} from "@fishcut/core/capcut/draft-sync";
import { capcutFonts } from "@fishcut/core/capcut/font-files";
import type { VideoDocument } from "@fishcut/core/document";
import { sha256FileSync } from "@fishcut/core/file-hash";
import { projectsRoot } from "@fishcut/core/protocol/project-folder";
import { looksLikeJpeg } from "./draft-cover.ts";
import { safeDiagnostic } from "./errors.ts";
import type { Project } from "./project.ts";
import type {
	PosterSource,
	PosterState,
	ProjectPosters,
} from "./project-posters.ts";

const TIMELINE_FILE = "draft_info.json";
/** The draft's own record in the copy `capcut import` keeps of it (apps/cli/src/capcut-draft.ts, `SOURCE_DIR`). */
const IMPORT_META_FILE = join("capcut-source", "draft_meta_info.json");

/** One version of a video, as `GET /api/projects/:id/versions` sends it. */
export interface ProjectVersion {
	/** A hash of the draft's path: names the version in the picture's address. */
	readonly id: string;
	/** The draft folder's name, the one CapCut's list shows for a draft Fishcut wrote. */
	readonly name: string;
	readonly path: string;
	/** When the draft's timeline was last written (ISO). */
	readonly changed_at: string;
	/** `cover`: CapCut's cover. `drawn`: a frame Fishcut draws (no cover, or one another version also has). */
	readonly picture: "cover" | "drawn";
	/** Where the picture is served; the query changes when the draft does. */
	readonly picture_url: string;
}

interface Found {
	readonly id: string;
	readonly path: string;
	readonly mtimeMs: number;
	readonly size: number;
}

/** The size of a regular, non-empty file, else undefined. */
function fileStat(path: string) {
	const s = statSync(path, { throwIfNoEntry: false });
	return s?.isFile() && s.size > 0 ? s : undefined;
}

/** Directly in a CapCut drafts folder: where CapCut lists drafts. A draft elsewhere is a working copy. */
const inDraftsFolder = (path: string): boolean =>
	basename(dirname(path)) === CAPCUT_DRAFTS_FOLDER;

/** The id of the version a draft folder (its canonical path) is. */
const versionId = (path: string): string =>
	createHash("sha256").update(path).digest("hex").slice(0, 16);

function find(project: Project): Found[] {
	const found = new Map<string, Found>();
	for (const link of project.doc.draft_links ?? []) {
		try {
			const path = canonicalPath(link.path);
			if (!inDraftsFolder(path)) continue;
			const s = fileStat(join(path, TIMELINE_FILE));
			if (!s) continue;
			const id = versionId(path);
			found.set(id, { id, path, mtimeMs: s.mtimeMs, size: s.size });
		} catch {
			// a folder this process cannot read is not a version it can show
		}
	}
	return [...found.values()].sort(
		(a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path),
	);
}

/**
 * The name of a linked CapCut draft that was written after the project's document was last saved, the newest of them
 * (#2725): what a copy of the project would not have. Undefined when none was, or when a draft or the document cannot
 * be read. Only the two files' times are compared: a draft link keeps no record of what the draft held.
 */
export function draftChangedSince(project: Project): string | undefined {
	const [newest] = find(project);
	if (!newest) return undefined;
	let saved: number;
	try {
		saved = statSync(project.documentPath).mtimeMs;
	} catch {
		return undefined;
	}
	return newest.mtimeMs > saved ? basename(newest.path) : undefined;
}

/**
 * CapCut's cover of a draft, when it is a JPEG file that really is in the draft folder: a link to another file is no
 * cover, because the picture is served to the window.
 */
function coverOf(draft: string) {
	const file = join(draft, DRAFT_COVER_FILE);
	if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return undefined;
	const s = fileStat(file);
	return s && looksLikeJpeg(file) ? { file, stat: s } : undefined;
}

export class ProjectVersions {
	/** `<data>/cache/version-posters`. */
	readonly dir: string;
	/** The drafts read for drawing, by version id, for the state of the timeline file they were read at. */
	readonly #read = new Map<
		string,
		{ stamp: string; source: PosterSource | null }
	>();

	/** The hash of a cover, by its path, for the time and size it was read at (the window asks while a picture is drawn). */
	readonly #hashes = new Map<string, { stamp: string; sha: string }>();

	/** The draft an imported project names, by its record's path, for the state the record was read at. */
	readonly #imports = new Map<
		string,
		{ stamp: string; draft: string | undefined }
	>();

	constructor(
		dataDir: string,
		private readonly posters: ProjectPosters,
		/** Whether the folder was made as a 새 판 (publishing state `editions`). */
		private readonly isEdition: (dir: string) => boolean = () => false,
	) {
		this.dir = join(dataDir, "cache", "version-posters");
	}

	/** The covers that are a draft's own, by version id: there, and not the same file as another version's. */
	#ownCovers(drafts: readonly Found[]) {
		const covers = drafts.flatMap((d) => {
			const cover = coverOf(d.path);
			return cover ? [{ id: d.id, ...cover }] : [];
		});
		return new Map(
			covers
				.filter(
					(c) =>
						!covers.some(
							(o) =>
								o !== c &&
								// only covers of one size can be the same file: the others are not read
								o.stat.size === c.stat.size &&
								this.#hash(o) === this.#hash(c),
						),
				)
				.map((c) => [c.id, c]),
		);
	}

	#hash({ file, stat }: NonNullable<ReturnType<typeof coverOf>>): string {
		const stamp = `${stat.mtimeMs}-${stat.size}`;
		const known = this.#hashes.get(file);
		if (known?.stamp === stamp) return known.sha;
		const sha = sha256FileSync(file);
		this.#hashes.set(file, { stamp, sha });
		return sha;
	}

	/**
	 * The version an imported project is (`capcut import`, #2250): its copy of the draft names the draft folder it came
	 * from. Only while the project keeps the draft's name: one the person renamed is a video of its own. So is a 새 판
	 * (#2726), which carries its source's copy of the draft. Its `derived_from` does not tell it apart: `capcut write`
	 * and `capcut import` keep that record, so an imported project can have one too.
	 */
	#importedFrom(project: Project): string | undefined {
		const file = join(project.dir, IMPORT_META_FILE);
		const s = fileStat(file);
		if (!s) return undefined;
		const stamp = `${s.mtimeMs}-${s.size}`;
		let known = this.#imports.get(file);
		if (known?.stamp !== stamp) {
			let draft: string | undefined;
			try {
				const meta = JSON.parse(readFileSync(file, "utf8"));
				const path = meta?.draft_fold_path;
				if (typeof path === "string" && path) draft = canonicalPath(path);
			} catch {
				// a copy that cannot be read names no draft
			}
			known = { stamp, draft };
			this.#imports.set(file, known);
		}
		const draft = known.draft;
		return draft &&
			inDraftsFolder(draft) &&
			basename(draft) === project.doc.name &&
			!this.isEdition(project.dir)
			? versionId(draft)
			: undefined;
	}

	/**
	 * What a project's summary says of versions, by which 모든 영상 shows one card for one video (#2216, #2250):
	 * - `versions`, `version_ids`: how many the video has now and their ids, the last changed first;
	 * - `version_id`: the version this project is, for a draft project and for a project imported from a draft;
	 * - `work_copy`: a draft project whose draft is outside the CapCut drafts folder, so no version and no video;
	 * - `newest_version`: for a video with an empty document (made in CapCut), the version its card shows and opens.
	 */
	facts(project: Project): {
		versions: number;
		version_ids: string[];
		version_id?: string;
		work_copy?: true;
		newest_version?: string;
	} {
		const ids = find(project).map((d) => d.id);
		const link = project.isDraft
			? readDraftLinkState(project.dir).link?.draft
			: undefined;
		const draft = link && canonicalPath(link);
		const version = draft
			? versionId(draft)
			: project.isDraft
				? undefined
				: this.#importedFrom(project);
		const empty = project.doc.tracks.every((t) => t.segments.length === 0);
		return {
			versions: ids.length,
			version_ids: ids,
			...(version ? { version_id: version } : {}),
			...(draft && !inDraftsFolder(draft) ? { work_copy: true } : {}),
			...(empty && ids[0] ? { newest_version: ids[0] } : {}),
		};
	}

	/**
	 * The open project imported from a version, when it was changed after the draft: the version's last state is there,
	 * not in the CapCut draft (#2250). `projects` are the daemon's open ones.
	 */
	importedCopy(
		projects: readonly Project[],
		id: string,
		draft: string,
	): Project | undefined {
		const drafted = fileStat(join(draft, TIMELINE_FILE))?.mtimeMs ?? 0;
		return projects
			.filter((p) => !p.isDraft && this.#importedFrom(p) === id)
			.map((p) => ({ p, at: fileStat(p.documentPath)?.mtimeMs ?? 0 }))
			.filter((c) => c.at > drafted)
			.sort((a, b) => b.at - a.at)[0]?.p;
	}

	/** The versions, the last changed first. */
	list(project: Project): ProjectVersion[] {
		const drafts = find(project);
		const own = this.#ownCovers(drafts);
		return drafts.map((d) => {
			const cover = own.get(d.id)?.stat;
			return {
				id: d.id,
				name: basename(d.path),
				path: d.path,
				changed_at: new Date(d.mtimeMs).toISOString(),
				picture: cover ? "cover" : "drawn",
				picture_url: `/api/projects/${encodeURIComponent(project.id)}/versions/${d.id}/picture?v=${Math.round(cover?.mtimeMs ?? d.mtimeMs)}-${cover?.size ?? d.size}`,
			};
		});
	}

	/** The draft folder of one version, for opening it in the editor. Undefined: the video has no such version. */
	draft(project: Project, id: string): string | undefined {
		return find(project).find((d) => d.id === id)?.path;
	}

	/** The picture of one version: CapCut's cover file or the drawn frame. Undefined: the video has no such version. */
	picture(project: Project, id: string): PosterState | undefined {
		const drafts = find(project);
		const draft = drafts.find((d) => d.id === id);
		if (!draft) return undefined;
		const cover = this.#ownCovers(drafts).get(id);
		if (cover) return { status: "ready", hash: id, file: cover.file };
		const source = this.#source(draft);
		return source
			? this.posters.state(source)
			: {
					status: "none",
					hash: id,
					reason: "unreadable",
					message: "the draft cannot be read",
				};
	}

	/** The draft as the poster lane draws it, read again only when its timeline file changed; null when it cannot be read. */
	#source(draft: Found): PosterSource | null {
		const stamp = `${draft.mtimeMs}-${draft.size}`;
		const known = this.#read.get(draft.id);
		if (known?.stamp === stamp) return known.source;
		let source: PosterSource | null = null;
		const dir = join(this.dir, draft.id);
		try {
			// a timeline of a newer CapCut is read as far as it can be: this is a picture, nothing is written back
			const folder = readDraftFolder(draft.path, { allowUnknownVersion: true });
			const fonts = capcutFonts();
			const { doc } = draftToDocument(folder, {
				media: mediaByStat,
				cache: thisMacCache(),
				fonts: fonts.lookup,
			});
			const plain = JSON.parse(JSON.stringify(doc)) as VideoDocument;
			const media = join(dir, "media");
			mkdirSync(media, { recursive: true, mode: 0o700 });
			// a link whose file moved is made again; the others stay, a draw of the earlier state may be reading them
			for (const name of readdirSync(media))
				if (!existsSync(join(media, name))) unlinkSync(join(media, name));
			startDraftProject(dir, {
				draft: draft.path,
				source: folder,
				doc: plain,
				documentId: plain.id,
			});
			let refuse: string[] = [];
			try {
				refuse = [projectsRoot(process.env, process.env.HOME || homedir())];
			} catch {
				// a projects folder setting that cannot be read: the project markers still refuse
			}
			linkDraftMedia(dir, plain, refuse);
			fonts.copyInto(dir, { replace: true });
			source = {
				id: draft.id,
				dir,
				revision: 0,
				history: { committedDoc: plain },
			};
		} catch (error) {
			console.error("a CapCut draft could not be read for its picture", {
				version: draft.id,
				error: safeDiagnostic(error),
			});
		}
		this.#read.set(draft.id, { stamp, source });
		return source;
	}
}
