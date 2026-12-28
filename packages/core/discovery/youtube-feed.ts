// A YouTube channel's public Atom feed (https://www.youtube.com/feeds/videos.xml?channel_id=UC...): the 15 newest uploads
// of one channel, no key. The feed is not YouTube API Services, so it is not "API data" with the 30-day rule
// (`api_data`); its candidates carry their source and what the feed cannot tell (docs/decisions.md 2026-11-24). The
// reader sends nothing about the person, follows no redirect and reads at most 2 MiB. The XML is read by a small
// parser for this one fixed shape (no dependency): it rejects a document type declaration and decodes the five
// predefined entities and numeric references only.

import { withCause } from "../protocol/failure.ts";
import { apiBaseEnv, FAKE_ONLY_ENV, isLocalAddress } from "../providers/api.ts";
import { cleanText } from "../providers/reference/download.ts";
import {
	FollowError,
	type FollowRead,
	YOUTUBE_CHANNEL_ID,
	YOUTUBE_FEED_PROVIDER,
} from "./follow.ts";
import {
	candidateMetrics,
	type DiscoveryCandidate,
	importedCandidate,
	normalizeDiscoveryUrl,
} from "./index.ts";
import { iso, readBody } from "./wire.ts";

const DEFAULT_BASE = "https://www.youtube.com";
const RESPONSE_LIMIT = 2 * 1024 * 1024;
const CALL_MS = 12_000;
const VIDEO_ID = /^[\w-]{11}$/;

export const YOUTUBE_FEED_LIMITATION =
	"YouTube 채널 피드(Atom)가 준 최근 15편 가운데 하나입니다. 피드에는 조회수만 있고 좋아요, 댓글, 길이는 없습니다. 조회수는 피드를 읽은 시각의 값이고, 숏폼 여부는 링크 형태(/shorts/)로만 압니다.";

const ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
};
/** Text content of an element body: a CDATA section as it is, otherwise the entities decoded in one pass. */
function decode(raw: string): string {
	const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
	if (cdata) return cdata[1] ?? "";
	return raw.replace(
		/&(?:#(\d{1,7})|#x([\da-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g,
		(whole, dec?: string, hex?: string, name?: string) => {
			if (name) return ENTITIES[name] ?? whole;
			const code = dec ? Number(dec) : Number.parseInt(hex ?? "", 16);
			return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
		},
	);
}
/** The body of the first `<name ...>...</name>` in `xml` (decoded), or undefined. */
function element(xml: string, name: string): string | undefined {
	const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(
		xml,
	);
	return m?.[1] === undefined ? undefined : decode(m[1]);
}
/** The attributes of every `<name .../>` or `<name ...>` start tag in `xml`. */
function tags(xml: string, name: string): Record<string, string>[] {
	const out: Record<string, string>[] = [];
	for (const m of xml.matchAll(new RegExp(`<${name}(\\s[^>]*?)?/?>`, "g"))) {
		const attrs: Record<string, string> = {};
		for (const a of (m[1] ?? "").matchAll(
			/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
		))
			attrs[a[1] as string] = decode(a[2] ?? a[3] ?? "");
		out.push(attrs);
	}
	return out;
}
const count = (v: string | undefined): number | null =>
	v !== undefined && /^\d{1,15}$/.test(v) ? Number(v) : null;

export interface ParsedFeed extends FollowRead {
	/** The channel id the feed says it is for, as the feed writes it (real feeds drop the "UC" prefix). */
	channel_id: string | null;
	/** Entries that could not be turned into a candidate. */
	skipped: number;
}

/**
 * Candidates of a channel feed. `account` is the followed account's id, `observed` the time the feed was read (views
 * are the values at that time). An entry without a valid video id or link is skipped, not guessed.
 */
export function parseYoutubeFeed(
	xml: string,
	account: string,
	observed: string,
): ParsedFeed {
	if (/<!DOCTYPE|<!ENTITY/i.test(xml))
		throw new FollowError(
			"bad_response",
			"YouTube 피드가 문서 형식 선언을 담고 있어 읽지 않았습니다",
		);
	const start = xml.search(/<feed[\s>]/);
	if (start < 0)
		throw new FollowError(
			"bad_response",
			"YouTube가 피드가 아닌 응답을 돌려줬습니다",
		);
	const firstEntry = xml.indexOf("<entry>");
	const head = xml.slice(start, firstEntry < 0 ? undefined : firstEntry);
	const channelId = element(head, "yt:channelId") ?? null;
	const name =
		cleanText(element(element(head, "author") ?? "", "name"), 300) ??
		cleanText(element(head, "title"), 300) ??
		null;
	const candidates: DiscoveryCandidate[] = [];
	let skipped = 0;
	for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
		const entry = m[1] ?? "";
		const id = element(entry, "yt:videoId")?.trim() ?? "";
		if (!VIDEO_ID.test(id)) {
			skipped++;
			continue;
		}
		// the link says whether it is a Short; an unexpected link falls back to the plain watch address
		const href = tags(entry, "link").find((t) => t.rel === "alternate")?.href;
		let link: ReturnType<typeof normalizeDiscoveryUrl> | undefined;
		try {
			link = normalizeDiscoveryUrl(href);
		} catch {}
		if (link?.platform !== "youtube" || link.source_id !== id)
			link = normalizeDiscoveryUrl(`https://www.youtube.com/watch?v=${id}`);
		const c = importedCandidate(link.url, observed);
		const meta = element(entry, "media:group") ?? entry;
		const views = count(tags(meta, "media:statistics")[0]?.views);
		c.title = cleanText(element(entry, "title"), 1000) ?? c.url;
		c.creator =
			cleanText(element(element(entry, "author") ?? "", "name"), 300) ?? name;
		c.published_at = iso(element(entry, "published"));
		// built from the id, not read from the feed: the feed's thumbnail host (i1..i4.ytimg.com) is not the one the
		// app's image policy allows, and i.ytimg.com serves the same picture
		c.thumbnail_url = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
		c.metrics = candidateMetrics({
			views,
			observed_at: views === null ? null : observed,
		});
		c.evidence = {
			source: YOUTUBE_FEED_PROVIDER,
			observed_at: observed,
			short_form: link.short_form,
			limitations: [YOUTUBE_FEED_LIMITATION],
		};
		c.account = account;
		candidates.push(c);
	}
	return {
		channel_id: channelId,
		name,
		candidates,
		warnings: skipped
			? [`피드의 영상 ${skipped}개는 읽을 수 없어 건너뛰었습니다`]
			: [],
		skipped,
	};
}

export interface YoutubeFeedOptions {
	readonly fetch?: typeof fetch;
	readonly env?: NodeJS.ProcessEnv;
	readonly baseUrl?: string;
	readonly now?: () => number;
}

export class YoutubeChannelFeed {
	readonly id = YOUTUBE_FEED_PROVIDER;
	readonly #env: NodeJS.ProcessEnv;
	readonly #fetch: typeof fetch;
	readonly #base: string | undefined;
	readonly #now: () => number;
	constructor(options: YoutubeFeedOptions = {}) {
		this.#env = options.env ?? process.env;
		this.#fetch = options.fetch ?? fetch;
		this.#base = options.baseUrl;
		this.#now = options.now ?? Date.now;
	}
	get baseUrl(): string {
		return (
			this.#base ??
			this.#env[apiBaseEnv(this.id)] ??
			DEFAULT_BASE
		).replace(/\/+$/, "");
	}

	/** Reads one channel's feed. `account` is the followed account's id that its candidates are tagged with. */
	async read(
		channelId: string,
		account: string,
		signal: AbortSignal,
	): Promise<ParsedFeed> {
		if (!YOUTUBE_CHANNEL_ID.test(channelId))
			throw new FollowError(
				"bad_target",
				"YouTube 채널 id가 올바르지 않습니다",
			);
		const url = new URL(`${this.baseUrl}/feeds/videos.xml`);
		if (this.#env[FAKE_ONLY_ENV] === "1" && !isLocalAddress(url.href))
			throw new FollowError(
				"unreachable",
				`${FAKE_ONLY_ENV}=1 refuses a remote service`,
			);
		url.searchParams.set("channel_id", channelId);
		let res: Response;
		try {
			res = await this.#fetch(url, {
				method: "GET",
				redirect: "error",
				headers: { accept: "application/atom+xml, application/xml" },
				signal: AbortSignal.any([signal, AbortSignal.timeout(CALL_MS)]),
			});
		} catch (error) {
			if (signal.aborted) throw new Error("Read canceled");
			throw new FollowError(
				"unreachable",
				(error as Error).name === "TimeoutError"
					? "YouTube 피드가 제때 답하지 않았습니다"
					: withCause("YouTube 피드에 닿지 못했습니다", error, "원인 미확인"),
			);
		}
		if (res.status === 404 || res.status === 400)
			throw new FollowError(
				"not_found",
				"YouTube에서 이 채널의 피드를 찾을 수 없습니다. 채널 id를 확인해 주세요",
			);
		if (res.status === 429)
			throw new FollowError(
				"rate_limited",
				"YouTube가 잠시 쉬어 달라고 했습니다. 나중에 다시 읽습니다",
			);
		if (!res.ok)
			throw new FollowError(
				"unreachable",
				`YouTube 피드가 HTTP ${res.status}로 답했습니다`,
			);
		const xml = await this.#read(res, signal);
		const parsed = parseYoutubeFeed(
			xml,
			account,
			new Date(this.#now()).toISOString(),
		);
		// the feed writes the id without its "UC" prefix (yt:channelId); a prefixed id is accepted too
		const named =
			parsed.channel_id === null
				? null
				: parsed.channel_id.startsWith("UC")
					? parsed.channel_id
					: `UC${parsed.channel_id}`;
		if (named !== null && named !== channelId)
			throw new FollowError(
				"bad_response",
				"피드가 요청한 채널이 아닌 다른 채널의 것입니다",
			);
		return parsed;
	}

	async #read(res: Response, signal: AbortSignal): Promise<string> {
		if (!res.body) return "";
		try {
			return await readBody(
				res.body,
				RESPONSE_LIMIT,
				() => new FollowError("bad_response", "YouTube 피드가 너무 큽니다"),
			);
		} catch (error) {
			if (error instanceof FollowError) throw error;
			if (signal.aborted) throw new Error("Read canceled");
			throw new FollowError(
				"unreachable",
				withCause(
					"YouTube 피드를 끝까지 읽지 못했습니다",
					error,
					"원인 미확인",
				),
			);
		}
	}
}
