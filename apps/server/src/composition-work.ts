// HyperFrames composition worker job (worker process side of composition-jobs.ts). A composition folder in, one clip
// and plain JSON out; the worker never sees the document. Providers are built the same way the daemon built them.
// The provider renders into this job's private work folder; only after the render does placeClip move the clip into
// the project, once the destination folder's real path is checked to be inside the real project folder.
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	realpathSync,
	renameSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { type Json, truthy } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	type CompositionClip,
	type VisualComposition,
} from "@fishcut/core/providers";
import { within } from "./job-params.ts";
import {
	inProviderWorkDir,
	inWorkDir,
	providerRun,
	workerProvider,
} from "./provider-work.ts";
import { otherVolume } from "./storage.ts";
import type { WorkerJob } from "./worker.ts";

/** Written into a built composition folder; a folder without it is a person's, and a rebuild never replaces it. */
export const BUILD_MARKER = ".composition-build.json";

/** Makes the folder of `out` and gives its real path, refused unless that is inside the real project folder. */
export function realFolderOf(
	out: string,
	projectDir: string,
	what = "",
): string {
	const folder = dirname(out);
	mkdirSync(folder, { recursive: true });
	const real = realpathSync(folder);
	if (!within(real, realpathSync(projectDir)))
		throw new Error(
			`${what}${folder} resolves to ${real}, outside the project folder`,
		);
	return real;
}

/**
 * Moves a rendered clip from the work folder to `out` in the project. The destination folder is made, then its real
 * path must be inside the real project folder (a link swapped in during the render is refused); the clip is renamed,
 * or copied and removed when the two folders are on different volumes.
 */
export function placeClip(src: string, out: string, projectDir: string): void {
	const target = join(
		realFolderOf(out, projectDir, "the clip folder "),
		basename(out),
	);
	try {
		renameSync(src, target);
	} catch (error) {
		if (!otherVolume(error)) throw error;
		copyFileSync(src, target);
		unlinkSync(src);
	}
}

export const compositionWorkerJob: WorkerJob = {
	type: "composition.render",
	async run(params, ctx) {
		const { provider, model } = workerProvider<VisualComposition>(
			params,
			CAPABILITIES.visualComposition,
		);
		const out = String(params.out);
		return inProviderWorkDir(ctx, "composition-", async (workDir) => {
			const staged = join(workDir, "out", basename(out));
			const clip = await provider.renderComposition(
				{
					model,
					dir: String(params.dir),
					entry: String(params.entry),
					alpha: params.alpha === true,
					out: staged,
				},
				providerRun(ctx, workDir),
			);
			placeClip(staged, out, String(params.project_dir));
			return {
				...clip,
				file: out,
			} satisfies CompositionClip as unknown as Json;
		});
	},
};

/**
 * Moves the built folder `staged` to `out` in the project: `out`'s parent folder is made and its real path must be
 * inside the real project folder; an earlier build there (it has the marker) is replaced, anything else stops.
 */
export function placeBuild(
	staged: string,
	out: string,
	projectDir: string,
): void {
	const target = join(
		realFolderOf(out, projectDir, "the folder "),
		basename(out),
	);
	if (existsSync(target)) {
		if (!existsSync(join(target, BUILD_MARKER)))
			throw new Error(
				`${target} exists and was not built by composition.build`,
			);
		rmSync(target, { recursive: true, force: true });
	}
	try {
		renameSync(staged, target);
	} catch (error) {
		if (!otherVolume(error)) throw error;
		cpSync(staged, target, { recursive: true });
		rmSync(staged, { recursive: true, force: true });
	}
}

/** composition.build: runs the frame's tool (a program that reads a request file and prints a JSON line). */
export const compositionBuildWorkerJob: WorkerJob = {
	type: "composition.build",
	async run(params, ctx) {
		const repo = String(params.repo);
		const tool = join(repo, String(params.tool));
		const out = String(params.out);
		return inWorkDir(ctx, "composition-build-", async (workDir) => {
			const staged = join(workDir, "out", "composition");
			mkdirSync(join(workDir, "out"), { recursive: true });
			const request = join(workDir, "request.json");
			writeFileSync(
				request,
				JSON.stringify({
					repo,
					starter: params.starter,
					project: params.project_dir,
					out: staged,
					work: join(workDir, "work"),
					lines: params.lines,
					title: params.title,
					...truthy({
						narration: params.narration,
						// Optional explicit copy. The tool otherwise checks the HyperFrames install before downloading.
						gsap: process.env.FISHCUT_GSAP_FILE,
					}),
				}),
				{ mode: 0o600 },
			);
			mkdirSync(join(workDir, "work"), { recursive: true });
			ctx.progress(0.05, "building the composition folder");
			const proc = Bun.spawn(["uv", "run", tool, "--request", request], {
				stdout: "pipe",
				stderr: "pipe",
				signal: ctx.signal,
			});
			const [stdout, stderr, code] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			if (code !== 0)
				throw new Error(
					`${basename(tool)} failed (exit ${code}): ${(stderr || stdout).trim().split("\n").slice(-6).join("\n")}`,
				);
			const last = stdout.trim().split("\n").pop() ?? "";
			const built = JSON.parse(last) as { duration: number };
			writeFileSync(
				join(staged, BUILD_MARKER),
				`${JSON.stringify({ frame: params.frame, tool: params.tool })}\n`,
			);
			placeBuild(staged, out, String(params.project_dir));
			ctx.progress(1, "composition folder built");
			return { dir: out, duration: built.duration } as unknown as Json;
		});
	},
};
