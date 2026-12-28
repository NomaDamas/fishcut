// 사진과 영상 검색's fetch job: `visual_search.fetch` puts one item of a source into the project as a picture or video
// asset with its 출처 기록 in `provenance.params` (document/source-record.ts). The file goes through the same probe
// and placement as an upload (visual-import.ts); the asset is added by one system history entry and stays in the
// media bin when no segment uses it. Placing it on a track is the screen's or the agent's next command
// (`segment.insert` with the asset id). The item is a recent search result of this daemon (visual-search.ts) or is
// looked up by the worker from the source by id under the same license rule.
import { STILL_DEFAULT_US } from "@fishcut/core/commands";
import type { Json, SourceRecord } from "@fishcut/core/kernel";
import type { VisualSearchItem } from "@fishcut/core/providers";
import { discardGeneratedAudio } from "./audio-generation-jobs.ts";
import { badParams } from "./errors.ts";
import { addFetchedAsset } from "./generated-asset.ts";
import { only } from "./job-params.ts";
import type { JobType } from "./jobs.ts";
import type { FetchedVisualFile } from "./visual-import.ts";
import { publicVisualItem, type VisualSearchService } from "./visual-search.ts";

/** What the worker answers (visual-search-work.ts), plain data. */
export interface FetchedVisual extends FetchedVisualFile {
	readonly record: SourceRecord;
	readonly item: VisualSearchItem;
}

const ITEM_ID = /^[\w-]{1,64}$/;

export function visualSearchJobTypes(service: VisualSearchService): JobType[] {
	return [
		{
			type: "visual_search.fetch",
			description:
				"Fetch one 사진과 영상 검색 item into the project as a picture or video asset with its source, author and license in provenance: a search result's source and id (GET /api/visual-search) (params: source, id)",
			prepare(project, params) {
				only(params, ["source", "id"]);
				const source = params.source;
				const id = params.id;
				if (
					typeof source !== "string" ||
					typeof id !== "string" ||
					!ITEM_ID.test(id)
				)
					throw badParams(
						"params.source and params.id are a search result's `source` and `id`",
					);
				service.provider(source);
				return {
					worker: {
						provider: source,
						id,
						// a recent search result goes as found; anything else the worker looks up from the source
						item: (service.item(source, id) ?? null) as unknown as Json,
						project_dir: project.dir,
					},
					// the same rule as a fetched sound: only an unreferenced file this job reserved is removed
					discard: discardGeneratedAudio,
					finish(target, raw, job) {
						const got = raw as unknown as FetchedVisual;
						const { record, item, metadata: m } = got;
						const props: { [key: string]: Json } = {
							width: m.width ?? 1,
							height: m.height ?? m.width ?? 1,
							...(got.kind === "video"
								? { duration_us: m.duration_us ?? 0, has_audio: m.has_audio }
								: {}),
							...(m.has_alpha ? { has_alpha: true } : {}),
						};
						const applied = addFetchedAsset(target, job, {
							kind: got.kind,
							label: got.kind === "video" ? "받은 영상" : "받은 사진",
							record,
							item,
							file: got,
							props,
						});
						return {
							asset_id: applied.changed_ids[0] ?? null,
							kind: got.kind,
							path: got.path,
							bytes: got.bytes,
							width: (props.width as number) ?? null,
							height: (props.height as number) ?? null,
							duration_us: got.kind === "video" ? (m.duration_us ?? 0) : null,
							// what segment.insert takes for a still when no length is given
							default_duration_us:
								got.kind === "image"
									? STILL_DEFAULT_US
									: (m.duration_us ?? null),
							item: publicVisualItem(item),
							provenance: record as unknown as Json,
							entry: (applied.entry ?? null) as unknown as Json,
						};
					},
				};
			},
		},
	];
}
