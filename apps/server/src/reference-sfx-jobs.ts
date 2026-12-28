// 효과음 맞춤 job (daemon side, #1429): `reference.sfx` finds the most similar sound for every 효과음 event of a reference's
// 분석 기록 (packages/core/providers/reference/sfx-match.ts) in the decided source order. It changes no document: the
// result is the report, also written as `sfx-match.json` with the snippets and the whole files of what was fetched or
// generated in the run folder. Kit and CapCut sounds are referenced by path and resource id, never copied.
// Params: `reference_id` (a reference whose rea-video 분석 묶음 has a separated effects stem) or `bundle_dir` (an absolute
// rea-video folder, only for a caller on the local socket), `sources` (a subset of the source order; default all four).
// The worker side is reference-sfx-work.ts.
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { newId } from "@fishcut/core/document";
import {
	readAnalysisRecord,
	SFX_SOURCE_ORDER,
	safeName,
} from "@fishcut/core/providers";
import { analysisBundle, openBundle } from "./analysis-bundle.ts";
import { apiError, badParams, notFound } from "./errors.ts";
import { only } from "./job-params.ts";
import type { JobType } from "./jobs.ts";
import { referenceFile } from "./reference-jobs.ts";

/** Project folder of the runs (next to the 분석 묶음 folders). */
export const SFX_MATCH_DIR = "analysis/sfx-match";

export function referenceSfxJob(): JobType {
	return {
		type: "reference.sfx",
		description:
			"효과음 맞춤: for every 효과음 event of a reference's rea-video 분석 기록 find the most similar sound (CLAP) in the order local kit, CapCut cache, Freesound/Openverse, local AI generation; leaves sfx-match.json in analysis/sfx-match/<run>/ and changes no document (params: reference_id or bundle_dir, sources?, embedding_model?; 소리 묘사 answers are cached under <data dir>/cache/sfx-embedding)",
		prepare(project, params, request) {
			only(params, [
				"reference_id",
				"bundle_dir",
				"sources",
				"embedding_model",
			]);
			const sources = params.sources;
			if (
				sources !== undefined &&
				!(
					Array.isArray(sources) &&
					sources.length > 0 &&
					sources.every(
						(s) =>
							typeof s === "string" && SFX_SOURCE_ORDER.includes(s as never),
					)
				)
			)
				throw badParams(
					`params.sources is a list of ${SFX_SOURCE_ORDER.join(", ")}`,
				);
			const embeddingModel = params.embedding_model;
			if (
				embeddingModel !== undefined &&
				!(
					typeof embeddingModel === "string" &&
					/^[A-Za-z0-9._-]{1,64}$/.test(embeddingModel)
				)
			)
				throw badParams(
					"params.embedding_model is a model id of the audio_embedding capability",
				);
			let dir: string;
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
			} else {
				const ref = referenceFile(project, params.reference_id);
				referenceId = ref.id;
				dir = analysisBundle(project.dir, ref.id);
			}
			if (!existsSync(join(dir, "breakdown.json")))
				throw notFound(
					`no rea-video 분석 묶음 in ${referenceId ? `reference "${referenceId}"` : dir}; run reference.analyze with the rea-video model first`,
				);
			const stem = join(dir, "stems", "effects.wav");
			if (!existsSync(stem))
				throw apiError(
					422,
					"no_effects_stem",
					"the 분석 묶음 has no stems/effects.wav (rea-video separates it when the video has sound)",
				);
			let events: number;
			try {
				events = readAnalysisRecord(dir)?.sfx.length ?? 0;
			} catch (error) {
				throw apiError(
					422,
					"bad_analysis_bundle",
					`the 분석 묶음 cannot be read: ${(error as Error).message}`,
				);
			}
			if (events === 0)
				throw apiError(
					422,
					"no_sfx",
					"the 분석 기록 has no 효과음 event to match",
				);
			const out = `${SFX_MATCH_DIR}/${safeName(referenceId ?? "bundle")}-${newId("run")}`;
			return {
				worker: {
					bundle_dir: dir,
					stem,
					project_dir: project.dir,
					out,
					sources: (sources as string[] | undefined) ?? [...SFX_SOURCE_ORDER],
					...(embeddingModel !== undefined
						? { embedding_model: embeddingModel }
						: {}),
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
