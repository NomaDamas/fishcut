// The shared audio library (packages/core/library/README.md) as the screen needs it: is a sound a frame names (the card chime
// `sfx_026`, the BGM `bgm_009`) on this machine, and its bytes. Read only. The program folder keeps
// packages/core/library/audio/index.jsonl (git, and fishcut.app) but not the sound files, so each candidate index folder
// is tried in order:
//   FISHCUT_LIBRARY_AUDIO_DIR   one library audio folder (replaces the candidates below; tests point it at a fixture)
//   <program folder>/packages/core/library/audio, then the main checkout's when this checkout is a git worktree
// and then, always, 내 라이브러리 in the daemon data folder (user-library.ts, `libraryDirsOf`), so a shared id wins.
// The file of a row is looked up by libraryAudioFile (packages/core/addons): first in the audio-pack addon of the
// pack.json next to that index (<data folder>/addons/audio-pack/<key>, which `fishcut library install|link` fill),
// then next to the index (a checkout's own sfx/ and bgm/ from before the addon, or a public export's own sounds).
// Only ids listed in an index and files inside their folder are ever served.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
	addonInstallCommand,
	cliAdvice,
	libraryAudioFile,
	programCliName,
	terminalMenuItem,
} from "@fishcut/core/addons";
import { LIBRARY_AUDIO } from "@fishcut/core/library";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import { userLibraryAudio } from "./user-library.ts";

export const LIBRARY_AUDIO_ENV = "FISHCUT_LIBRARY_AUDIO_DIR";

/**
 * How a person installs the shared audio pack, spelled for this daemon's program folder (#2278): `fishcut library
 * install` in fishcut.app and `./fishcut library install` in a checkout (`programCliName`, packages/core/addons). The
 * screen shows `command` as it is and, when `menu` is set (fishcut.app), where the terminal command comes from.
 */
export function libraryInstallHint(root: string = PROGRAM_ROOT): {
	command: string;
	menu: string | null;
} {
	return {
		command: addonInstallCommand("audio-pack", programCliName(root)),
		menu: terminalMenuItem(root),
	};
}

/** The same hint as one sentence part for a daemon message. */
export const libraryInstallAdvice = (root: string = PROGRAM_ROOT): string =>
	cliAdvice(addonInstallCommand("audio-pack", programCliName(root)), root);

/** The audio folder inside a checkout (packages/core/library/audio). */
const AUDIO_IN_CHECKOUT = relative(PROGRAM_ROOT, LIBRARY_AUDIO);

export interface LibrarySound {
	id: string;
	kind: string;
	name: string;
	/** Absolute file when this machine has it. */
	file: string | null;
	/** File name to import it under (`<id>-<index file name>`, or the file name when it starts with the id). */
	file_name: string;
}

/** The main checkout's library audio folder when PROGRAM_ROOT is a linked worktree (`.git` is a file). */
function mainCheckoutAudio(root: string): string | undefined {
	const dotGit = join(root, ".git");
	try {
		if (!statSync(dotGit).isFile()) return undefined;
		const line = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+)$/m)?.[1];
		if (!line) return undefined;
		// <main>/.git/worktrees/<name> -> <main>
		const gitDir = resolve(root, line.trim());
		return join(dirname(dirname(dirname(gitDir))), AUDIO_IN_CHECKOUT);
	} catch {
		return undefined;
	}
}

export function libraryAudioDirs(
	env: NodeJS.ProcessEnv = process.env,
	root = PROGRAM_ROOT,
): string[] {
	const given = env[LIBRARY_AUDIO_ENV];
	if (given) return [resolve(given)];
	const dirs = [join(root, AUDIO_IN_CHECKOUT)];
	const main = mainCheckoutAudio(root);
	if (main && resolve(main) !== resolve(dirs[0] ?? "")) dirs.push(main);
	return dirs;
}

/** The shared candidates, then 내 라이브러리 of this daemon's data folder. */
export function libraryDirsOf(
	dataDir: string,
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	return [...libraryAudioDirs(env), userLibraryAudio(dataDir)];
}

interface IndexEntry {
	id?: unknown;
	kind?: unknown;
	name?: unknown;
	path?: unknown;
	artist?: unknown;
	duration?: unknown;
	use_for?: unknown;
	tier?: unknown;
}

function readIndex(dir: string): IndexEntry[] {
	const file = join(dir, "index.jsonl");
	if (!existsSync(file)) return [];
	const out: IndexEntry[] = [];
	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			out.push(JSON.parse(line) as IndexEntry);
		} catch {
			// a broken line names nothing
		}
	}
	return out;
}

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A row of the 오디오 tool's library list (`GET /api/library/audio`). */
export interface LibraryListing {
	id: string;
	/** `bgm` (음악) or `sfx` (효과음); other kinds are not listed. */
	kind: "bgm" | "sfx";
	name: string;
	artist: string;
	duration_us: number;
	use_for: string[];
	/** The index's `tier` (`core`, `situational`, `never`, or "" when unreviewed). */
	tier: string;
	/** The file is on this machine (any candidate folder). */
	available: boolean;
}

/**
 * Every music (`bgm`) and sound effect (`sfx`) the indexes list, each id once (the first index that lists it, like
 * `findLibrarySound`), with whether this machine has its file. No index (a public export) lists nothing. Sounds the
 * review set to `tier: never` are left out: they are never used.
 */
export function listLibrarySounds(
	dirs: readonly string[] = libraryAudioDirs(),
	env: NodeJS.ProcessEnv = process.env,
): LibraryListing[] {
	const seen = new Set<string>();
	const out: LibraryListing[] = [];
	// each index is read once for the whole list, not once per listed sound
	const indexes = new Map(dirs.map((dir) => [dir, readIndex(dir)]));
	const indexOf = (dir: string) => indexes.get(dir) ?? [];
	for (const dir of dirs) {
		for (const entry of indexOf(dir)) {
			const id = typeof entry.id === "string" ? entry.id : "";
			const kind = entry.kind;
			if (!ID.test(id) || seen.has(id)) continue;
			if (kind !== "bgm" && kind !== "sfx") continue;
			if (entry.tier === "never") continue;
			seen.add(id);
			const seconds = Number(entry.duration);
			out.push({
				id,
				kind,
				name: typeof entry.name === "string" ? entry.name : id,
				artist: typeof entry.artist === "string" ? entry.artist : "",
				duration_us:
					Number.isFinite(seconds) && seconds > 0
						? Math.round(seconds * 1e6)
						: 0,
				use_for: Array.isArray(entry.use_for)
					? entry.use_for.filter((u): u is string => typeof u === "string")
					: [],
				tier: typeof entry.tier === "string" ? entry.tier : "",
				available: !!soundIn(id, dirs, indexOf, env)?.file,
			});
		}
	}
	return out;
}

/** The sound `id` from the first candidate whose index lists it, with its file when present. */
export function findLibrarySound(
	id: string,
	dirs: readonly string[] = libraryAudioDirs(),
	env: NodeJS.ProcessEnv = process.env,
): LibrarySound | undefined {
	return soundIn(id, dirs, readIndex, env);
}

/** `findLibrarySound` over the rows `indexOf` answers for a folder. */
function soundIn(
	id: string,
	dirs: readonly string[],
	indexOf: (dir: string) => readonly IndexEntry[],
	env: NodeJS.ProcessEnv,
): LibrarySound | undefined {
	if (!ID.test(id)) return undefined;
	let listed: LibrarySound | undefined;
	for (const dir of dirs) {
		const entry = indexOf(dir).find((e) => e.id === id);
		if (!entry || typeof entry.path !== "string") continue;
		// index paths are relative to the library root (the folder that holds audio/); the audio-pack addon comes first
		const file = libraryAudioFile(dir, entry.path, env);
		const base = entry.path.split("/").pop() ?? `${id}.wav`;
		const sound: LibrarySound = {
			id,
			kind: typeof entry.kind === "string" ? entry.kind : "",
			name: typeof entry.name === "string" ? entry.name : id,
			file: null,
			// a 내 라이브러리 file is already named by its id (`starter_sfx_x.wav`)
			file_name: base.startsWith(id) ? base : `${id}-${base}`,
		};
		if (file && existsSync(file) && statSync(file).isFile())
			return { ...sound, file };
		listed ??= sound;
	}
	return listed;
}
