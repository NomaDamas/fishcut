// 소리 검색's fetch job: `audio_search.fetch` puts one item of a source into the project as an
// audio asset with its 출처 기록 in `provenance.params` (document/source-record.ts). The file goes through the same
// probe and placement as an import (audio-import.ts); the asset is added by one system history entry, like a generated
// sound, and stays in the media bin when no segment uses it. Placing it on a track is the screen's or the agent's next
// command (`segment.insert` with the asset id).
// The item is a recent search result of this daemon (audio-search.ts) or, for a pinned list such as #1225's first-run
// CC0 pack, looked up by the worker from the source by id under the same license rule; `sha256` then pins the bytes.
import type { Json, SourceRecord } from "@fishcut/core/kernel";
import type { AudioSearchItem } from "@fishcut/core/providers";
import {
	discardGeneratedAudio,
	type GeneratedAudio,
} from "./audio-generation-jobs.ts";
import { type AudioSearchService, publicItem } from "./audio-search.ts";
import { badParams } from "./errors.ts";
import { addFetchedAsset } from "./generated-asset.ts";
import { only } from "./job-params.ts";
import type { JobType } from "./jobs.ts";

/** What the worker answers (audio-search-work.ts), plain data. */
export interface FetchedAudio
	extends Omit<GeneratedAudio, "generation_params"> {
	readonly record: SourceRecord;
	readonly item: AudioSearchItem;
}

const ITEM_ID = /^[\w-]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export function audioSearchJobTypes(service: AudioSearchService): JobType[] {
	return [
		{
			type: "audio_search.fetch",
			description:
				"Fetch one 소리 검색 item into the project as an audio asset with its source, author and license in provenance: a search result's source and id (GET /api/audio-search), or a pinned item by source and id with the sha256 its bytes must have (params: source, id, sha256?)",
			prepare(project, params) {
				only(params, ["source", "id", "sha256"]);
				const source = params.source;
				const id = params.id;
				if (
					typeof source !== "string" ||
					typeof id !== "string" ||
					!ITEM_ID.test(id)
				)
					throw badParams(
						"params.source and params.id are an item's `source` and `id` (a search result, or a pinned list entry)",
					);
				const sha256 = params.sha256;
				if (
					sha256 !== undefined &&
					(typeof sha256 !== "string" || !SHA256.test(sha256))
				)
					throw badParams("params.sha256 is 64 lowercase hex characters");
				service.provider(source);
				return {
					worker: {
						provider: source,
						id,
						// a recent search result goes as found; anything else the worker looks up from the source
						item: (service.item(source, id) ?? null) as unknown as Json,
						sha256: sha256 ?? null,
						project_dir: project.dir,
					},
					discard: discardGeneratedAudio,
					finish(target, raw, job) {
						const got = raw as unknown as FetchedAudio;
						const duration_us = got.metadata.duration_us ?? 0;
						const applied = addFetchedAsset(target, job, {
							kind: "audio",
							label: "받은 소리",
							record: got.record,
							item: got.item,
							file: got,
							props: { duration_us },
						});
						return {
							asset_id: applied.changed_ids[0] ?? null,
							path: got.path,
							bytes: got.bytes,
							duration_us,
							item: publicItem(got.item),
							provenance: got.record as unknown as Json,
							entry: (applied.entry ?? null) as unknown as Json,
						};
					},
				};
			},
		},
	];
}
