// `audio.forecast`: the daemon side (the request checked against the open document, the files the sound reads named) and
// the worker side (audio-forecast.ts in the job's worker process). The job tells what the export's sound would read
// without making an export: it is not an edit and not an export, so the document, its revision and its history stay
// as they are, no line goes to `exports.jsonl` and no file lands in the result folder, and the stage gates do not name it
// (stage-rules.json), so it works at any stage, before the draft is approved as well. The only files it writes are in
// `<data>/tmp/audio-forecast-<job id>/`, removed when it ends or is cancelled.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { hashDocument, type VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { loudnessTarget } from "@fishcut/core/templates/audio-mix";
import { apiError } from "../errors.ts";
import { only } from "../job-params.ts";
import type { JobType } from "../jobs.ts";
import type { WorkerJob } from "../worker.ts";
import { renderFrameCount } from "./export-job.ts";
import { exportSources, projectFile, refusingSources } from "./sources.ts";

export const audioForecastJob: JobType = {
	type: "audio.forecast",
	description:
		"Tell what the export's sound would read (소리 예측, no params): the export's own audio stage (mix, limiter, AAC encode, the correction that turns the whole file down when the encode reads above the ceiling) run without the picture, and the integrated loudness it would end at against the style's target, with the moment the encode overshot and the sounds playing there. Not an edit and not an export: the document, its history and exports.jsonl stay as they are, nothing is written into the project, and no stage gate names it. A few seconds for a minute of sound",
	prepare(project, params) {
		only(params, []);
		const doc = project.doc;
		// the export's own checks that decide whether it has a sound to make
		if (renderFrameCount(doc, doc.canvas.fps, "export") === 0)
			throw apiError(
				422,
				"empty_document",
				"the document has no segments to forecast",
				{ next: ["commands"] },
			);
		// sounds only: a missing picture file does not stop the forecast of the sound
		const { audio } = refusingSources(() =>
			exportSources(doc, (m) => projectFile(project.dir, m), { video: false }),
		);
		return {
			worker: {
				doc: doc as unknown as Json,
				sources: audio,
				target_lufs: loudnessTarget(doc) ?? null,
				revision: project.revision,
				document_hash: hashDocument(doc),
			},
			requiresOpenProject: false,
			finish: (_target, result) => result,
		};
	},
};

export const audioForecastWorkerJob: WorkerJob = {
	type: "audio.forecast",
	async run(params, ctx) {
		const work = join(ctx.dataDir, "tmp", `audio-forecast-${ctx.jobId}`);
		try {
			mkdirSync(work, { recursive: true });
			const { forecastExportAudio } = await import("./audio-forecast.ts");
			const forecast = await forecastExportAudio({
				doc: params.doc as unknown as VideoDocument,
				sources: params.sources as unknown as Record<string, string>,
				target_lufs:
					typeof params.target_lufs === "number" ? params.target_lufs : null,
				workDir: work,
				onProgress: (f, m) => ctx.progress(f, m),
				check: () => ctx.signal.throwIfAborted(),
			});
			return {
				...forecast,
				revision: params.revision,
				document_hash: params.document_hash,
			} as unknown as Json;
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	},
};
