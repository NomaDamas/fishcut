// Installs the pinned HyperFrames as an addon (packages/core/addons/README.md): `fishcut addons install hyperframes` (`fishcut
// hf` names that command when neither the addon nor a checkout's own node_modules has it). The pin files (package.json, bun.lock)
// are copied out of the program folder into a new temp folder next to <addons>/hyperframes/<key>, `bun install
// --frozen-lockfile` runs there with the bun this process runs on (fishcut.app's bin/bun; Finder's PATH has no bun),
// the result is checked (binary, pinned version, GSAP bytes) and the folder is renamed into place in one step. Nothing
// runs inside the program folder: in fishcut.app that is the signed app. A second install of the same pin finds it and
// does nothing; one racing it keeps the folder that landed first.
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
	HYPERFRAMES_PIN_FILES,
	hyperframesPinProblem,
} from "../../addons/index.ts";
import { safeExternalTail } from "../error-text.ts";
import {
	HYPERFRAMES_RUNTIME,
	hyperframesAddonDir,
	hyperframesLacks,
} from "./hyperframes.ts";

export class HyperFramesInstallError extends Error {}

export interface HyperFramesInstallResult {
	/** The addon folder. */
	readonly dir: string;
	/** False when the addon was already there. */
	readonly installed: boolean;
	/** `bun install` output (stdout and stderr), empty when nothing ran. */
	readonly log: string;
}

export interface HyperFramesInstallOptions {
	readonly runtime?: string;
	readonly env?: NodeJS.ProcessEnv;
	/** The bun that runs `install` (default: the one running this process). */
	readonly bun?: string;
}

/** Install the pinned HyperFrames into the data folder's addon folder, unless it is there already. */
export function installHyperFrames(
	options: HyperFramesInstallOptions = {},
): HyperFramesInstallResult {
	const runtime = options.runtime ?? HYPERFRAMES_RUNTIME;
	const env = options.env ?? process.env;
	const target = hyperframesAddonDir(runtime, env);
	if (!target)
		throw new HyperFramesInstallError(
			`no HyperFrames pin (package.json, bun.lock) next to ${runtime} (${hyperframesPinProblem(dirname(runtime))})`,
		);
	if (existsSync(target)) {
		const lacks = hyperframesLacks(target, runtime);
		if (lacks === undefined) return { dir: target, installed: false, log: "" };
		throw new HyperFramesInstallError(
			`${target} exists but does not hold the pinned HyperFrames (no ${lacks}); it was left as it is: move it away and install again`,
		);
	}
	const parent = dirname(target);
	mkdirSync(parent, { recursive: true });
	const stage = mkdtempSync(join(parent, `.install-${basename(target)}-`));
	try {
		for (const name of HYPERFRAMES_PIN_FILES)
			copyFileSync(join(dirname(runtime), name), join(stage, name));
		const run = Bun.spawnSync(
			[options.bun ?? process.execPath, "install", "--frozen-lockfile"],
			{ cwd: stage, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
		);
		const log = `${run.stdout.toString()}${run.stderr.toString()}`;
		if (run.exitCode !== 0)
			throw new HyperFramesInstallError(
				`bun install --frozen-lockfile failed (exit ${run.exitCode}): ${safeExternalTail(log, 6, 1000) || "no output"}`,
			);
		const lacks = hyperframesLacks(stage, runtime);
		if (lacks !== undefined)
			throw new HyperFramesInstallError(
				`bun install did not give the pinned HyperFrames (no ${lacks}); nothing was installed`,
			);
		try {
			renameSync(stage, target);
		} catch (error) {
			// another install of the same pin landed first: keep it when it is whole
			if (existsSync(target) && hyperframesLacks(target, runtime) === undefined)
				return { dir: target, installed: false, log };
			throw error;
		}
		return { dir: target, installed: true, log };
	} finally {
		// gone after the rename; what is left is this install's own temp folder
		rmSync(stage, { recursive: true, force: true });
	}
}
