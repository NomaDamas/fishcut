// The default result root is separate from the workspace. Projects and their source assets live under ~/.fishcut,
// while renders and publishing handoffs live under ~/Movies/Fishcut.
import { createHash } from "node:crypto";
import {
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { defaultDataDir, testParentPid } from "../data-folder.ts";
import { isPortablePath } from "../kernel/index.ts";
import { resolveClientPath } from "./client-path.ts";
import { physicalPath } from "./project-folder.ts";

export const OUTPUT_DIR_ENV = "FISHCUT_OUTPUT_DIR";
export const EXPORT_RECORDS = join(".fishcut", "exports.jsonl");
export type OutputKind = "renders" | "covers" | "publish";

export function outputRoot(
	env: Record<string, string | undefined> = process.env,
	home: string = env.HOME || homedir(),
): string {
	const set = env[OUTPUT_DIR_ENV]?.trim();
	return set
		? resolveClientPath(set, { home })
		: join(home, "Movies", "Fishcut");
}

/** Two explicitly opened projects with the same folder name must never share an output directory. */
export function workspaceProjectOutput(
	projectDir: string,
	outputsRoot: string,
	home = homedir(),
): string {
	const path = physicalPath(projectDir);
	const name = basename(path);
	const standard = physicalPath(join(defaultDataDir(home), "projects"));
	// Reserve the suffix pattern even when an explicitly named canonical project happens to use it.
	if (dirname(path) === standard && !/~[0-9a-f]{16}$/i.test(name))
		return join(outputsRoot, name);
	const suffix = `~${createHash("sha256").update(path).digest("hex").slice(0, 16)}`;
	// A user-supplied folder name may already fill the filesystem's 255-byte component. Keep whole characters.
	const prefix = new TextDecoder().decode(
		Buffer.from(name).subarray(0, 255 - suffix.length),
		{ stream: true },
	);
	return join(outputsRoot, prefix + suffix);
}

/** Only an automated run tied to a parent process uses the fixture's exports folder. */
export function projectOutputFolder(
	projectDir: string,
	kind: OutputKind = "renders",
	env: Record<string, string | undefined> = process.env,
	home: string = env.HOME || homedir(),
): string {
	if (!env[OUTPUT_DIR_ENV]?.trim() && testParentPid(env) !== undefined)
		return join(physicalPath(projectDir), "exports");
	return join(
		workspaceProjectOutput(projectDir, outputRoot(env, home), home),
		kind,
	);
}

/** What is at `path` itself (a symbolic link is not followed), or undefined. */
const entryAt = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const isFolder = (path: string) => entryAt(path)?.isDirectory() === true;

/** A caller may configure a symlink as its output root. The project's folder inside it must be a directory. */
export function existingOutputDirectory(path: string): string | undefined {
	return isFolder(dirname(path)) && isFolder(path)
		? realpathSync(path)
		: undefined;
}

/** Allow a symlinked configured root, while keeping project and category directories beneath it. */
export function ensureOutputDirectory(path: string): string {
	const project = dirname(path);
	mkdirSync(dirname(project), { recursive: true });
	for (const dir of [project, path]) {
		try {
			mkdirSync(dir);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			if (!lstatSync(dir).isDirectory())
				throw new Error(`expected a result directory: ${dir}`);
		}
	}
	return realpathSync(path);
}

/** A direct result file, excluding the render worker's staging and remux filenames. */
export function isFinishedResultName(name: string): boolean {
	return (
		isPortablePath(name) &&
		!name.includes("/") &&
		!name.includes("\0") &&
		!name.startsWith(".") &&
		!/\.partial-\d+\.[^.]+(?:\.remux\.[^.]+)?$/i.test(name)
	);
}

/** Earlier default exports used either <project>/exports or the direct folder below the chosen results root. */
function recordedOutputDirectory(
	projectDir: string,
	env: Record<string, string | undefined>,
	home: string,
): { path: string; projectRelative: boolean } | undefined {
	const project = physicalPath(projectDir);
	let projectRelative = false;
	if (!env[OUTPUT_DIR_ENV]?.trim()) {
		if (testParentPid(env) !== undefined) return undefined;
		const workspace = physicalPath(join(defaultDataDir(home), "projects"));
		projectRelative =
			project !== workspace && !project.startsWith(workspace + sep);
	}
	const path = projectRelative
		? join(project, "exports")
		: join(outputRoot(env, home), basename(project));
	return isFolder(path) ? { path, projectRelative } : undefined;
}

/** Absolute schedule pins only came from the direct folder below the results root. */
export function flatProjectOutputDirectory(
	projectDir: string,
	env: Record<string, string | undefined> = process.env,
	home: string = env.HOME || homedir(),
): string | undefined {
	const recorded = recordedOutputDirectory(projectDir, env, home);
	return recorded && !recorded.projectRelative
		? realpathSync(recorded.path)
		: undefined;
}

export interface ProjectExport {
	readonly path: string;
	readonly mtime_ms: number;
}

/** Every completed MP4 of the project across current and proven former output. One file may be listed twice. */
export function projectExports(
	projectDir: string,
	env: Record<string, string | undefined> = process.env,
	home: string = env.HOME || homedir(),
): ProjectExport[] {
	const found: ProjectExport[] = [];
	function consider(
		dir: string,
		name: string,
		record?: { bytes: number; at: number },
	) {
		if (!name.toLowerCase().endsWith(".mp4") || !isFinishedResultName(name))
			return;
		const path = join(dir, name);
		const stat = entryAt(path);
		if (!stat?.isFile() || !stat.size) return;
		// The record carries the byte count and the time after the worker's final rename, but no media hash.
		if (
			record &&
			(stat.size !== record.bytes || Math.floor(stat.mtimeMs) > record.at)
		)
			return;
		found.push({ path, mtime_ms: stat.mtimeMs });
	}
	const dir = existingOutputDirectory(
		projectOutputFolder(projectDir, "renders", env, home),
	);
	if (dir) for (const name of readdirSync(dir)) consider(dir, name);
	const recorded = recordedOutputDirectory(projectDir, env, home);
	const log = join(projectDir, EXPORT_RECORDS);
	if (!recorded || !isFolder(dirname(log)) || !entryAt(log)?.isFile())
		return found;
	const real = realpathSync(recorded.path);
	const recordParents = recorded.projectRelative
		? ["exports"]
		: [recorded.path, real];
	const seen = new Set<string>();
	let text: string;
	try {
		text = readFileSync(log, "utf8");
	} catch {
		return found;
	}
	for (const line of text.split("\n").reverse()) {
		let row: Record<string, unknown> | null;
		try {
			row = JSON.parse(line);
		} catch {
			continue;
		}
		if (!row || typeof row.path !== "string") continue;
		const parent = dirname(row.path);
		const name = basename(row.path);
		if (!recordParents.includes(parent) || seen.has(name)) continue;
		seen.add(name);
		const at =
			typeof row.created_at === "string" ? Date.parse(row.created_at) : NaN;
		if (
			typeof row.bytes === "number" &&
			Number.isSafeInteger(row.bytes) &&
			Number.isFinite(at) &&
			typeof row.document_hash === "string" &&
			/^[a-f0-9]{64}$/.test(row.document_hash)
		)
			consider(real, name, { bytes: row.bytes, at });
	}
	return found;
}

/** Stage approval and publishing select the newest of the project's completed MP4s (`projectExports`). */
export function latestProjectExport(
	projectDir: string,
	env: Record<string, string | undefined> = process.env,
	home: string = env.HOME || homedir(),
): ProjectExport | null {
	let newest: ProjectExport | null = null;
	for (const file of projectExports(projectDir, env, home))
		if (
			!newest ||
			file.mtime_ms > newest.mtime_ms ||
			(file.mtime_ms === newest.mtime_ms && file.path < newest.path)
		)
			newest = file;
	return newest;
}
