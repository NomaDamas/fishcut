// 소리 검색 (glossary): the `audio_search` capability. A provider searches one free online sound source through its
// official API and fetches one picked item into a file with its 출처 기록 (kernel/license.ts SourceRecord). The license
// rule, key handling, media hosts and limits are the same for every source of 소리 검색 and 사진과 영상 검색 and live
// in media-search.ts (MediaSearchProvider); this file adds what is about sound: the kinds (효과음, BGM), 미리듣기 and
// the size limits of a sound file.
import {
	DEFAULT_LICENSE_GROUPS,
	LICENSE_GROUPS,
	type LicenseGroup,
	type LicenseInfo,
	type SourceRecord,
} from "../../kernel/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import {
	checkCommonRequest,
	type MediaSearchItem,
	MediaSearchProvider,
} from "../media-search.ts";
import { ProviderError, type RunContext } from "../provider.ts";

/** What a request looks for: short effects, music, or both. */
export const AUDIO_KINDS = ["sfx", "bgm", "any"] as const;
export type AudioKind = (typeof AUDIO_KINDS)[number];
/** Every family that needs no credit line unless the request turns CC BY on (2026-11-15 decisions, #1222, #1257). */
export const DEFAULT_LICENSES: readonly LicenseGroup[] = DEFAULT_LICENSE_GROUPS;
const PREVIEW_LIMIT = 20 * 1024 * 1024;
const MEDIA_LIMIT = 200 * 1024 * 1024;

export interface AudioSearchRequest {
	readonly query: string;
	readonly kind: AudioKind;
	/** At least one family of LICENSE_GROUPS (`cc0`, `pd`, `by`, `site`). */
	readonly licenses: readonly LicenseGroup[];
	/** 1-based. */
	readonly page: number;
}

/** What a lookup by id asks with: every license family, so the caller (a pinned list, the fetch job) narrows it. */
export const ANY_AUDIO_REQUEST: AudioSearchRequest = {
	query: "-",
	kind: "any",
	licenses: LICENSE_GROUPS,
	page: 1,
};

/** A license a fetched file may carry, as Fishcut names it (one row of ALLOWED_LICENSES). */
export type AudioLicense = LicenseInfo;

export interface AudioSearchItem extends MediaSearchItem {
	readonly duration_ms: number | null;
	readonly kind: "sfx" | "bgm" | null;
	/** File extension the source names (`mp3`, `wav`, ...), when it does. */
	readonly file_type: string | null;
}

export interface AudioSearchPage {
	readonly items: readonly AudioSearchItem[];
	readonly page: number;
	/** Pages the source says it has for this query (it may cap how deep anyone can go). */
	readonly page_count: number | null;
	readonly total: number | null;
	/** Results the source returned that the license rule dropped. */
	readonly dropped: number;
}

export interface AudioFetchResult {
	readonly path: string;
	readonly bytes: number;
	readonly record: SourceRecord;
}

export interface AudioSearch {
	search(
		req: AudioSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<AudioSearchPage>;
	/**
	 * One item by the source's own id, under the same license rule (an allowed license), or undefined when the source has
	 * no such item or its license is not allowed. A pinned list (#1225's first-run CC0 pack) fetches with this.
	 */
	lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<AudioSearchItem | undefined>;
	/** Read a preview file for 미리듣기 (bounded). */
	preview(
		item: AudioSearchItem,
		ctx: { readonly signal?: AbortSignal },
	): Promise<{ readonly bytes: Uint8Array; readonly type: string }>;
	fetch(
		item: AudioSearchItem,
		out: string,
		ctx: RunContext,
	): Promise<AudioFetchResult>;
}

/** Search request check, shared by the daemon route and the providers. */
export function checkSearchRequest(req: AudioSearchRequest): void {
	checkCommonRequest(req);
	if (!AUDIO_KINDS.includes(req.kind))
		throw new ProviderError(
			"bad_request",
			`kind is one of ${AUDIO_KINDS.join(", ")}`,
		);
}

export abstract class AudioSearchProvider
	extends MediaSearchProvider<AudioSearchItem>
	implements AudioSearch
{
	readonly capabilities = [CAPABILITIES.audioSearch];
	protected readonly fileNoun = "오디오 파일";

	abstract search(
		req: AudioSearchRequest,
		ctx: { readonly signal?: AbortSignal },
	): Promise<AudioSearchPage>;

	abstract lookup(
		id: string,
		ctx: { readonly signal?: AbortSignal },
	): Promise<AudioSearchItem | undefined>;

	async preview(
		item: AudioSearchItem,
		ctx: { readonly signal?: AbortSignal },
	): Promise<{ readonly bytes: Uint8Array; readonly type: string }> {
		this.checkItem(item);
		const got = await this.readMedia(
			item.preview_url,
			item,
			PREVIEW_LIMIT,
			ctx.signal,
		);
		return {
			bytes: got.bytes,
			type: got.type.startsWith("audio/") ? got.type : "audio/mpeg",
		};
	}

	async fetch(
		item: AudioSearchItem,
		out: string,
		ctx: RunContext,
	): Promise<AudioFetchResult> {
		return this.fetchTo(item, out, MEDIA_LIMIT, ctx);
	}
}
