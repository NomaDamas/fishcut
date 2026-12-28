// Manim diagram worker job (worker process side of manim-jobs.ts). A Manim folder and a clock in, one clip and plain
// JSON out; the worker never sees the document. Providers are built the same way the daemon built them. The provider
// draws into this job's private work folder; placeClip (composition-work.ts) then moves the clip into the project
// once the destination folder's real path is checked to be inside the real project folder.
import { basename, join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	CAPABILITIES,
	type ManimClip,
	type ManimClock,
	type VisualManim,
} from "@fishcut/core/providers";
import { placeClip } from "./composition-work.ts";
import {
	inProviderWorkDir,
	providerRun,
	workerProvider,
} from "./provider-work.ts";
import type { WorkerJob } from "./worker.ts";

export const manimWorkerJob: WorkerJob = {
	type: "manim.render",
	async run(params, ctx) {
		const { provider, model } = workerProvider<VisualManim>(
			params,
			CAPABILITIES.visualManim,
		);
		const out = String(params.out);
		return inProviderWorkDir(ctx, "manim-", async (workDir) => {
			const staged = join(workDir, "out", basename(out));
			const clip = await provider.renderManim(
				{
					model,
					dir: String(params.dir),
					clock: params.clock as unknown as ManimClock,
					w: Number(params.w),
					h: Number(params.h),
					out: staged,
				},
				providerRun(ctx, workDir),
			);
			placeClip(staged, out, String(params.project_dir));
			return { ...clip, file: out } satisfies ManimClip as unknown as Json;
		});
	},
};
