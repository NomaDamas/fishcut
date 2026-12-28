// `poster.render`, the worker side of the poster lane (project-posters.ts, #1957): one frame of the document drawn with
// the export's renderer into the JPEG the daemon named in its data folder. The scratch folder is `<data>/tmp/poster-<job
// id>` and is removed at the end, also on a failure or a cancel.
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import type { WorkerJob } from "../worker.ts";

export const posterWorkerJob: WorkerJob = {
	type: "poster.render",
	async run(params, ctx) {
		const work = join(ctx.dataDir, "tmp", `poster-${ctx.jobId}`);
		try {
			const { renderPoster } = await import("./poster.ts");
			ctx.progress(0, "포스터 그리는 중");
			const result = await renderPoster({
				doc: params.doc as unknown as Parameters<typeof renderPoster>[0]["doc"],
				sources: params.sources as unknown as Parameters<
					typeof renderPoster
				>[0]["sources"],
				...(typeof params.project_dir === "string"
					? { projectDir: params.project_dir }
					: {}),
				fontDirs: params.font_dirs as string[],
				frame: params.frame as number,
				out: params.out as string,
				workDir: work,
				derivedDir: join(ctx.dataDir, "cache", "derived"),
				signal: ctx.signal,
			});
			return result as unknown as Json;
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	},
};
