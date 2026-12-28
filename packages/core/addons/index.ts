// The addons (README.md next to this file, docs/glossary.md 애드온): what Fishcut installs into the data folder instead of
// the program folder, so fishcut.app and every checkout find one install and an app update keeps it. Node only, not part
// of the browser bundle. One addon version is the folder <addons folder>/<id>/<key>; the key names the pinned version,
// so a checkout on another pin installs next to it instead of over it. The rules are in addons.json, which addons.py
// (the Python side: the provider scripts gsap_pin.py and mix_audio.py) reads too; addons.test.ts runs both and
// compares.
//   hyperframes  the pinned HyperFrames CLI (key from providers/visual/hyperframes/package.json and bun.lock)
//   audio-pack   the files of the shared audio pack (key from library/audio/pack.json); the index stays in the
//                program folder, the addon holds only sfx/ and bgm/. Installed, linked and checked by audio-pack.ts
//                (`fishcut library install|link|check`, in the app and a checkout)
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { DATA_DIR_ENV, defaultDataDir } from "../data-folder.ts";
import { PROGRAM_ROOT, programBuild } from "../program-root.ts";
import { systemCause } from "../protocol/failure.ts";
import contract from "./addons.json" with { type: "json" };

export type AddonId = keyof typeof contract.addons;
export const ADDON_IDS = Object.keys(contract.addons) as AddonId[];

/** Names another addons folder (tests, and the Proof daemon that runs on a temp data folder but uses this machine's addons). */
export const ADDONS_ENV = contract.env;

/** The HyperFrames pin files (in a pin folder) its key hashes and its install copies, in order. */
export const HYPERFRAMES_PIN_FILES: readonly string[] =
	contract.addons.hyperframes.key_files;

/** The Fishcut CLI arguments that install an addon (`library install`), the same in the app and a checkout. */
export function addonInstallArgs(id: AddonId): readonly string[] {
	return contract.addons[id].install;
}

/**
 * The default 실행 이름 (docs/glossary.md) of this program folder's CLI (#2278): `fishcut` in fishcut.app (the 터미널
 * 명령 its menu links onto PATH) and `./fishcut` in a checkout (the launcher at its root). The daemon, the screen and the
 * provider scripts cannot see which name the CLI was run by (#2248, `cliCommand` in apps/cli/src/client.ts), so they name
 * a command only through this. addons.py `program_cli_name` is the same rule for the Python provider scripts.
 */
export function programCliName(root: string = PROGRAM_ROOT): string {
	return programBuild(root) ? "fishcut" : "./fishcut";
}

/**
 * The app menu item that links the 터미널 명령 onto PATH (apps/desktop/bridge.cjs TERMINAL_MENU.install), or null in a
 * checkout, whose `./fishcut` needs no setup. A hint that names `fishcut` adds it, since the app puts nothing on PATH by
 * itself.
 */
export function terminalMenuItem(root: string = PROGRAM_ROOT): string | null {
	return programBuild(root) ? contract.terminal_menu_install : null;
}

/**
 * Where the app's terminal command comes from, as a sentence to put after a Korean message that names a command. Empty
 * in a checkout. The screen says the same in apps/web/src/shared/lib/cli-hint.ts.
 */
export function terminalMenuNote(root: string = PROGRAM_ROOT): string {
	const menu = terminalMenuItem(root);
	return menu
		? ` 터미널 명령이 없으면 앱 메뉴 「${menu}」로 먼저 만드세요.`
		: "";
}

/**
 * The command a "not installed" reason names for each addon: `cli` (the program words; the Fishcut CLI passes the name
 * it was run by, #2248) and the install arguments. Without `cli` it is this program folder's default name (`programCliName`).
 */
export function addonInstallCommand(
	id: AddonId,
	cli: string = programCliName(),
): string {
	return [cli, ...addonInstallArgs(id)].join(" ");
}

/**
 * What a daemon message says for a command that starts with `programCliName`: the command in backticks and, in
 * fishcut.app, where its `fishcut` comes from. For the messages the screen and the CLI show from the daemon, which
 * cannot know whether the person has put the app's command on PATH yet.
 */
export function cliAdvice(
	command: string,
	root: string = PROGRAM_ROOT,
): string {
	const menu = terminalMenuItem(root);
	return menu
		? `\`${command}\` (install the terminal command first from the app menu: ${menu})`
		: `\`${command}\``;
}

/** The addons folder: $FISHCUT_ADDONS_DIR, else <data folder>/addons (the data folder: $FISHCUT_DATA_DIR or ~/.fishcut). */
export function addonsDir(env: NodeJS.ProcessEnv = process.env): string {
	const set = env[ADDONS_ENV]?.trim();
	if (set) return resolve(set);
	return join(
		resolve(env[DATA_DIR_ENV]?.trim() || defaultDataDir(env.HOME || homedir())),
		contract.folder,
	);
}

/** Where one version of an addon is: <addons folder>/<id>/<key>. */
export function addonDir(
	id: AddonId,
	key: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	return join(addonsDir(env), id, key);
}

/** The folder of a program folder that holds an addon's pin (hyperframes: its package.json, audio-pack: pack.json). */
export function addonPinDir(id: AddonId, root: string = PROGRAM_ROOT): string {
	return join(root, contract.addons[id].pin_dir);
}

const sha256 = (parts: readonly Buffer[]): string => {
	const hash = createHash("sha256");
	for (const p of parts) hash.update(p);
	return hash.digest("hex");
};

/**
 * The HyperFrames key of a pin folder: `<pinned hyperframes version>-<first 12 hex of sha256(package.json + bun.lock)>`
 * (`0.9.16-1a2b3c4d5e6f`); undefined when a pin file is missing or names no hyperframes version.
 */
export function hyperframesKey(pinDir: string): string | undefined {
	try {
		const files = HYPERFRAMES_PIN_FILES.map((f) =>
			readFileSync(join(pinDir, f)),
		);
		const version = pinnedHyperFramesVersion(pinDir);
		if (!version) return undefined;
		return `${version}-${sha256(files).slice(0, 12)}`;
	} catch {
		return undefined;
	}
}

/** Why a pin folder gives no key: a file that is missing or cannot be read, or a package.json without the version. */
export function hyperframesPinProblem(pinDir: string): string {
	try {
		for (const name of HYPERFRAMES_PIN_FILES) readFileSync(join(pinDir, name));
		JSON.parse(readFileSync(join(pinDir, "package.json"), "utf8"));
	} catch (error) {
		return systemCause(error) ?? "cause not reported";
	}
	return "package.json names no hyperframes version";
}

/** The hyperframes version a pin folder's package.json depends on, or undefined. */
export function pinnedHyperFramesVersion(pinDir: string): string | undefined {
	try {
		const pkg = JSON.parse(readFileSync(join(pinDir, "package.json"), "utf8"));
		const v = pkg?.dependencies?.hyperframes;
		return typeof v === "string" && /^[0-9A-Za-z.+-]+$/.test(v) ? v : undefined;
	} catch {
		return undefined;
	}
}

export interface AudioPackFile {
	readonly path: string;
	readonly byteLength: number;
}

export interface AudioPackManifest {
	readonly tag: string;
	readonly sha256: string;
	readonly files: readonly AudioPackFile[];
}

const TAG = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const PACK_PATH = /^(sfx|bgm)\/[^\\:\0]+$/;

/** The pack.json of an audio folder (the fields the lookup needs), or undefined without a readable one (a public export). */
export function audioPackManifest(
	audioDir: string,
): AudioPackManifest | undefined {
	try {
		return readAudioPack(audioDir);
	} catch {
		return undefined;
	}
}

/** The same record; throws why it cannot be used. */
function readAudioPack(audioDir: string): AudioPackManifest {
	const wrong = () => new Error("its fields are not a pack's");
	const data = JSON.parse(
		readFileSync(
			join(audioDir, contract.addons["audio-pack"].manifest),
			"utf8",
		),
	);
	if (
		typeof data?.tag !== "string" ||
		!TAG.test(data.tag) ||
		typeof data.sha256 !== "string" ||
		!/^[0-9a-f]{64}$/.test(data.sha256) ||
		!Array.isArray(data.files)
	)
		throw wrong();
	const files: AudioPackFile[] = [];
	for (const f of data.files) {
		if (
			typeof f?.path !== "string" ||
			!PACK_PATH.test(f.path) ||
			f.path.split("/").includes("..") ||
			typeof f.byteLength !== "number"
		)
			throw wrong();
		files.push({ path: f.path, byteLength: f.byteLength });
	}
	return { tag: data.tag, sha256: data.sha256, files };
}

/** The audio-pack key: `<tag>-<first 12 hex of the pack's sha256>` (`assets-audio-v6-4d7fb63323c2`). */
export function audioPackKey(manifest: AudioPackManifest): string {
	return `${manifest.tag}-${manifest.sha256.slice(0, 12)}`;
}

/** The audio-pack addon folder of the pack.json next to an index (it holds sfx/ and bgm/), or undefined without one. */
export function audioPackDir(
	audioDir: string,
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	const manifest = audioPackManifest(audioDir);
	return manifest
		? addonDir("audio-pack", audioPackKey(manifest), env)
		: undefined;
}

/** `rel` under `base` when it stays inside it (lexically: no absolute path, no `..`), else undefined. */
function within(base: string, rel: string): string | undefined {
	if (isAbsolute(rel)) return undefined;
	const n = normalize(rel);
	if (n === ".." || n.startsWith(`..${sep}`) || n === ".") return undefined;
	return join(base, n);
}

const isFile = (path: string): boolean => {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
};

/**
 * The file a row of the index in `audioDir` names (`audio/sfx/...`, relative to the library root that holds `audioDir`):
 * first in the audio-pack addon of that folder's pack.json, then next to the index (a checkout's own or linked files,
 * or a public export's own sounds). Undefined when neither has it or the path leaves its folder.
 */
export function libraryAudioFile(
	audioDir: string,
	rel: string,
	env: NodeJS.ProcessEnv = process.env,
	packDir?: string,
): string | undefined {
	const candidates: (string | undefined)[] = [];
	const pack = rel.startsWith("audio/")
		? (packDir ?? audioPackDir(audioDir, env))
		: undefined;
	if (pack) candidates.push(within(pack, rel.slice("audio/".length)));
	candidates.push(within(dirname(audioDir), rel));
	return candidates.find((c): c is string => !!c && isFile(c));
}

/**
 * Why the shared audio pack of `audioDir` is not on this machine, as one line that names the install commands (run by
 * `cli`, as in addonInstallCommand); null when every file of its pack.json is in the addon folder with the pinned size
 * (library check hashes them). A program folder without pack.json (a public export) has no shared pack: its people
 * index their own sounds.
 */
export function audioPackMissing(
	audioDir: string = addonPinDir("audio-pack"),
	env: NodeJS.ProcessEnv = process.env,
	cli: string = programCliName(),
): string | null {
	let manifest: AudioPackManifest;
	try {
		manifest = readAudioPack(audioDir);
	} catch (error) {
		const why = systemCause(error) ?? (error as Error).message;
		if (why !== "ENOENT")
			return `the shared audio pack's record ${join(audioDir, contract.addons["audio-pack"].manifest)} cannot be used (${why})`;
		return `this program folder has no shared audio pack (${join(audioDir, contract.addons["audio-pack"].manifest)}); index your own sounds (packages/core/library/README.md)`;
	}
	const dir = addonDir("audio-pack", audioPackKey(manifest), env);
	const absent = manifest.files.filter((f) => {
		const file = within(dir, f.path);
		if (!file) return true;
		try {
			const st = statSync(file);
			return !st.isFile() || st.size !== f.byteLength;
		} catch {
			return true;
		}
	}).length;
	if (absent === 0) return null;
	return `the shared audio pack ${manifest.tag} is not installed in ${dir} (${absent} of ${manifest.files.length} files missing or another size); install it with \`${addonInstallCommand("audio-pack", cli)}\`, or link a folder that has it with \`${cli} library link <folder>\``;
}
