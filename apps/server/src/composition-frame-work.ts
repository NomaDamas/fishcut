// Worker side of composition-frame-jobs.ts. `composition.start` copies the starter into a temporary folder next to the
// destination inside the project, then renames it into place once the destination's real parent is checked to be
// inside the real project folder (a link swapped in meanwhile must not send the files elsewhere).
// `composition.rerender` is the same render as `composition.render` (composition-work.ts).
import { renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import { GSAP_PIN, gsapFileSha256 } from "@fishcut/core/providers";
import { findFrame } from "@fishcut/core/templates";
import { startComposition } from "@fishcut/core/templates/composition-start";
import { compositionWorkerJob, realFolderOf } from "./composition-work.ts";
import type { WorkerJob } from "./worker.ts";

export const compositionStartWorkerJob: WorkerJob = {
	type: "composition.start",
	async run(params, ctx) {
		const frame = findFrame(String(params.frame));
		if (!frame) throw new Error(`frame "${String(params.frame)}" is unknown`);
		const dest = String(params.dest);
		const real = realFolderOf(dest, String(params.project_dir));
		const staging = join(real, `.${basename(dest)}.start-${ctx.jobId}`);
		try {
			ctx.progress(0.1, "copy starter");
			const gsapFile = String(params.gsap);
			const started = startComposition({
				frame,
				dest: staging,
				title: String(params.title),
				id: String(params.id),
				fontsDir: String(params.fonts_dir),
				gsapFile,
			});
			const stagedGsap = join(staging, "assets/vendor/gsap.min.js");
			const stagedDigest = gsapFileSha256(stagedGsap);
			if (stagedDigest !== GSAP_PIN.sha256)
				throw new Error(
					`staged GSAP file sha256 is ${stagedDigest}; expected GSAP ${GSAP_PIN.version} ${GSAP_PIN.sha256}`,
				);
			renameSync(staging, join(real, basename(dest)));
			return { files: [...started.files] } as unknown as Json;
		} finally {
			rmSync(staging, { recursive: true, force: true });
		}
	},
};

export const compositionRerenderWorkerJob: WorkerJob = {
	...compositionWorkerJob,
	type: "composition.rerender",
};

export const COMPOSITION_FRAME_WORKER_JOBS: readonly WorkerJob[] = [
	compositionStartWorkerJob,
	compositionRerenderWorkerJob,
];
