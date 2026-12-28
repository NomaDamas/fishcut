import { createHash } from "node:crypto";
import type { Props } from "@fishcut/core/document";
import {
	canonicalJson,
	type Json,
	type SourceRecord,
} from "@fishcut/core/kernel";
import type { JobCost, ModelEntry } from "@fishcut/core/providers";
import type { ImportedMedia } from "./import-file.ts";
import type { Job, PreparedJob } from "./jobs.ts";
import type { Project } from "./project.ts";
import { userLibraryRecord } from "./user-library.ts";

/** Add one asset by a single system history entry; a refusal is the job's failure. */
function addAsset(
	target: Project,
	kind: string,
	label: string,
	asset: { [key: string]: Json },
) {
	const applied = target.apply({
		commands: [{ type: "asset.add", params: asset }],
		actor: "system",
		label,
	});
	if (!applied.ok)
		throw new Error(
			`${kind} rejected: ${applied.errors.map((e) => `${e.path} ${e.code}`).join(", ")}`,
		);
	return applied;
}

/** A fetched 소리 검색 or 사진과 영상 검색 item as a project asset with its 출처 기록 in the provenance. */
export function addFetchedAsset(
	target: Project,
	job: Job,
	fetched: {
		readonly kind: "audio" | "image" | "video";
		readonly label: string;
		readonly record: SourceRecord;
		readonly item: { readonly title: string; readonly media_url: string };
		readonly file: { path: string; sha256: string; bytes: number };
		readonly props: { [key: string]: Json };
	},
) {
	const { kind, label, record, item, file, props } = fetched;
	return addAsset(target, kind, label, {
		kind,
		name: item.title,
		source: {
			root: "project",
			path: file.path,
			sha256: file.sha256,
			bytes: file.bytes,
		},
		provenance: {
			provider: record.source,
			recipe_hash: jsonHash({
				source: record.source,
				source_id: record.source_id,
				media_url: item.media_url,
			}),
			params: record as unknown as { [key: string]: Json },
			job_id: job.id,
		},
		props,
	});
}

/**
 * A sound whose bytes are a 내 라이브러리 sound with a 출처 기록 (user-library.ts) keeps that record, so placing a
 * 기본 소리 묶음 sound from the library still credits it the way a 소리 검색 fetch does.
 */
export function libraryProvenance(
	dataDir: string,
	sha256: string,
): { provenance?: { [key: string]: Json } } {
	const record = userLibraryRecord(dataDir, sha256);
	if (!record) return {};
	return {
		provenance: {
			provider: record.source,
			recipe_hash: jsonHash({
				source: record.source,
				source_id: record.source_id,
			}),
			params: record as unknown as { [key: string]: Json },
		},
	};
}

/** The sha256 of a value's canonical JSON: what a provenance's `recipe_hash` is. */
export function jsonHash(value: unknown): string {
	return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function generationRecipeHash(
	model: ModelEntry,
	prompt: string,
	settings: { options: Json } | { params: Json },
) {
	return jsonHash({
		provider: model.served_by,
		model: model.id,
		prompt,
		...settings,
	});
}

/** Register one worker output in the library with a single undoable system edit. */
export function generatedAssetJob<T extends ImportedMedia>(
	projectDir: string,
	generation: {
		kind: "image" | "video" | "audio";
		label: string;
		name: string;
		prompt: string;
		model: ModelEntry;
		api: boolean;
		cost: JobCost | undefined;
	},
	describe: (file: T) => { recipeHash: string; params: Props; props: Props },
) {
	const { kind, label, name, prompt, model, api, cost } = generation;
	const apiModel = model.params.api_model;
	return {
		worker: {
			provider: model.served_by,
			model: model.id,
			prompt,
			name,
			allow_paid: api,
			project_dir: projectDir,
		},
		finish(target, raw, job) {
			const file = raw as unknown as T;
			const { recipeHash, params, props } = describe(file);
			const asset = {
				kind,
				name,
				source: {
					root: "project",
					path: file.path,
					sha256: file.sha256,
					bytes: file.bytes,
				},
				provenance: {
					provider: model.served_by,
					recipe_hash: recipeHash,
					params: {
						model: model.id,
						...(api ? { runs: "api" } : {}),
						...(typeof apiModel === "string" && apiModel
							? { api_model: apiModel }
							: {}),
						...(model.params.discovery_options
							? { options: model.params.discovery_options }
							: {}),
						...params,
					},
					job_id: job.id,
				},
				props,
			};
			const applied = addAsset(target, kind, label, asset);
			return {
				asset_id: applied.changed_ids[0] ?? null,
				path: file.path,
				model: model.id,
				provider: model.served_by,
				bytes: file.bytes,
				...(kind === "audio"
					? { duration_us: file.metadata.duration_us ?? 0 }
					: {}),
				...(cost ? { estimate: cost as unknown as Json } : {}),
				entry: (applied.entry ?? null) as unknown as Json,
			};
		},
	} satisfies PreparedJob;
}
