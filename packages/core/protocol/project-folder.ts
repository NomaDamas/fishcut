// Where a new project lands when the person names no folder (#1017): `<root>/<yymmdd>-<slug of the name>`, with `-2`,
// `-3`... when that name is taken. A project made without a name (#1733) is named for the day and minute it was made:
// the document is `2026-11-25 14.32` and the folder `<yymmdd>-<hhmm>`; this file is the one place that rule lives, so
// the home screen, the toolbar and the CLI's `create` without a name all get it from the daemon. The root is `$FISHCUT_PROJECTS_DIR` (absolute or `~/`; tests and the Proof point it
// at a temporary folder) or `~/.fishcut/projects`. The daemon is the one caller that creates folders from this, so
// the home screen and the CLI's `create` without a folder land in the same place. A folder that already exists,
// empty or not, is never reused: the last step is a non-recursive mkdir, which fails on any existing entry. Nor is a
// path the caller says is taken (#2726: one the daemon's records name, whose folder may be gone).
// Node-only (node:fs, node:path): not exported from the protocol index, which the web app imports.
import { mkdirSync, realpathSync } from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { DATA_DIR_ENV, defaultDataDir } from "../data-folder.ts";
import { resolveClientPath } from "./client-path.ts";

export const PROJECTS_DIR_ENV = "FISHCUT_PROJECTS_DIR";
/** The folder slug of a name with no letter or digit in it (a bundle named "..."); a nameless project uses the time. */
const DEFAULT_SLUG = "새-영상";
const SLUG_MAX = 40;
const MAX_SUFFIX = 999;

/** Resolve aliases even when the last components have not been created yet. */
export function physicalPath(path: string): string {
	const absolute = resolve(path);
	try {
		return realpathSync(absolute);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		const parent = dirname(absolute);
		if (parent === absolute) throw error;
		return join(physicalPath(parent), basename(absolute));
	}
}

/** Whether a project belongs to the daemon's configured projects directory, with filesystem aliases resolved. */
export function isManagedProject(project: string, projects: string): boolean {
	const path = relative(physicalPath(projects), physicalPath(project));
	return (
		path !== "" &&
		path !== ".." &&
		!path.startsWith(`..${sep}`) &&
		!isAbsolute(path)
	);
}

export class WorkspaceOwnerError extends Error {}

/** A separate daemon data folder cannot claim projects inside the normal workspace. */
export function assertWorkspaceOwner(
	workspace: string,
	projectPath: string,
	home: string,
): void {
	const normal = defaultDataDir(home);
	if (physicalPath(workspace) === physicalPath(normal)) return;
	const offset = relative(
		physicalPath(join(normal, "projects")),
		physicalPath(projectPath),
	);
	if (offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset))
		throw new WorkspaceOwnerError(
			`the project folder ${projectPath} belongs to workspace ${normal}; use that workspace to open it`,
		);
}

/** The folder the daemon manages. A pathless create, the CLI and discovery use the same root. */
export function projectsRoot(
	env: Record<string, string | undefined>,
	home: string,
	workspace = resolve(env[DATA_DIR_ENV]?.trim() || defaultDataDir(home)),
): string {
	const set = env[PROJECTS_DIR_ENV]?.trim();
	const root = set
		? resolveClientPath(set, { home })
		: join(workspace, "projects");
	assertWorkspaceOwner(workspace, root, home);
	return root;
}

/** A folder-safe form of a name: letters and digits of any script, `-`, `_`, `.`; the rest becomes `-`. */
export function folderSlug(name?: string): string {
	const slug = Array.from(
		(name ?? "")
			.normalize("NFC")
			.replace(/[^\p{L}\p{N}_.-]+/gu, "-")
			.replace(/-{2,}/g, "-")
			.replace(/^[-.]+|[-.]+$/g, ""),
	)
		.slice(0, SLUG_MAX)
		.join("")
		.replace(/[-.]+$/, "");
	return slug || DEFAULT_SLUG;
}

const two = (n: number) => String(n).padStart(2, "0");

/** `yymmdd` in local time, the date people see in Finder. */
export function datePrefix(now: Date): string {
	return `${two(now.getFullYear() % 100)}${two(now.getMonth() + 1)}${two(now.getDate())}`;
}

/** `hhmm` in local time (24 hours): the folder of a nameless project. */
export function timePrefix(now: Date): string {
	return `${two(now.getHours())}${two(now.getMinutes())}`;
}

/** A name that was given: not absent and not blank. */
const named = (name?: string): name is string =>
	name !== undefined && name.trim() !== "";

/**
 * The document name of a project: the given name, else the local date and time, `2026-11-25 14.32` (#1733). The
 * name is also what the export dialog starts its file name with, and an export file name may not hold a colon
 * (`readExportSettings`), so the time is written with a dot, as macOS does in its own file names.
 */
export function projectName(name: string | undefined, now: Date): string {
	return named(name)
		? name
		: `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}`;
}

/**
 * The n-th candidate folder name (n = 1 is the plain one, then `-2`, `-3`...): `<yymmdd>-<slug of the name>`, or
 * `<yymmdd>-<hhmm>` without a name.
 */
export function projectFolderName(name: string | undefined, now: Date, n = 1) {
	const base = `${datePrefix(now)}-${named(name) ? folderSlug(name) : timePrefix(now)}`;
	return n === 1 ? base : `${base}-${n}`;
}

/**
 * Make a new, empty project folder under `root` and return its absolute path. The root is created when missing;
 * the project folder itself never exists before (EEXIST moves on to the next suffix), and is none `taken` names.
 */
export function createProjectFolder(options: {
	root: string;
	name?: string;
	now?: Date;
	taken?: (dir: string) => boolean;
}): string {
	const now = options.now ?? new Date();
	mkdirSync(options.root, { recursive: true });
	for (let n = 1; n <= MAX_SUFFIX; n++) {
		const dir = join(options.root, projectFolderName(options.name, now, n));
		if (options.taken?.(dir)) continue;
		try {
			mkdirSync(dir);
			return dir;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
			throw error;
		}
	}
	throw new Error(
		`no free folder name for ${projectFolderName(options.name, now)} in ${options.root} (tried ${MAX_SUFFIX})`,
	);
}
