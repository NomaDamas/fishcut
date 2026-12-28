// 출처 기록 (glossary): reading it off an asset. 소리 검색 writes it (apps/server/src/audio-search-jobs.ts); the media bin
// keeps such a file like any imported file (commands/edit.ts `isImportedFile`), and 출처 표기 reads it
// (publishing/document-credits.ts `creditsOf`). The record's shape and the allowed-license table it names are in the kernel
// (kernel/license.ts); this file is the part that reads document types (`Asset`, `Provenance`).
// A file made from a fetched one (거꾸로 재생, 정지 화면, 영상 처리, 자동 배경 제거, ...) is no fetched file, but it still
// shows the author's work, so it carries the original's 출처 기록 under a key of its own (`originParams`, #2734).
import type { Json, SourceRecord } from "../kernel/index.ts";
import type { Asset, Provenance } from "./types.ts";

const TEXT_KEYS = [
	"source",
	"source_id",
	"source_url",
	"title",
	"author",
	"license_id",
	"license_url",
	"attribution_text",
	"fetched_at",
] as const;

/** Is this provenance a 출처 기록 (a fetched file, not a made one)? */
export function isFetchedProvenance(p: Provenance | undefined): boolean {
	return typeof p?.params?.fetched_at === "string";
}

/** The 출처 기록 of an asset, or undefined when it has none or a field is missing. */
export function sourceRecordOf(asset: Asset): SourceRecord | undefined {
	return isFetchedProvenance(asset.provenance)
		? recordIn(asset.provenance?.params)
		: undefined;
}

/** `provenance.params` key of a made file: the 출처 기록 of the fetched file it comes from. */
const ORIGIN = "source_record";

/**
 * `provenance.provider` of the sound 오디오 추출 takes from a video made from a fetched file: params hold only the origin.
 * The media bin keeps it like the sound of any other video (commands/edit.ts `isImportedFile`).
 */
export const EXTRACT_AUDIO_PROVIDER = "fishcut.extract_audio";

/** The 출처 기록 of the fetched file a made file comes from, or undefined when it comes from none. */
export function originRecordOf(asset: Asset): SourceRecord | undefined {
	return recordIn(asset.provenance?.params?.[ORIGIN]);
}

/**
 * What a file made from `asset` adds to its own `provenance.params`, whether `asset` was fetched or made from a fetched
 * file itself. The record is copied, not looked up through the asset's id later: the file between two edits leaves the
 * document, and a person may delete the original from the media bin.
 */
export function originParams(asset: Asset): { readonly [key: string]: Json } {
	const record = sourceRecordOf(asset) ?? originRecordOf(asset);
	return record ? { [ORIGIN]: record as unknown as Json } : {};
}

function recordIn(value: Json | undefined): SourceRecord | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return undefined;
	const params = value as { readonly [key: string]: Json };
	const text = (k: string): string | undefined => {
		const v: Json | undefined = params[k];
		return typeof v === "string" && v !== "" ? v : undefined;
	};
	for (const k of TEXT_KEYS) if (text(k) === undefined) return undefined;
	return {
		source: text("source") as string,
		source_id: text("source_id") as string,
		source_url: text("source_url") as string,
		title: text("title") as string,
		author: text("author") as string,
		author_url: text("author_url") ?? null,
		license_id: text("license_id") as string,
		license_url: text("license_url") as string,
		attribution_text: text("attribution_text") as string,
		fetched_at: text("fetched_at") as string,
		via: text("via") ?? null,
		preview_only: params.preview_only === true,
	};
}
