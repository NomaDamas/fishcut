// Runs tasks in the Electron page (candidate 가) and returns their results. Bundles page.ts first.
import { join } from "node:path";
import { FFMPEG } from "../../../../../packages/core/ffmpeg/index.ts";
import { findElectron } from "../../../e2e/tools.ts";

const HERE = import.meta.dir;
const BENCH = join(HERE, "..");

export interface BrowserTask {
	id: string;
	fn: string;
	args?: unknown[];
	/** Capture the returned `rect` of the page (the Chrome HTML text reference) as raw RGBA. */
	capture?: boolean;
}

export interface BrowserRun {
	userAgent: string;
	electron: string;
	chrome: string;
	gpu: Record<string, string> | null;
	tasks: Record<string, unknown>;
	error?: string;
}

let bundled: Promise<void> | undefined;
export function bundlePage(): Promise<void> {
	bundled ??= (async () => {
		const r = await Bun.build({
			entrypoints: [join(HERE, "page.ts")],
			outdir: join(BENCH, ".run"),
			target: "browser",
			naming: "page.js",
		});
		if (!r.success)
			throw new Error(`page bundle failed: ${r.logs.map(String).join("\n")}`);
	})();
	return bundled;
}

/** The one Electron install (apps/desktop/electron, or FISHCUT_ELECTRON); the bench has no copy of its own. */
export function electronPath(): string {
	const found = findElectron();
	if (!found.ok) throw new Error(`${found.reason}\n  fix: ${found.fix}`);
	return found.path;
}

export async function runBrowser(
	root: string,
	outDir: string,
	run: number,
	tasks: BrowserTask[],
): Promise<BrowserRun> {
	await bundlePage();
	const jobFile = join(outDir, `browser-job${run}.json`);
	await Bun.write(
		jobFile,
		JSON.stringify({ root, outDir, run, tasks, ffmpeg: FFMPEG }),
	);
	const proc = Bun.spawn(
		[
			electronPath(),
			// The switch only takes effect on the command line (app.commandLine is too late for the display).
			"--force-device-scale-factor=1",
			join(HERE, "main.cjs"),
			jobFile,
		],
		{
			stdout: "pipe",
			stderr: "pipe",
			stdin: "ignore",
		},
	);
	const [, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	const file = Bun.file(join(outDir, `browser-run${run}.json`));
	if (!(await file.exists()))
		throw new Error(
			`electron exited ${code} without results: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
		);
	const result = (await file.json()) as BrowserRun;
	if (result.error) throw new Error(`browser run ${run}: ${result.error}`);
	return result;
}
