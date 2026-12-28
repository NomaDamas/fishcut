// 원곡 찾기 job (daemon side, #1428). `reference.bgm` finds the original song behind a reference's music, downloads its
// audio and places the reference's sound inside it (glossary 원곡, 원곡 구간). The worker (bgm-work.ts) runs `findBgm`
// (packages/core/providers/reference/bgm.ts) and puts the audio file into `media/imported`; the daemon then sends one
// system history entry that adds the song as an audio asset (the sound asset: title, artist, source, sha256 in
// `provenance.params`) and writes the usage and the evidence to `analysis/references/<id>/bgm/bgm.json`
// (the 원곡 record; `GET /api/projects/<p>/references/<id>/bgm` reads it). The record's song status and its segment status
// are separate answers. Running it again replaces the record and reuses an asset with the same bytes.
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { findAsset, REFERENCE_KIND } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	bgmRecord,
	bgmRecordPath,
	CAPABILITIES,
	type ProviderSet,
	readAnalysisRecord,
	type SongClue,
} from "@fishcut/core/providers";
import { analysisBundle } from "./analysis-bundle.ts";
import {
	discardGeneratedAudio,
	type GeneratedAudio,
} from "./audio-generation-jobs.ts";
import { apiError, badParams, notFound } from "./errors.ts";
import { inside } from "./files.ts";
import { jsonHash } from "./generated-asset.ts";
import { assetFile, only } from "./job-params.ts";
import type { JobType } from "./jobs.ts";
import { atomicWriteFile } from "./storage.ts";

export const BGM_LABEL = "원곡 찾기";

/** What the worker answers (bgm-work.ts), plain data. */
export interface BgmWorkResult {
	readonly found: {
		readonly song: Json;
		readonly align: Json;
		readonly trail: readonly string[];
		readonly audio: Json;
	};
	readonly placed: GeneratedAudio | null;
}

const PARAMS = [
	"reference_id",
	"title",
	"artist",
	"speed_min",
	"speed_max",
	"recognize",
	"audio_file",
	"audio_sha256",
	"audio_source_url",
];

function text(v: Json | undefined, name: string): string | undefined {
	if (v === undefined) return undefined;
	if (typeof v !== "string" || v.trim() === "" || v.length > 300)
		throw badParams(`params.${name} must be a short non-empty string`);
	return v.trim();
}

function num(
	v: Json | undefined,
	name: string,
	lo: number,
	hi: number,
): number | undefined {
	if (v === undefined) return undefined;
	if (typeof v !== "number" || !(v >= lo && v <= hi))
		throw badParams(`params.${name} must be a number from ${lo} to ${hi}`);
	return v;
}

/** The reference's sounds the aligner may compare, best candidate for the song's own mix first. */
function soundsOf(
	projectDir: string,
	rea: string,
	asset: { readonly props: { readonly [k: string]: Json } },
	video: string,
): { label: string; file: string }[] {
	const out: { label: string; file: string }[] = [];
	const stem = (label: string, file: string | undefined) => {
		if (file && existsSync(file)) out.push({ label, file });
	};
	const fromAsset = (key: string) => {
		const p = asset.props[key];
		return typeof p === "string" ? inside(projectDir, p) : undefined;
	};
	stem(
		"music-stem",
		existsSync(join(rea, "stems", "music.wav"))
			? join(rea, "stems", "music.wav")
			: fromAsset("background_path"),
	);
	stem(
		"vocals",
		existsSync(join(rea, "stems", "vocals.wav"))
			? join(rea, "stems", "vocals.wav")
			: fromAsset("vocals_path"),
	);
	stem(
		"mix",
		existsSync(join(rea, "stems", "original.wav"))
			? join(rea, "stems", "original.wav")
			: video,
	);
	return out;
}

export function bgmJob(set: ProviderSet): JobType {
	return {
		type: "reference.bgm",
		description:
			"원곡 찾기: find the original song behind a reference's music (a cover or sped-up version resolves to the original), download its audio into the project as an audio asset, and place the reference's sound inside it with speed, level, fades and ducking; the record is analysis/references/<id>/bgm/bgm.json (params: reference_id, title?, artist?, speed_min?, speed_max?, recognize?, audio_file? + audio_sha256? to use a pinned original instead of a search: an absolute path, verified against the sha256, audio_source_url? for the record); a found original is kept by sha256 in the daemon's data folder and reused",
		prepare(project, params) {
			only(params, PARAMS);
			const id = params.reference_id;
			if (typeof id !== "string" || id === "")
				throw badParams("params.reference_id is required");
			const asset = findAsset(project.doc, id);
			if (!asset) throw notFound(`asset "${id}" does not exist`);
			if (asset.kind !== REFERENCE_KIND)
				throw apiError(
					422,
					"not_a_reference",
					`asset "${id}" is a ${asset.kind}, not a reference`,
				);
			if (asset.props.has_audio === false)
				throw apiError(422, "no_audio", `reference "${id}" has no sound`);
			const { file: video } = assetFile(project, asset, "reference");
			const title = text(params.title, "title");
			const artist = text(params.artist, "artist");
			if (artist && !title) throw badParams("params.artist needs params.title");
			const smin = num(params.speed_min, "speed_min", 0.5, 1);
			const smax = num(params.speed_max, "speed_max", 1, 2);
			if (
				params.recognize !== undefined &&
				typeof params.recognize !== "boolean"
			)
				throw badParams("params.recognize must be true or false");
			const audioFile = text(params.audio_file, "audio_file");
			const audioSha = text(params.audio_sha256, "audio_sha256");
			const audioUrl = text(params.audio_source_url, "audio_source_url");
			if (audioFile && !isAbsolute(audioFile))
				throw badParams("params.audio_file must be an absolute path");
			if (audioFile && !audioSha?.match(/^[0-9a-f]{64}$/))
				throw badParams(
					"params.audio_file needs params.audio_sha256 (64 hex digits)",
				);
			if ((audioSha || audioUrl) && !audioFile)
				throw badParams(
					"params.audio_sha256 and audio_source_url need params.audio_file",
				);
			for (const cap of [
				CAPABILITIES.originalSongResolution,
				CAPABILITIES.originalSongAudio,
				CAPABILITIES.referenceBgmAlignment,
			])
				if (set.registry.forCapability(cap).length === 0)
					throw apiError(
						400,
						"unknown_provider",
						`no provider is registered for ${cap}`,
					);
			const rea = analysisBundle(project.dir, id);
			let record: ReturnType<typeof readAnalysisRecord> | undefined;
			try {
				record = readAnalysisRecord(rea);
			} catch {
				// a damaged 분석 묶음 only means no extra clues
			}
			const sounds = soundsOf(project.dir, rea, asset, video);
			const p = asset.props;
			const str = (k: string) =>
				typeof p[k] === "string" ? (p[k] as string) : undefined;
			const tag: SongClue | undefined = str("music_track")
				? {
						title: str("music_track") as string,
						...(str("music_artist")
							? { artist: str("music_artist") as string }
							: {}),
					}
				: undefined;
			const music = record?.music;
			const range =
				music && music.segments.length > 0
					? [
							music.segments[0]?.start_us ?? 0,
							music.segments[music.segments.length - 1]?.end_us ?? 0,
						]
					: null;
			const model = set.catalog.pick(CAPABILITIES.musicRecognition, "ko");
			return {
				worker: {
					project_dir: project.dir,
					reference_id: id,
					video,
					duration_us: typeof p.duration_us === "number" ? p.duration_us : 0,
					sounds: sounds as unknown as Json,
					platform_tag: (tag ?? null) as unknown as Json,
					heard: (music?.recognition?.matches ?? null) as unknown as Json,
					hint_text: str("title") ?? "",
					given: (title
						? { title, ...(artist ? { artist } : {}) }
						: null) as unknown as Json,
					speech: (record?.speech ?? []).map((l) => [
						l.start_us,
						l.end_us,
					]) as unknown as Json,
					range_us: (range &&
					range[1] !== undefined &&
					range[1] > (range[0] ?? 0)
						? range
						: null) as unknown as Json,
					...(audioFile
						? {
								audio_file: audioFile,
								audio_sha256: audioSha as string,
								...(audioUrl ? { audio_source_url: audioUrl } : {}),
							}
						: {}),
					speed_min: smin ?? null,
					speed_max: smax ?? null,
					recognition:
						params.recognize === false || !model
							? null
							: { provider: model.served_by, model: model.id },
				},
				discard(target, raw) {
					const got = raw as unknown as BgmWorkResult;
					if (got.placed)
						discardGeneratedAudio(target, got.placed as unknown as Json);
				},
				finish(target, raw, job) {
					const got = raw as unknown as BgmWorkResult;
					const now = findAsset(target.doc, id);
					if (now?.kind !== REFERENCE_KIND)
						throw new Error(
							`stale: reference ${id} is gone; run reference bgm again`,
						);
					let assetId: string | null = null;
					let entry: Json = null;
					const placed = got.placed;
					const song = got.found.song as unknown as {
						title?: string;
						artist?: string;
						status?: string;
						musicbrainz_id?: string;
					} | null;
					const audio = got.found.audio as unknown as {
						source_url: string;
						source_title: string;
						downloaded_with?: string;
						tool?: { name: string; version: string };
					} | null;
					if (placed && audio) {
						const same = target.doc.assets.find(
							(a) => a.kind === "audio" && a.source?.sha256 === placed.sha256,
						);
						if (same) assetId = same.id;
						else {
							const applied = target.apply({
								commands: [
									{
										type: "asset.add",
										params: {
											kind: "audio",
											name: `${song?.artist ? `${song.artist} - ` : ""}${song?.title ?? placed.name}`.slice(
												0,
												200,
											),
											source: {
												root: "project",
												path: placed.path,
												sha256: placed.sha256,
												bytes: placed.bytes,
											},
											provenance: {
												provider: "yt-dlp-song",
												recipe_hash: jsonHash({
													title: song?.title ?? "",
													artist: song?.artist ?? "",
													source_url: audio.source_url,
												}),
												params: {
													role: "original-song",
													title: song?.title ?? "",
													artist: song?.artist ?? "",
													identification: song?.status ?? "unidentified",
													...(song?.musicbrainz_id
														? { musicbrainz_id: song.musicbrainz_id }
														: {}),
													source_url: audio.source_url,
													source_title: audio.source_title,
													downloaded_with: audio.tool
														? `${audio.tool.name} ${audio.tool.version}`
														: "",
													reference_id: id,
												},
												job_id: job.id,
											},
											props: { duration_us: placed.metadata.duration_us ?? 0 },
										},
									},
								],
								actor: "system",
								label: BGM_LABEL,
							});
							if (!applied.ok)
								throw new Error(
									`song rejected: ${applied.errors.map((e) => `${e.path} ${e.code}`).join(", ")}`,
								);
							assetId = applied.changed_ids[0] ?? null;
							entry = (applied.entry ?? null) as unknown as Json;
						}
					}
					const record = bgmRecord(
						{
							song: got.found.song as never,
							audio:
								audio && placed
									? ({ ...(audio as object), tool: audio.tool } as never)
									: null,
							align: got.found.align as never,
							trail: got.found.trail,
						},
						{
							reference_id: id,
							asset_id: assetId,
							path: placed?.path ?? null,
							sha256: placed?.sha256 ?? null,
							bytes: placed?.bytes ?? null,
							duration_us: placed?.metadata.duration_us ?? 0,
						},
					);
					const file = join(target.dir, bgmRecordPath(id));
					atomicWriteFile(file, `${JSON.stringify(record, null, 1)}\n`);
					return {
						reference_id: id,
						asset_id: assetId,
						record: record as unknown as Json,
						path: bgmRecordPath(id),
						entry,
					};
				},
			};
		},
	};
}

export function bgmJobTypes(set: ProviderSet): JobType[] {
	return [bgmJob(set)];
}
