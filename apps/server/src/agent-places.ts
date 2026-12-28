// The places the chat's agent may not write without a person, or at all (#2572), and what a path leads to on the disk.
// The names are core's (guarded-names.ts, shared with the project bundles of #2628); the file tools (agent-permission.ts)
// and the shell's sandbox (agent-sandbox.ts) both read them there, so what one refuses the other refuses too. A name
// counts at any depth: a folder that is moved takes its protection with it. A place that such a name leads to through a
// link has no name of its own to go by, so it is looked up (`guardedPlaces`).
import {
	type Dirent,
	lstatSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	type Stats,
	statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
	foldName,
	GIT_FOLDER,
	GIT_HEAD,
	type Guard,
	orderName,
	ownedName,
} from "@fishcut/core/project";

/** Whether `path` is `root` or below it. Both are real paths, so a name's case and links are already settled. */
export function within(root: string, path: string): boolean {
	const rel = relative(root, path);
	return (
		rel === "" ||
		(rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
	);
}

/** The entry itself, a link not followed. */
export const entry = (path: string): Stats | undefined => {
	try {
		return lstatSync(path);
	} catch {
		return undefined;
	}
};
/** What the path leads to. */
export const followed = (path: string): Stats | undefined => {
	try {
		return statSync(path);
	} catch {
		return undefined;
	}
};
export const entries = (dir: string): Dirent[] => {
	try {
		return readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
};

/**
 * The path with every link followed and every existing part spelled as on the disk. A part that does not exist yet stays
 * as written below its real parent, and a link to nothing gives the place it points at, since writing through it makes
 * the file there.
 */
export function realTarget(path: string, depth = 0): string {
	try {
		return realpathSync.native(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const parent = dirname(path);
	if (parent === path) return path;
	const here = join(realTarget(parent, depth), basename(path));
	if (!entry(here)?.isSymbolicLink()) return here;
	if (depth >= 32)
		throw Object.assign(new Error("too many links"), { code: "ELOOP" });
	const link = readlinkSync(here);
	return realTarget(
		isAbsolute(link) ? link : join(dirname(here), link),
		depth + 1,
	);
}

/**
 * Every link on the way of an absolute path: `links` are the links themselves, `seen` the whole path as it reads at
 * each of them. The parts above a link are real in both.
 */
export function hops(path: string): { links: string[]; seen: string[] } {
	const links: string[] = [];
	const seen: string[] = [];
	let at: string = sep;
	let rest = path.split(sep).filter(Boolean);
	while (rest.length && links.length < 64) {
		const [name = "", ...after] = rest;
		rest = after;
		if (name === ".") continue;
		if (name === "..") {
			at = dirname(at);
			continue;
		}
		const next = join(at, name);
		if (!entry(next)?.isSymbolicLink()) {
			at = next;
			continue;
		}
		const link = join(realTarget(at), name);
		links.push(link);
		seen.push(join(link, ...rest));
		const to = readlinkSync(next);
		rest = [...to.split(sep).filter(Boolean), ...rest];
		if (isAbsolute(to)) at = sep;
	}
	return { links, seen };
}

export interface GuardedPlace {
	/** A real path; everything below it is guarded too. */
	readonly path: string;
	readonly guard: Guard;
}

/** How far `guardedPlaces` looks: folders below the project, and folders in all. */
const MAX_DEPTH = 4;
const MAX_FOLDERS = 2_000;

/**
 * The places a protected name in the project leads to: the target of `.claude -> tools/ai` and each link on the way, the
 * folder a `.git` file names, and a folder that is a bare repository. The nearest folders are looked at first, and no
 * further than the limits above; README 「권한 모드」 says what that leaves out.
 */
export function guardedPlaces(project: string): GuardedPlace[] {
	const found = new Map<string, Guard>();
	const looked = new Set<string>();
	const queue: { folder: string; depth: number; guard?: Guard }[] = [
		{ folder: project, depth: 0 },
	];
	const lead = (path: string, guard: Guard, depth: number) => {
		let place: string;
		try {
			place = realTarget(path);
		} catch {
			return; // a loop of links leads nowhere
		}
		// A link to the project itself or above it would guard everything.
		if (within(place, project)) return;
		for (const link of hops(path).links)
			if (within(project, link)) found.set(link, guard);
		found.set(place, guard);
		if (within(project, place)) queue.push({ folder: place, depth, guard });
	};
	for (let at = queue.shift(); at; at = queue.shift()) {
		const { folder, depth, guard: inside } = at;
		if (looked.has(folder) || looked.size >= MAX_FOLDERS) continue;
		looked.add(folder);
		const list = entries(folder);
		const names = new Set(list.map(({ name }) => foldName(name)));
		if (
			!inside &&
			names.has(foldName(GIT_HEAD)) &&
			names.has("objects") &&
			names.has("refs")
		)
			for (const path of folder === project
				? ["config", "hooks"].map((name) => join(folder, name))
				: [folder])
				found.set(path, "git");
		for (const item of list) {
			const path = join(folder, item.name);
			const parts = [item.name];
			const guard =
				inside ??
				ownedName(parts) ??
				orderName(parts, () => item.isDirectory());
			if (item.isSymbolicLink()) {
				if (guard) lead(path, guard, depth + 1);
			} else if (item.isFile()) {
				if (foldName(item.name) === GIT_FOLDER)
					for (const place of gitFolders(path)) lead(place, "git", depth + 1);
			} else if (
				item.isDirectory() &&
				depth < MAX_DEPTH &&
				item.name !== "node_modules" &&
				// Git's own data holds no links; the names cover the daemon's.
				(guard === "git"
					? ["hooks", GIT_FOLDER].includes(foldName(item.name))
					: guard !== "document" && guard !== "stages")
			)
				queue.push({
					folder: path,
					depth: depth + 1,
					...(guard ? { guard } : {}),
				});
		}
	}
	return [...found].map(([path, guard]) => ({ path, guard }));
}

/** The folders a `.git` file names: the repository's, and the one it shares with other working copies. */
function gitFolders(file: string): string[] {
	const text = (path: string) => {
		try {
			return readFileSync(path, "utf8").slice(0, 4096);
		} catch {
			return "";
		}
	};
	const at = (base: string, to: string) =>
		isAbsolute(to) ? to : join(base, to);
	const named = /^gitdir:\s*(.+?)\s*$/m.exec(text(file))?.[1];
	if (!named) return [];
	const folder = at(dirname(file), named);
	const shared = text(join(folder, "commondir")).trim();
	return shared ? [folder, at(folder, shared)] : [folder];
}
