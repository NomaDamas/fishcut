// The 3D stage overlap check (#411, editor goal row 15) behind one function, so a current job can ask whether bodies,
// props and the set pass into each other, or an arm breaks its joint limits, before anything is rendered. It runs the 3D
// kit's `cli.py overlap <cuts> --json` (what `fishcut 3d overlap` runs, apps/cli/src/three-d.ts) with python3 from PATH,
// the way the EEVEE path of stage3d-cli.ts runs the kit, so fishcut.app's daemon runs it too (#2281). That needs Python
// 3.11 or later and node: without python3 it fails with `tool_missing`, and the kit itself names an older Python or a
// missing node. It runs toon3d cuts in Node with no pixels (stage3d/README.md "겹침 검사"), and on macOS that node runs
// in the kit's sandbox (stage3d/toon3d/scene.sb, #2311): a cuts file's project `modules` are code from whoever made the
// project, and there they read only the kit and the job, write nothing, open no socket and start nothing. Where there is
// no sandbox the kit refuses cuts that use project modules (exit 2). The check reads the cuts file where it is: an
// `overlap.json` next to it adds rules and its `modules` folders resolve from it, so it is never copied. Exit 0 = nothing
// overlaps, 1 = failures (both print the JSON report), 2 = the check could not run (not a toon3d file, bad rules, a broken
// scene, project modules with no sandbox).

import { dirname, join } from "node:path";
import { safeExternalTail } from "../error-text.ts";
import { ProviderError } from "../provider.ts";

/** One failure: two named solids (`<actor>:<part>` or a set piece) too deep into each other, or an arm past a limit. */
export interface OverlapFail {
	readonly cut: string;
	readonly a: string;
	readonly b: string;
	readonly worst: number;
	readonly worst_frame: number;
	readonly first: number;
	readonly last: number;
	readonly frames: number;
	readonly joint?: boolean;
	readonly limit?: number;
	readonly at?: unknown;
}

export interface OverlapReport {
	/** True when nothing overlaps beyond the tolerance and no arm passes its limits. */
	readonly ok: boolean;
	readonly fails: readonly OverlapFail[];
	/** Per checked cut: frames, step, set pieces, arm maxima (the report as it is). */
	readonly cuts: readonly {
		readonly cut: string;
		readonly [key: string]: unknown;
	}[];
}

export interface OverlapRequest {
	/** Absolute path of the toon3d cuts file. */
	readonly file: string;
	/** Only these cut ids (default: every cut). */
	readonly only?: readonly string[];
	/** Check every n-th frame (default: the rules' step). */
	readonly step?: number;
}

/** The kit's command line in this program folder. */
const KIT_CLI = join(import.meta.dir, "stage3d", "kit", "cli.py");

export async function checkStage3dOverlap(
	req: OverlapRequest,
	opts: {
		readonly signal?: AbortSignal;
		/** The environment whose PATH has python3 and node (default: this process's). */
		readonly env?: NodeJS.ProcessEnv;
	} = {},
): Promise<OverlapReport> {
	const env = opts.env ?? process.env;
	const python = Bun.which("python3", { PATH: env.PATH ?? "" });
	if (!python)
		throw new ProviderError(
			"tool_missing",
			`python3 is not on PATH: the overlap check runs the 3D kit (${KIT_CLI}) with Python 3.11 or later; install one (https://www.python.org/downloads/ or \`brew install python\`)`,
		);
	const cmd = [
		python,
		KIT_CLI,
		"overlap",
		req.file,
		"--json",
		...(req.step !== undefined ? ["--step", String(req.step)] : []),
		...(req.only && req.only.length > 0 ? ["--only", ...req.only] : []),
	];
	const proc = Bun.spawn(cmd, {
		cwd: dirname(req.file),
		env,
		stdout: "pipe",
		stderr: "pipe",
	});
	const stop = () => proc.kill();
	opts.signal?.addEventListener("abort", stop, { once: true });
	try {
		const [out, err, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		if (opts.signal?.aborted)
			throw new ProviderError("cancelled", "the overlap check was cancelled");
		if (code !== 0 && code !== 1)
			throw new ProviderError(
				"overlap_failed",
				`the overlap check did not run (exit ${code}): ${safeExternalTail(err, 12, 1500)}`,
			);
		let report: { fails: OverlapFail[]; cuts: OverlapReport["cuts"] };
		try {
			report = JSON.parse(out);
		} catch {
			throw new ProviderError(
				"overlap_failed",
				`the overlap check printed no report: ${safeExternalTail(out || err)}`,
			);
		}
		return {
			ok: report.fails.length === 0,
			fails: report.fails,
			cuts: report.cuts,
		};
	} finally {
		opts.signal?.removeEventListener("abort", stop);
	}
}
