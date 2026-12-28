// Runs tasks in a separate bun process with the Skia candidate (skia/main.ts) and returns their results.
import { join } from "node:path";
import type { BrowserTask } from "../browser/run.ts";

export interface SkiaRun {
	runtime: string;
	canvas: string;
	tasks: Record<string, unknown>;
	error?: string;
}

export async function runSkia(
	root: string,
	outDir: string,
	run: number,
	tasks: BrowserTask[],
): Promise<SkiaRun> {
	const jobFile = join(outDir, `skia-job${run}.json`);
	await Bun.write(jobFile, JSON.stringify({ root, outDir, run, tasks }));
	const proc = Bun.spawn(
		[process.execPath, join(import.meta.dir, "main.ts"), jobFile],
		{ stdout: "pipe", stderr: "pipe", stdin: "ignore" },
	);
	const [, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	const file = Bun.file(join(outDir, `skia-run${run}.json`));
	if (!(await file.exists()))
		throw new Error(
			`skia runner exited ${code} without results: ${stderr.trim().split("\n").slice(-5).join(" | ")}`,
		);
	const result = (await file.json()) as SkiaRun;
	if (result.error) throw new Error(`skia run ${run}: ${result.error}`);
	return result;
}
