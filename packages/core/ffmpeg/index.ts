// Where the pinned ffmpeg and ffprobe are (packages/core/ffmpeg/README.md, #1114). Node only, not part of the browser
// bundle. Every caller takes FFMPEG and FFPROBE from here and never looks them up on PATH; programs Fishcut starts
// (the Python providers, HyperFrames, ManimGL, yt-dlp, demucs) get the same two through ffmpegEnv().
//   fishcut.app: <program folder>/ffmpeg (apps/desktop/stage.ts copies the build folder there)
//   a checkout:  the build folder of this checkout's pin, $FISHCUT_FFMPEG_CACHE/builds/<build id>
//                (default ~/.cache/fishcut/ffmpeg), made by `./fishcut ffmpeg build`
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { PROGRAM_ROOT } from "../program-root.ts";

export { reverseVideoFile } from "./reverse.ts";
export { displayRotation, shownSize, type TurnedStream } from "./rotation.ts";

const ALPHA_PIX_FMTS =
	/^(yuva|rgba|bgra|argb|abgr|gbrap|ya8|ya16|rgba64|bgra64)/;

/** Whether a picture stream carries alpha (ffprobe's `pix_fmt` and VP9/WebM `alpha_mode`). */
export function hasAlpha(v: {
	pix_fmt?: string;
	tags?: { alpha_mode?: string; ALPHA_MODE?: string };
}): boolean {
	return (
		ALPHA_PIX_FMTS.test(v.pix_fmt ?? "") ||
		(v.tags?.alpha_mode ?? v.tags?.ALPHA_MODE) === "1"
	);
}

/** The data file that pins every source and flag of the build. */
export const FFMPEG_PIN_FILE = "packages/core/ffmpeg/pin.json";
/** The script that builds it; part of the build id. Not in fishcut.app. */
export const FFMPEG_BUILD_SCRIPT = "scripts/ffmpeg/build.sh";
/** The build folder's place inside a packed program folder. */
export const PROGRAM_FFMPEG_DIR = "ffmpeg";
/** What a caller sets for the programs it starts; the Python providers read only these. */
export const FFMPEG_ENV = "FISHCUT_FFMPEG";
export const FFPROBE_ENV = "FISHCUT_FFPROBE";
export const FFMPEG_BUILD_HINT =
	"run `./fishcut ffmpeg build` (packages/core/ffmpeg/README.md, about 2 minutes)";

/** The build cache: $FISHCUT_FFMPEG_CACHE or ~/.cache/fishcut/ffmpeg (scripts/ffmpeg/build.sh uses the same). */
export function ffmpegCache(env: NodeJS.ProcessEnv = process.env): string {
	return (
		env.FISHCUT_FFMPEG_CACHE || join(homedir(), ".cache", "fishcut", "ffmpeg")
	);
}

/**
 * The build id of a checkout: `<ffmpeg version>-<first 12 hex of sha256(pin.json + build.sh)>`, as
 * `scripts/ffmpeg/build.sh id` prints it. Undefined where the two files are not both there (fishcut.app).
 */
export function ffmpegBuildId(root: string = PROGRAM_ROOT): string | undefined {
	let pin: Buffer;
	let script: Buffer;
	try {
		pin = readFileSync(join(root, FFMPEG_PIN_FILE));
		script = readFileSync(join(root, FFMPEG_BUILD_SCRIPT));
	} catch {
		return undefined;
	}
	const version = (
		JSON.parse(pin.toString("utf8")) as { ffmpeg: { version: string } }
	).ffmpeg.version;
	const hash = createHash("sha256")
		.update(pin)
		.update(script)
		.digest("hex")
		.slice(0, 12);
	return `${version}-${hash}`;
}

/** The folder holding bin/ffmpeg and bin/ffprobe: the program folder's own, else this checkout's build. */
export function ffmpegHome(
	root: string = PROGRAM_ROOT,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const packed = join(root, PROGRAM_FFMPEG_DIR);
	if (existsSync(join(packed, "bin", "ffmpeg"))) return packed;
	const id = ffmpegBuildId(root);
	return id ? join(ffmpegCache(env), "builds", id) : packed;
}

export const FFMPEG_HOME = ffmpegHome();
export const FFMPEG = join(FFMPEG_HOME, "bin", "ffmpeg");
export const FFPROBE = join(FFMPEG_HOME, "bin", "ffprobe");

/** Why the pinned programs cannot run here and what to do, or undefined when both are there. */
export function ffmpegMissing(home: string = FFMPEG_HOME): string | undefined {
	const missing = ["ffmpeg", "ffprobe"].filter(
		(name) => !existsSync(join(home, "bin", name)),
	);
	if (missing.length === 0) return undefined;
	return `the pinned ${missing.join(" and ")} is not built (${join(home, "bin")}); ${FFMPEG_BUILD_HINT}`;
}

/**
 * The environment for a program Fishcut starts: FISHCUT_FFMPEG and FISHCUT_FFPROBE (what the Python providers read),
 * and the build's bin folder first on PATH, for third-party programs that run ffmpeg by name (HyperFrames, ManimGL,
 * demucs). Never the other way round: Fishcut's own code does not read PATH for them.
 */
export function ffmpegEnv(
	env: NodeJS.ProcessEnv = process.env,
	home: string = FFMPEG_HOME,
): NodeJS.ProcessEnv {
	const bin = join(home, "bin");
	const rest = (env.PATH ?? "")
		.split(delimiter)
		.filter((dir) => dir && dir !== bin);
	return {
		...env,
		[FFMPEG_ENV]: join(bin, "ffmpeg"),
		[FFPROBE_ENV]: join(bin, "ffprobe"),
		PATH: [bin, ...rest].join(delimiter),
	};
}

/** Sets ffmpegEnv() on this process, so every program it starts gets it (the daemon, the CLI, test runs). */
export function useFfmpegEnv(): void {
	const next = ffmpegEnv(process.env);
	process.env[FFMPEG_ENV] = next[FFMPEG_ENV];
	process.env[FFPROBE_ENV] = next[FFPROBE_ENV];
	process.env.PATH = next.PATH;
}

/** `bun packages/core/ffmpeg/index.ts`: prints shell exports for bash and Python entry points (./fishcut, the Proof). */
if (import.meta.main) {
	const env = ffmpegEnv(process.env);
	const quote = (v: string | undefined) =>
		`'${(v ?? "").replaceAll("'", "'\\''")}'`;
	for (const key of [FFMPEG_ENV, FFPROBE_ENV, "PATH"])
		console.log(`export ${key}=${quote(env[key])}`);
	const why = ffmpegMissing();
	if (why) console.error(`fishcut: ${why}`);
}
