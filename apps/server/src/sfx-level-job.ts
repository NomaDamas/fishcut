// `audio.sfx_level`: 효과음 음량 정하기 (#2362), the daemon side (the request checked against the open document, the
// files the sounds read named, the batch written) and the worker side (decoding and measuring in the job's worker
// process). The measuring and the two rules are `sfxLevels` (packages/core/planner/sfx-level.ts); the two numbers are
// the profile's (`sfxLevelRule`, packages/core/templates/audio-mix.ts).
//
// Two modes. Without `apply` it is a report: it reads the document and writes nothing (no revision, no history, no
// file), so it runs at any stage, before the draft is approved as well. With `apply: true` it ends in ONE `apply` batch
// of `segment.set_audio` commands, so the change is one history entry and one undo. The batch is written only when the
// document is still the one that was measured (`base_revision`, from the report or from the start of the job): an edit
// made while the worker measured ends the job with 409 `revision_changed` and writes nothing. The export never does
// this by itself: a project exported again keeps the volumes it has (.agents/skills/fishcut/references/audio-mix.md).

import type { VideoDocument } from "@fishcut/core/document";
import { findSegment, hashDocument } from "@fishcut/core/document";
import { decodeAudioSources } from "@fishcut/core/ffmpeg/audio";
import type { Json } from "@fishcut/core/kernel";
import { VOLUME_MAX } from "@fishcut/core/kinds";
import { type SfxLevel, sfxLevels, sounds } from "@fishcut/core/planner";
import {
	sfxLevelRule,
	sfxLevelTargets,
} from "@fishcut/core/templates/audio-mix";
import { apiError, badParams, notFound } from "./errors.ts";
import { projectFile, refusingSources } from "./export/sources.ts";
import { only } from "./job-params.ts";
import type { JobType, PreparedJob } from "./jobs.ts";
import type { WorkerJob } from "./worker.ts";

/** The history label of the written batch. */
export const SFX_LEVEL_LABEL = "효과음 음량 정하기";

/** A change under this (dB) is rounding, not a volume to write. */
const CHANGE_EPSILON_DB = 0.005;

export const sfxLevelJob: JobType = {
	type: "audio.sfx_level",
	description:
		"효과음 음량 정하기: measure each sound effect (the loudest K-weighted 400 ms of it as it plays at volume 1, and its sample peak) and put its volume so that loudest window lands `sfx_below_voice_db` under the voice (the narration's loudness target, else its measured loudness), cut so the sample peak stays under `sfx_peak_ceiling_dbfs` (both in the audio mix profile). Without apply it only reports (no edit, no stage gate); with apply it writes the volumes with segment.set_audio in one apply batch, one history entry, only if the document is still at base_revision (params: apply?, segment_ids?, base_revision?)",
	prepare(project, params, request): PreparedJob {
		only(params, ["apply", "segment_ids", "base_revision"]);
		const apply = params.apply ?? false;
		if (typeof apply !== "boolean")
			throw badParams("params.apply must be true or false");
		const baseParam = params.base_revision;
		if (baseParam !== undefined && typeof baseParam !== "string")
			throw badParams("params.base_revision must be a base revision string");
		const ids = params.segment_ids;
		if (
			ids !== undefined &&
			(!Array.isArray(ids) ||
				ids.length === 0 ||
				ids.some((id) => typeof id !== "string" || id === ""))
		)
			throw badParams("params.segment_ids must be a list of segment ids");
		// a draft's CapCut file takes no new edit through a job until Proof AC-5 judges the in-place write (AGENTS.md)
		if (apply && project.isDraft)
			throw apiError(
				409,
				"draft_unsupported",
				"효과음 음량 정하기 does not write into a CapCut draft project yet; run it without apply to read the levels",
			);
		// the document the job reads is the one at this base: a base the caller passed must still be the project's
		const base = project.baseRevision;
		if (baseParam !== undefined && baseParam !== base)
			throw apiError(
				409,
				"revision_changed",
				`the project is not at base ${baseParam} any more (it is at ${base}); read the levels again`,
				{ retryable: true },
			);
		const doc = project.doc;
		const targets = sfxLevelTargets(doc);
		if (targets.narration_segment_ids.length === 0)
			throw apiError(
				422,
				"no_narration",
				"the document has no narration segment to take the voice level from",
			);
		let sfx = targets.sfx_segment_ids;
		if (sfx.length === 0)
			throw apiError(
				422,
				"no_sfx",
				"the document has no sound effect segment on the effects track",
			);
		if (ids !== undefined) {
			const wanted = ids as string[];
			for (const id of wanted) {
				if (!findSegment(doc, id))
					throw notFound(`segment "${id}" does not exist`);
				if (!sfx.includes(id))
					throw apiError(
						422,
						"not_sfx",
						`segment "${id}" is not a sound effect on the effects track`,
					);
			}
			sfx = sfx.filter((id) => wanted.includes(id));
		}
		const sources = soundFiles(project.dir, doc, [
			...targets.narration_segment_ids,
			...sfx,
		]);
		const rule = sfxLevelRule(doc);
		const worker = {
			doc: doc as unknown as Json,
			sources,
			sfx_segment_ids: sfx,
			narration_segment_ids: targets.narration_segment_ids as string[],
			below_voice_db: rule.below_voice_db,
			peak_ceiling_dbfs: rule.peak_ceiling_dbfs,
			revision: project.revision,
			base_revision: base,
			document_hash: hashDocument(doc),
		};
		if (!apply)
			return {
				worker,
				requiresOpenProject: false,
				finish: (_target, result) => result,
			};
		return {
			worker,
			endsByApply: true,
			finish(target, raw, job) {
				const result = raw as unknown as SfxLevelResult;
				const levels = result.levels.filter(
					(l) =>
						l.change_db === null || Math.abs(l.change_db) > CHANGE_EPSILON_DB,
				);
				// nothing to write: no empty batch, no history entry
				if (levels.length === 0)
					return {
						...result,
						applied: { changed: 0, entry: null },
					} as unknown as Json;
				const written = target.apply({
					commands: levels.map((l) => ({
						type: "segment.set_audio",
						params: { segment_id: l.segment_id, props: { volume: l.volume } },
					})),
					actor: request.local ? "ai" : "human",
					label: SFX_LEVEL_LABEL,
					// the document the worker measured: an edit made since ends the job and writes nothing
					baseRevision: base,
				});
				if (!written.ok)
					throw new Error(
						`${SFX_LEVEL_LABEL} was refused: ${written.errors[0]?.message ?? "batch rejected"}`,
					);
				return {
					...result,
					applied: {
						changed: levels.length,
						entry: written.entry?.id ?? null,
						base_revision: target.baseRevision,
						job_id: job.id,
					},
				} as unknown as Json;
			},
		};
	},
};

/** What the worker answers: `sfxLevels` and the document it read. */
interface SfxLevelResult {
	readonly voice_reference_lufs: number;
	readonly below_voice_db: number;
	readonly peak_ceiling_dbfs: number;
	readonly levels: readonly SfxLevel[];
	readonly skipped: readonly { segment_id: string; reason: string }[];
	readonly revision: number;
	readonly base_revision: string;
	readonly document_hash: string;
}

/** The asset files the named segments play, by asset id: the project's own, as the export reads them. */
function soundFiles(
	dir: string,
	doc: VideoDocument,
	segmentIds: readonly string[],
): Record<string, string> {
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	const out: Record<string, string> = {};
	for (const id of segmentIds) {
		const segment = findSegment(doc, id)?.segment;
		const asset = segment && assets.get(segment.asset_id);
		if (!asset || !sounds(asset) || !asset.source) continue;
		out[asset.id] = refusingSources(() => projectFile(dir, asset));
	}
	return out;
}

export const sfxLevelWorkerJob: WorkerJob = {
	type: "audio.sfx_level",
	async run(params, ctx) {
		const doc = params.doc as unknown as VideoDocument;
		ctx.progress(0.05, "decoding");
		const pcm = await decodeAudioSources(
			params.sources as unknown as Record<string, string>,
		);
		ctx.signal.throwIfAborted();
		ctx.progress(0.6, "measuring");
		const report = sfxLevels(doc, (id) => pcm.get(id), {
			below_voice_db: params.below_voice_db as number,
			peak_ceiling_dbfs: params.peak_ceiling_dbfs as number,
			sfx_segment_ids: params.sfx_segment_ids as unknown as string[],
			narration_segment_ids:
				params.narration_segment_ids as unknown as string[],
			max_volume: VOLUME_MAX,
		});
		if (report.voice_reference_lufs === undefined)
			throw new Error(
				"no voice level: none of the narration segments can be measured (its sound is silent or shorter than 0.4 s) and none has a loudness target",
			);
		return {
			voice_reference_lufs: report.voice_reference_lufs,
			below_voice_db: params.below_voice_db,
			peak_ceiling_dbfs: params.peak_ceiling_dbfs,
			levels: report.levels.map((l) => {
				const segment = findSegment(doc, l.segment_id)?.segment;
				const asset = doc.assets.find((a) => a.id === segment?.asset_id);
				return {
					...l,
					...(asset?.name ? { name: asset.name } : {}),
					...(segment ? { at_us: segment.at_us } : {}),
				};
			}),
			skipped: report.skipped,
			revision: params.revision,
			base_revision: params.base_revision,
			document_hash: params.document_hash,
		} as unknown as Json;
	},
};
