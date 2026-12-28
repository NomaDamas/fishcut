// 프리비즈 job (daemon side, #1438, #1588): `reference.previz` draws a CozyClay 프리비즈 clip (an opaque 9:16 mp4 that
// moves for the shot's whole length) for each shot of a reference's 분석 기록 that the caller names: every frame of the
// shot in the reference video is read (pose, hands, face, objects) and becomes a scene with a moving person, props and
// camera (packages/core/providers/reference/previz-motion.ts; the CozyClay provider draws it). It does not decide which shots get one (a live-action or AI-video cut is the
// caller's reading, 레퍼런스 리메이크 조립) and changes no document: the result is the report, also written as
// `previz.json` next to the clips in the run folder of the project.
// Params: `reference_id` (a reference with a rea-video 분석 묶음; its video is the reference's file) or `bundle_dir` (an
// absolute rea-video folder, only for a caller on the local socket; its video is `video`, an absolute path, or the
// source the 분석 묶음 names), `shots` (ids like `shot_005`, 1-based indexes like `5`, ranges like `8-10`; required),
// `fps?` (default the source's), `model?` (a `visual_stage3d` model served by cozyclay; default `cozyclay-previz`).
// The worker side is reference-previz-work.ts.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { newId } from "@fishcut/core/document";
import {
	type AnalysisRecord,
	CAPABILITIES,
	type ProviderSet,
	readAnalysisRecord,
	selectPrevizShots,
} from "@fishcut/core/providers";
import { analysisBundle, openBundle } from "./analysis-bundle.ts";
import { apiError, badParams, notFound } from "./errors.ts";
import { only } from "./job-params.ts";
import type { JobType } from "./jobs.ts";
import { referenceFile } from "./reference-jobs.ts";

/** The video a rea-video 분석 묶음 was made from (`breakdown.json` source.path), undefined when it names none. */
function bundleSource(dir: string): string | undefined {
	try {
		const b = JSON.parse(readFileSync(join(dir, "breakdown.json"), "utf8")) as {
			source?: { path?: unknown };
		};
		return typeof b.source?.path === "string" && isAbsolute(b.source.path)
			? b.source.path
			: undefined;
	} catch {
		return undefined;
	}
}

/** Project folder of the runs (next to the 분석 묶음 folders). */
export const PREVIZ_DIR = "analysis/previz";
export const PREVIZ_MODEL = "cozyclay-previz";
/** Limits of `params.shots`: items and characters per item (a range is checked against the record, not expanded here). */
export const MAX_PREVIZ_SHOT_ITEMS = 200;
export const MAX_PREVIZ_SHOT_ITEM_CHARS = 32;

export function referencePrevizJob(providers: ProviderSet): JobType {
	return {
		type: "reference.previz",
		description:
			"프리비즈: draw a moving CozyClay clip (opaque 9:16 mp4, exact frame count) for each named shot of a reference's 분석 기록 from the shot's frames (person, hands, props and camera tracked frame by frame); leaves previz.json and the clips in analysis/previz/<run>/ and changes no document (params: reference_id or bundle_dir + video?, shots, fps?, model?)",
		prepare(project, params, request) {
			only(params, [
				"reference_id",
				"bundle_dir",
				"video",
				"shots",
				"fps",
				"model",
			]);
			const shots = params.shots;
			if (
				!Array.isArray(shots) ||
				shots.length === 0 ||
				shots.length > MAX_PREVIZ_SHOT_ITEMS ||
				shots.some((s) => String(s).length > MAX_PREVIZ_SHOT_ITEM_CHARS) ||
				!shots.every((s) => typeof s === "string" || Number.isInteger(s))
			)
				throw badParams(
					"params.shots is a non-empty list of shot ids (shot_005), indexes (5) or ranges (8-10)",
				);
			const fps = params.fps;
			if (
				fps !== undefined &&
				(typeof fps !== "number" ||
					!Number.isFinite(fps) ||
					fps < 1 ||
					fps > 120)
			)
				throw badParams("params.fps is a number from 1 to 120");
			const modelId = params.model ?? PREVIZ_MODEL;
			const model =
				typeof modelId === "string"
					? providers.catalog.pick(CAPABILITIES.visualStage3d, "ko", modelId)
					: undefined;
			if (model?.served_by !== "cozyclay")
				throw apiError(
					400,
					"unknown_model",
					`params.model must be a ${CAPABILITIES.visualStage3d} model served by cozyclay (${PREVIZ_MODEL})`,
				);
			let dir: string;
			let video: string | undefined;
			let referenceId: string | null = null;
			if (params.bundle_dir !== undefined) {
				if (params.reference_id !== undefined)
					throw badParams("give reference_id or bundle_dir, not both");
				if (!request.local)
					throw apiError(
						403,
						"local_only",
						"params.bundle_dir reads a folder outside the project; only the local socket may name one",
					);
				if (
					typeof params.bundle_dir !== "string" ||
					!isAbsolute(params.bundle_dir)
				)
					throw badParams("params.bundle_dir must be an absolute path");
				dir = openBundle(params.bundle_dir);
				if (params.video !== undefined) {
					if (typeof params.video !== "string" || !isAbsolute(params.video))
						throw badParams("params.video must be an absolute path");
					video = params.video;
				}
			} else {
				if (params.video !== undefined)
					throw badParams(
						"params.video goes with bundle_dir; a reference's video is its own file",
					);
				const ref = referenceFile(project, params.reference_id);
				referenceId = ref.id;
				dir = analysisBundle(project.dir, ref.id);
				video = ref.video;
			}
			if (!existsSync(join(dir, "breakdown.json")))
				throw notFound(
					`no rea-video 분석 묶음 in ${referenceId ? `reference "${referenceId}"` : dir}; run reference.analyze with the rea-video model first`,
				);
			let record: AnalysisRecord | undefined;
			try {
				record = readAnalysisRecord(dir);
				selectPrevizShots(record?.shots ?? [], shots as (string | number)[]);
			} catch (error) {
				throw apiError(422, "bad_shots", (error as Error).message);
			}
			// a bundle names the video it was made from
			video ??= bundleSource(dir);
			if (!video || !existsSync(video))
				throw apiError(
					404,
					"media_unavailable",
					`프리비즈 reads the shots' frames: no video at ${video ?? "(the 분석 묶음 names none)"}; give params.video`,
				);
			const out = `${PREVIZ_DIR}/${referenceId ?? "bundle"}-${newId("run")}`;
			return {
				worker: {
					bundle_dir: dir,
					video,
					project_dir: project.dir,
					out,
					shots: shots as (string | number)[],
					model: model.id,
					...(fps === undefined ? {} : { fps }),
				},
				requiresOpenProject: false,
				finish(_project, raw) {
					return {
						reference_id: referenceId,
						folder: out,
						...(raw as { [key: string]: never }),
					};
				},
			};
		},
	};
}
