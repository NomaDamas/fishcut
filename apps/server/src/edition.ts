// 새 판 (glossary 새 판, #2673): the daemon's file side of `create --from <project> --edition`. What the new document is
// comes from @fishcut/core/project (edition.ts); this file clones the folder.
//
// The whole folder comes over, so that nothing read by path (fonts/, analysis/, capcut-source/, work notes) goes
// missing. Left out: results and review sheets (exports/, review/), files an import was still writing, and every name
// Fishcut owns (guarded-names.ts, at any depth): its state (.fishcut/: lock, export records, undo history), approvals
// (stages.json), a draft project's link and lock, the old document. A file the new document names comes over even
// from a folder that is left out, but never one with a name Fishcut owns: a document may name stages.json, and its
// approvals must not come over.
//
// The source is only read. Each file is cloned where the volume can (APFS), else copied, and the copy is thrown away
// when a file changed while it was read. A symbolic link comes over only when it cannot lead a write back to the
// source: one into the folder is made again as a relative link within the copy, and one to a file of CapCut's cache
// (what `capcut import` makes) is made as it was. Any other link is left out and named in the answer.
import {
	constants,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { copyFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { defaultCacheRoots } from "@fishcut/core/capcut/lut-files";
import type { VideoDocument } from "@fishcut/core/document";
import { isPortablePath } from "@fishcut/core/kernel";
import {
	DOCUMENT_FILE,
	deriveEdition,
	EditionError,
	editionName,
	foldName,
	ownedName,
	referenceStemFiles,
} from "@fishcut/core/project";
import type { PublishingStore } from "@fishcut/core/publishing";
import {
	newTarget,
	onceAtATime,
	openTarget,
	removeTarget,
	stagingDirectory,
	type Target,
} from "./bundle.ts";
import { apiError } from "./errors.ts";
import { type AssetWorkspace, shareWorkspaceFile } from "./import-file.ts";
import type { Project } from "./project.ts";
import { draftChangedSince } from "./project-versions.ts";
import type { ProjectRegistry } from "./projects.ts";
import { publishFailure } from "./publishing/publishing.ts";

/** Left out at any depth, beside the names Fishcut owns. */
const FINDER = foldName(".DS_Store");
/** The start of the names an import writes before it renames them. */
const HALF_WRITTEN = foldName(".incoming-");
/** Left out at the top of the folder: results and review sheets. */
const RESULTS = ["exports", "review"].map(foldName);

function leftOut(parts: readonly string[]): boolean {
	const name = foldName(parts.at(-1) ?? "");
	return (
		ownedName(parts) !== undefined ||
		name === FINDER ||
		name.startsWith(HALF_WRITTEN) ||
		(parts.length === 1 && RESULTS.includes(name))
	);
}

interface FolderEntries {
	readonly dirs: string[];
	readonly files: string[];
	readonly links: string[];
}

/** What of the folder comes over, as `/` paths. Links are listed, never followed. */
function walk(
	root: string,
	at: readonly string[] = [],
	found: FolderEntries = { dirs: [], files: [], links: [] },
): FolderEntries {
	for (const entry of readdirSync(join(root, ...at), { withFileTypes: true })) {
		const parts = [...at, entry.name];
		if (leftOut(parts)) continue;
		const path = parts.join("/");
		if (entry.isSymbolicLink()) found.links.push(path);
		else if (entry.isDirectory()) {
			found.dirs.push(path);
			walk(root, parts, found);
		} else if (entry.isFile()) found.files.push(path);
		// a socket or a pipe holds no part of a video
	}
	return found;
}

/** A regular file at `path` below `root`, reached through folders only. */
function plainFile(root: string, path: string): boolean {
	const parts = path.split("/");
	let at = root;
	for (const [i, part] of parts.entries()) {
		at = join(at, part);
		const entry = lstatSync(at, { throwIfNoEntry: false });
		if (i === parts.length - 1) return entry?.isFile() === true;
		if (!entry?.isDirectory()) return false;
	}
	return false;
}

const realOf = (path: string): string | undefined => {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
};

const below = (root: string, path: string): string | undefined => {
	const rel = relative(root, path);
	return rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
		? rel
		: undefined;
};

/** What the link at `path` of the source says in the copy, or undefined when it does not come over. */
function linkInCopy(
	source: string,
	stage: string,
	path: string,
): string | undefined {
	const end = realOf(join(source, path));
	if (end === undefined) return undefined;
	const inside = below(source, end);
	if (inside !== undefined)
		// what it points at may be a part that was left out
		return existsSync(join(stage, inside))
			? relative(dirname(join(stage, path)), join(stage, inside))
			: undefined;
	const cached = defaultCacheRoots().some((r) => {
		const root = realOf(r);
		return root !== undefined && root !== sep && below(root, end) !== undefined;
	});
	return cached && statSync(end).isFile() ? end : undefined;
}

/** Clones `from` to `to` (copies where the volume cannot clone). False: `from` changed or went while it was read. */
async function copyUnchanged(from: string, to: string): Promise<boolean> {
	const look = () => lstatSync(from, { bigint: true, throwIfNoEntry: false });
	const before = look();
	if (!before?.isFile()) return false;
	try {
		await copyFile(
			from,
			to,
			constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL,
		);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT" && !look())
			return false;
		throw error;
	}
	const after = look();
	return (
		after !== undefined &&
		after.ino === before.ino &&
		after.size === before.size &&
		after.mtimeNs === before.mtimeNs
	);
}

export interface EditionReport {
	/** The folder this edition was made from. */
	readonly of: string;
	/** The first folder of the line of editions: `of`, unless that is an edition itself. */
	readonly root: string;
	readonly files: number;
	/** Symbolic links that did not come over (they led out of the folder, or nowhere). */
	readonly left_out_links: readonly string[];
}

async function copyFolder(
	source: string,
	target: Target,
	doc: VideoDocument,
	assetWorkspace: AssetWorkspace | undefined,
): Promise<Pick<EditionReport, "files" | "left_out_links">> {
	const named = new Set(
		[
			...doc.assets.flatMap((a) =>
				a.source?.root === "project" ? [a.source.path] : [],
			),
			...referenceStemFiles(doc).map((s) => s.path),
		].filter((p) => isPortablePath(p) && !ownedName(p.split("/"))),
	);
	const found = walk(source);
	for (const dir of found.dirs)
		mkdirSync(join(stagingDirectory(target), dir), { recursive: true });
	let files = 0;
	const place = async (path: string) => {
		const to = join(stagingDirectory(target), path);
		mkdirSync(dirname(to), { recursive: true });
		if (!(await copyUnchanged(join(source, path), to)))
			throw apiError(
				409,
				"edition_source_changed",
				`${path} changed while it was copied, so nothing was made; try again when the project is not being written`,
				{ retryable: true },
			);
		files++;
		// the document's files join the workspace's shared store, as a language version's do
		if (named.has(path))
			await shareWorkspaceFile(target.dir, to, assetWorkspace);
	};
	for (const path of found.files) await place(path);
	// a file the document names inside a folder that is left out
	for (const path of named)
		if (
			!existsSync(join(stagingDirectory(target), path)) &&
			plainFile(source, path)
		)
			await place(path);
	const leftOutLinks: string[] = [];
	for (const path of found.links) {
		const stage = stagingDirectory(target);
		const link = linkInCopy(source, stage, path);
		if (link === undefined) leftOutLinks.push(path);
		else symlinkSync(link, join(stage, path));
	}
	return { files, left_out_links: leftOutLinks.sort() };
}

/** A destination inside the source would be copied into itself. By inode: APFS takes two spellings for one folder. */
function requireOutside(source: string, destination: string): void {
	const folder = statSync(source);
	for (let at = destination; ; at = dirname(at)) {
		const entry = statSync(at, { throwIfNoEntry: false });
		if (entry && entry.dev === folder.dev && entry.ino === folder.ino)
			throw apiError(
				409,
				"destination_inside_source",
				`the new folder would lie inside the project it copies; give a folder outside ${source}`,
			);
		if (dirname(at) === at) return;
	}
}

export interface EditionRequest {
	readonly name?: string;
	readonly into?: string;
	readonly projectsRoot?: string;
	readonly assetWorkspace?: AssetWorkspace;
	readonly publishing: PublishingStore;
	/** A job of the source that is queued or running. */
	readonly runningJob: () => { readonly type: string } | undefined;
	/** The person said to make it from what Fishcut holds although a linked CapCut draft changed later (#2725). */
	readonly withoutDraftChanges?: boolean;
}

/** The project's new edition in a new folder, opened. */
export function createEdition(
	projects: ProjectRegistry,
	source: Project,
	asked: EditionRequest,
): Promise<{ project: Project; report: EditionReport }> {
	// a blank name is no name (#2726)
	const { name, ...unnamed } = asked;
	const req: EditionRequest = name?.trim() ? asked : unnamed;
	return onceAtATime(
		["edition", source.dir, req.name ?? null, req.into ?? null],
		() =>
			apiError(
				409,
				"edition_in_progress",
				"a new edition of this project is still being made; wait for it and look for it in 모든 영상 before making it again",
			),
		() => makeEdition(projects, source, req),
	);
}

async function makeEdition(
	projects: ProjectRegistry,
	source: Project,
	req: EditionRequest,
): Promise<{ project: Project; report: EditionReport }> {
	if (source.isDraft)
		throw apiError(
			409,
			"edition_content_in_capcut",
			"this is a CapCut draft project: its video is in the draft, which is not copied yet. Duplicate the draft in CapCut and change the copy there",
		);
	const requireSource = () => {
		if (!existsSync(join(source.dir, DOCUMENT_FILE)))
			throw apiError(
				404,
				"edition_source_missing",
				`the project folder is gone (${source.dir}); put it back, or make the edition from another project of this video`,
			);
	};
	// a job writes several files of one result: a copy in the middle of it would hold some of them
	const requireIdle = () => {
		const job = req.runningJob();
		if (job)
			throw apiError(
				409,
				"edition_source_busy",
				`a job of this project is still going (${job.type}); wait for it to finish, then make the edition again`,
				{ retryable: true },
			);
	};
	requireSource();
	requireIdle();
	// a drag that is not let go may still be taken back: what the document shows is not the video yet (#2726)
	if (source.gestureOpen)
		throw apiError(
			409,
			"edition_source_busy",
			"something is being dragged in this project; let go of it, then make the edition again",
			{ retryable: true },
		);
	// the document and its revision are read before the first await: one moment of the video
	let doc: VideoDocument;
	try {
		doc = deriveEdition(source.doc, {
			name:
				req.name ??
				editionName(
					source.doc.name,
					// a lent source is in no list
					new Set([source.doc.name, ...projects.list().map((p) => p.doc.name)]),
				),
			source: { path: source.dir, revision: source.revision },
		});
	} catch (error) {
		if (error instanceof EditionError)
			throw apiError(409, error.code, error.message);
		throw error;
	}
	const draft = req.withoutDraftChanges ? undefined : draftChangedSince(source);
	if (draft !== undefined)
		throw apiError(
			409,
			"edition_draft_newer",
			`the CapCut draft "${draft}" was changed after this project was last saved, so a new edition would not have those changes. Nothing was made. To make it from what Fishcut holds all the same, run it again with --without-draft-changes`,
		);
	if (req.into !== undefined)
		requireOutside(source.dir, projects.writablePath(req.into));
	const target = newTarget(projects, req.into, doc.name, req.projectsRoot);
	try {
		requireOutside(source.dir, target.dir);
		const copied = await copyFolder(
			realpathSync(source.dir),
			target,
			doc,
			req.assetWorkspace,
		);
		requireSource();
		requireIdle();
		let root = source.dir;
		// the record is part of making it: a store that cannot be written leaves no project behind
		const project = openTarget(projects, target, doc, (made) => {
			try {
				root = req.publishing.recordEdition(source.dir, made.dir).root;
			} catch (error) {
				throw publishFailure(error);
			}
		});
		return { project, report: { of: source.dir, root, ...copied } };
	} finally {
		removeTarget(target);
	}
}
