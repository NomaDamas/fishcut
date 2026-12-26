// The HyperFrames provider: renders a composition with the HyperFrames CLI pinned in hyperframes/ (next to this file), run the
// way `fishcut hf` (apps/cli/src/hf.ts, hyperframes-command.ts) runs it. How to run it (binary, environment with telemetry off and GEMINI_API_KEY removed,
// final-render capture flags) is one file both read: hyperframes/runtime.json. The GPU mode and quality are
// this model's params in models.json (the GPU default comes from the repeat-render measurement of #883).
// The pin (package.json, bun.lock, runtime.json) stays here in the program folder; the install is an addon in the data
// folder (packages/core/addons, `fishcut addons install hyperframes`), with a checkout's own node_modules as the
// developer fallback (hyperframesInstallDirs). composition-cli.ts is the program side.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
	addonDir,
	addonInstallCommand,
	hyperframesKey,
	pinnedHyperFramesVersion,
} from "../../addons/index.ts";
import { ffmpegMissing } from "../../ffmpeg/index.ts";
import { PROGRAM_ROOT } from "../../program-root.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { type ExchangeFiles, LocalProvider } from "../local.ts";
import type { RunContext } from "../provider.ts";
import type {
	CompositionClip,
	CompositionRequest,
	VisualComposition,
} from "./composition.ts";
import gsapPinJson from "./hyperframes/gsap.json" with { type: "json" };

export const COMPOSITION_CLI = join(import.meta.dir, "composition-cli.ts");
/** The shared run settings of the pinned HyperFrames CLI (also read by `fishcut hf`). */
export const HYPERFRAMES_RUNTIME = resolve(
	import.meta.dir,
	"hyperframes/runtime.json",
);

export interface GsapPin {
	readonly version: string;
	readonly sha256: string;
	readonly url: string;
}

/** The one provider-owned GSAP pin, also read by the Python composition tools. */
export const GSAP_PIN = gsapPinJson as GsapPin;

export function gsapFileSha256(file: string): string | null {
	try {
		return createHash("sha256").update(readFileSync(file)).digest("hex");
	} catch {
		return null;
	}
}

function matchesGsapPin(file: string, pin: GsapPin): boolean {
	return gsapFileSha256(file) === pin.sha256;
}

/** Where an install folder keeps the GSAP file HyperFrames ships, relative to the folder. */
const gsapIn = (pin: GsapPin): string =>
	`node_modules/hyperframes/dist/vendor/npm/gsap@${pin.version}/dist/gsap.min.js`;

/**
 * The provider-pinned gsap.min.js shipped by the installed HyperFrames (hyperframesInstall), after checking its bytes;
 * null when no install folder has it with the pinned bytes.
 */
export function pinnedGsap(
	runtimeFile: string = HYPERFRAMES_RUNTIME,
	pin: GsapPin = GSAP_PIN,
	env: NodeJS.ProcessEnv = process.env,
): string | null {
	return hyperframesInstall(runtimeFile, ["gsap"], pin, env)?.gsap ?? null;
}

export interface HyperFramesRuntime {
	/** Binary path relative to the runtime file's folder. */
	readonly bin: string;
	readonly env: { readonly [name: string]: string };
	readonly drop_env: readonly string[];
	readonly snapshot_args: readonly string[];
	readonly final_render: {
		readonly workers: string;
		readonly capture: readonly string[];
	};
}

export function readRuntime(file: string): HyperFramesRuntime {
	return JSON.parse(readFileSync(file, "utf8")) as HyperFramesRuntime;
}

/** Absolute path of the pinned binary a runtime file names, in an install folder (default: the runtime file's folder). */
export function runtimeBin(
	file: string,
	runtime = readRuntime(file),
	dir: string = dirname(file),
): string {
	return resolve(dir, runtime.bin);
}

/** The command that installs the pinned HyperFrames into the data folder (the app's CLI has it too; packages/core/addons). */
export const HYPERFRAMES_INSTALL_HINT = addonInstallCommand("hyperframes");

/** What a caller needs from the pinned install: the binary (a render) and the GSAP file it ships (a composition start). */
export type HyperFramesPart = "bin" | "gsap";

/** The data folder's addon folder for the pin next to a runtime file (package.json, bun.lock), or undefined without one. */
export function hyperframesAddonDir(
	file: string = HYPERFRAMES_RUNTIME,
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	const key = hyperframesKey(dirname(file));
	return key ? addonDir("hyperframes", key, env) : undefined;
}

/**
 * The folders the pinned HyperFrames may be installed in, in lookup order: the data folder's addon
 * (`<addons>/hyperframes/<key>`, `fishcut addons install hyperframes`), then the runtime file's own folder (a checkout's
 * developer install, `node_modules` next to bun.lock; the tests that start a daemon on a temp data folder install
 * there). fishcut.app never has the second: its program folder is read only. Read at call time, so a daemon that set
 * FISHCUT_DATA_DIR after its imports looks in its own data folder.
 */
export function hyperframesInstallDirs(
	file: string = HYPERFRAMES_RUNTIME,
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	const addon = hyperframesAddonDir(file, env);
	return addon ? [addon, dirname(file)] : [dirname(file)];
}

export interface HyperFramesInstall {
	/** The install folder (it holds node_modules). */
	readonly dir: string;
	/** The binary the runtime file names, in that folder (null when it names none). */
	readonly bin: string | null;
	/** The pinned GSAP file of that folder, when `gsap` was asked for. */
	readonly gsap: string | null;
}

/** What `dir` lacks of `parts` (a path relative to dir), or undefined when it serves them all. */
function installLacks(
	dir: string,
	file: string,
	runtime: HyperFramesRuntime,
	parts: readonly HyperFramesPart[],
	pin: GsapPin,
): string | undefined {
	if (parts.includes("bin") && !existsSync(runtimeBin(file, runtime, dir)))
		return runtime.bin;
	// an install of another pin (a checkout's node_modules left from before a version bump) does not count
	const want = pinnedHyperFramesVersion(dirname(file));
	if (want) {
		let have: unknown;
		try {
			have = JSON.parse(
				readFileSync(
					join(dir, "node_modules/hyperframes/package.json"),
					"utf8",
				),
			).version;
		} catch {
			have = undefined;
		}
		if (have !== want) return `node_modules/hyperframes ${want}`;
	}
	if (parts.includes("gsap") && !matchesGsapPin(join(dir, gsapIn(pin)), pin))
		return `${gsapIn(pin)} (sha256 ${pin.sha256})`;
	return undefined;
}

/** What install folder `dir` lacks of `parts` for the pin next to `file` (a path relative to dir), or undefined. */
export function hyperframesLacks(
	dir: string,
	file: string = HYPERFRAMES_RUNTIME,
	parts: readonly HyperFramesPart[] = ["bin", "gsap"],
	pin: GsapPin = GSAP_PIN,
): string | undefined {
	return installLacks(dir, file, readRuntime(file), parts, pin);
}

/** The first install folder (hyperframesInstallDirs) that serves `parts`, or undefined. */
export function hyperframesInstall(
	file: string = HYPERFRAMES_RUNTIME,
	parts: readonly HyperFramesPart[] = ["bin", "gsap"],
	pin: GsapPin = GSAP_PIN,
	env: NodeJS.ProcessEnv = process.env,
): HyperFramesInstall | undefined {
	if (!existsSync(file)) return undefined;
	const runtime = readRuntime(file);
	for (const dir of hyperframesInstallDirs(file, env))
		if (installLacks(dir, file, runtime, parts, pin) === undefined)
			return {
				dir,
				bin:
					typeof runtime.bin === "string"
						? runtimeBin(file, runtime, dir)
						: null,
				gsap: parts.includes("gsap") ? join(dir, gsapIn(pin)) : null,
			};
	return undefined;
}

/**
 * Why the pinned HyperFrames a runtime file names cannot serve `parts`, as one line that names the install folder (the
 * data folder's addon when the runtime file has a pin next to it) and ends with the install command; null when an
 * install folder can. The one install check: the provider, the daemon's composition jobs, `fishcut addons` and the Proof
 * preflight (scripts/proof/lib/hyperframes-ready.ts) all call it.
 */
export function hyperframesMissing(
	file: string = HYPERFRAMES_RUNTIME,
	parts: readonly HyperFramesPart[] = ["bin", "gsap"],
	pin: GsapPin = GSAP_PIN,
	env: NodeJS.ProcessEnv = process.env,
): string | null {
	if (!existsSync(file)) return `no HyperFrames runtime file ${file}`;
	if (hyperframesInstall(file, parts, pin, env)) return null;
	const [first = dirname(file)] = hyperframesInstallDirs(file, env);
	const missing = installLacks(first, file, readRuntime(file), parts, pin);
	const rel = relative(PROGRAM_ROOT, first);
	const where = rel.startsWith("..") || isAbsolute(rel) ? first : rel;
	return `the pinned HyperFrames is not installed in ${where} (no ${missing}); install it once with \`${HYPERFRAMES_INSTALL_HINT}\``;
}

/** The environment HyperFrames runs in: `base` without drop_env, plus env (telemetry and skill checks off). */
export function runtimeEnv(
	runtime: HyperFramesRuntime,
	base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(base))
		if (v !== undefined && !runtime.drop_env.includes(k)) env[k] = v;
	return { ...env, ...runtime.env };
}

export interface HyperFramesProviderOptions {
	/** Provider id (default `hyperframes`); tests register a second one over a fake binary. */
	readonly id?: string;
	/** Runtime file (default hyperframes/runtime.json next to this file). */
	readonly runtime?: string;
}

export class HyperFramesProvider
	extends LocalProvider
	implements VisualComposition
{
	readonly id: string;
	readonly label = "HyperFrames";
	readonly description =
		"HyperFrames 컴포지션을 이 기기에서 영상으로 그립니다.";
	readonly capabilities = [CAPABILITIES.visualComposition];
	readonly runtime: string;

	constructor(options: HyperFramesProviderOptions = {}) {
		super();
		this.id = options.id ?? "hyperframes";
		this.runtime = options.runtime ?? HYPERFRAMES_RUNTIME;
	}

	protected command(files: ExchangeFiles): string[] {
		return [process.execPath, COMPOSITION_CLI, files.request, files.result];
	}

	override async available(): Promise<{ ok: boolean; reason?: string }> {
		if (!existsSync(this.runtime))
			return { ok: false, reason: `no runtime file ${this.runtime}` };
		const missing = hyperframesMissing(this.runtime, ["bin"]);
		if (missing) return { ok: false, reason: missing };
		const ffmpeg = ffmpegMissing();
		if (ffmpeg) return { ok: false, reason: ffmpeg };
		return { ok: true };
	}

	renderComposition(
		req: CompositionRequest,
		ctx: RunContext,
	): Promise<CompositionClip> {
		return this.exchange<CompositionClip>(
			"composition",
			{
				dir: req.dir,
				entry: req.entry ?? "index.html",
				alpha: req.alpha,
				out: req.out,
				runtime: this.runtime,
				params: req.model.params,
			},
			ctx,
		);
	}
}
