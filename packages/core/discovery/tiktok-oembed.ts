// TikTok's public oEmbed endpoint resolves a single video link. Its embed markup and CDN URLs never enter the store.

import { FAKE_ONLY_ENV } from "../providers/api.ts";
import { cleanText } from "../providers/reference/download.ts";
import {
	DISCOVERY_IMPORT_PROVIDER,
	type DiscoveryCandidate,
	DiscoveryProviderError,
	normalizeDiscoveryUrl,
} from "./index.ts";
import { readBody } from "./wire.ts";

export const TIKTOK_OEMBED = "tiktok-oembed";
const LIMIT = 64 * 1024;

export interface TikTokMetadata {
	readonly sourceId: string;
	readonly title?: string;
	readonly creator?: string;
}

const invalid = () =>
	new DiscoveryProviderError(
		"bad_response",
		"TikTok에서 올바른 영상 정보를 받지 못했습니다.",
	);

async function readAnswer(
	res: Response,
	sourceId: string,
): Promise<TikTokMetadata> {
	if (res.status === 429)
		throw new DiscoveryProviderError(
			"rate_limited",
			"TikTok의 요청 한도에 도달했습니다. 나중에 다시 시도하세요.",
		);
	if (
		!res.ok ||
		res.redirected ||
		!res.body ||
		!/^application\/json(?:\s*;|$)/i.test(res.headers.get("content-type") ?? "")
	)
		throw invalid();
	const data = JSON.parse(await readBody(res.body, LIMIT, invalid));
	if (
		data?.type !== "video" ||
		data.provider_name !== "TikTok" ||
		(data.embed_product_id !== undefined && data.embed_product_id !== sourceId)
	)
		throw invalid();
	return {
		sourceId,
		title: cleanText(data.title, 1000),
		creator: cleanText(data.author_name, 300),
	};
}

export async function readTikTokOEmbed(
	input: unknown,
	options: {
		fetch?: (url: URL, init: RequestInit) => Promise<Response>;
		env?: NodeJS.ProcessEnv;
	} = {},
): Promise<TikTokMetadata> {
	const video = normalizeDiscoveryUrl(input);
	if (video.platform !== "tiktok")
		throw new Error("A TikTok video URL is required");
	if ((options.env ?? process.env)[FAKE_ONLY_ENV] === "1")
		throw new DiscoveryProviderError(
			"unreachable",
			`${FAKE_ONLY_ENV}=1 refuses a remote service`,
		);
	const url = new URL("https://www.tiktok.com/oembed");
	url.searchParams.set("url", video.url);
	try {
		const res = await (options.fetch ?? fetch)(url, {
			method: "GET",
			redirect: "error",
			credentials: "omit",
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(8000),
		});
		return await readAnswer(res, video.source_id);
	} catch (error) {
		if (error instanceof DiscoveryProviderError) throw error;
		if (error instanceof SyntaxError) throw invalid();
		throw new DiscoveryProviderError(
			"unreachable",
			"TikTok에서 영상 정보를 읽지 못했습니다. 링크만 가져올 수 있습니다.",
		);
	}
}

/** Fill gaps in a link, retaining the person's fields and any separately observed numbers with their own provenance. */
export function addTikTokMetadata(
	c: DiscoveryCandidate,
	data: TikTokMetadata,
	now = new Date().toISOString(),
): void {
	if (c.platform !== "tiktok" || c.source_id !== data.sourceId) throw invalid();
	const previous = c.api_data;
	if (previous && previous.provider !== TIKTOK_OEMBED) return;
	const fields: ("title" | "creator")[] = [];
	let fetchedAt = now;
	for (const key of ["title", "creator"] as const) {
		const value = data[key];
		if (previous?.fields.includes(key)) {
			// A partial response must neither erase a previous value nor extend its lifetime.
			if (!value) fetchedAt = previous.fetched_at;
		} else if (
			!value ||
			(key === "title" ? c.title !== c.url : c.creator !== null)
		)
			continue;
		if (value) c[key] = value;
		fields.push(key);
	}
	if (fields.length)
		c.api_data = { provider: TIKTOK_OEMBED, fetched_at: fetchedAt, fields };
	if (
		c.evidence.source === TIKTOK_OEMBED ||
		(c.evidence.source === DISCOVERY_IMPORT_PROVIDER && !c.metrics.observed_at)
	)
		c.evidence = {
			source: TIKTOK_OEMBED,
			observed_at: now,
			short_form: c.evidence.short_form,
			limitations: [
				"TikTok oEmbed는 조회수 등 지표를 제공하지 않습니다.",
				...(!data.title && !data.creator
					? ["TikTok이 이 영상의 제목과 작성자를 반환하지 않았습니다."]
					: []),
			],
		};
}
