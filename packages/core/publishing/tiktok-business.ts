// Optional Accounts API metrics (#1771). The Business app issues its own account id
// and token. The Display API remains the authority for which videos belong to this channel.

import { truthy } from "../kernel/index.ts";
import { createKeyReader, KeyStoreError } from "../providers/keys.ts";
import { type Fetcher, guardedFetch } from "./endpoints.ts";
import { factsText, type ServiceFacts } from "./failure.ts";
import {
	answered,
	networkWord,
	readJson,
	serviceFacts,
	statusError,
	unanswered,
	withQuery,
} from "./http.ts";
import type { InsightWrite } from "./insights.ts";
import {
	type GapReason,
	type MetricName,
	type MetricSnapshot,
	PublishError,
} from "./types.ts";

export interface TikTokBusinessOptions {
	readonly channelId: string;
	readonly env: NodeJS.ProcessEnv;
	readonly fetch?: Fetcher;
	readonly grant?: () => Promise<
		{ businessId: string; accessToken: string } | undefined
	>;
}

const COUNTS = {
	favorites: "saves",
	reach: "reach",
	new_followers: "follows",
	profile_views: "profileVisits",
	total_time_watched: "watchTotalSeconds",
	average_time_watched: "avgWatchSeconds",
	full_video_watched_rate: "completionPercent",
} as const satisfies Record<string, MetricName>;

// Ratios are kept as fractions in the detail tables. Only completionPercent is in percent.
const SERIES = {
	impression_sources: "impression_source",
	audience_countries: "country",
	audience_cities: "city_name",
	audience_genders: "gender",
	audience_types: "type",
	video_view_retention: "second",
	engagement_likes: "second",
} as const;

const VIDEO_FIELDS = [
	"item_id",
	...Object.keys(COUNTS),
	...Object.keys(SERIES),
];
const businessUrl = (
	path: string,
	businessId: string,
	names: readonly string[],
	more?: Record<string, string>,
) =>
	withQuery(`https://business-api.tiktok.com/open_api/v1.3/business/${path}/`, {
		business_id: businessId,
		fields: JSON.stringify(names),
		...more,
	});
/** One page of the account's videos. */
const videoListUrl = (businessId: string, names: readonly string[]) =>
	businessUrl("video/list", businessId, names, { max_count: "20" });

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Fields)
		: {};
}

const positiveOrZero = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v) && v >= 0;

function series(
	row: Fields,
	id: string,
	readAt: string,
	token: string,
): InsightWrite[] {
	const writes: InsightWrite[] = [];
	for (const [key, dimension] of Object.entries(SERIES)) {
		const data = row[key];
		if (!Array.isArray(data)) continue;
		const rows: (string | number)[][] = [];
		for (const point of data) {
			const entry = fields(point);
			const ratio = entry.percentage;
			if (!positiveOrZero(ratio) || ratio > 1) continue;
			const label = entry[dimension];
			if (dimension === "second") {
				const n =
					typeof label === "string" && /^\d+$/.test(label)
						? Number(label)
						: label;
				if (positiveOrZero(n) && Number.isSafeInteger(n)) rows.push([n, ratio]);
			} else if (
				typeof label === "string" &&
				/^[\p{L}\p{N} _.'-]{1,100}$/u.test(label) &&
				!label.includes(token)
			) {
				rows.push([label, ratio]);
			}
		}
		if (data.length > 0 && !rows.length) continue;
		writes.push({
			videoId: id,
			id: key,
			mode: "replace",
			block: { readAt, columns: [dimension, "percentage"], rows },
		});
	}
	return writes;
}

type Reading = {
	values: MetricSnapshot["values"];
	gaps: MetricSnapshot["gaps"];
};

export interface TikTokBusinessRead {
	readonly rows: ReadonlyMap<string, Reading>;
	readonly insights: readonly InsightWrite[];
	readonly failure?: string;
	/** The numbers of the answer behind `failure`. */
	readonly service?: ServiceFacts;
}

/** Missing fields never become zero, and a service refusal never erases Display API counts. */
function reading(row: Fields, reason: GapReason = "not_available"): Reading {
	const values: Reading["values"] = {};
	const gaps: MetricSnapshot["gaps"][number][] = [];
	for (const [field, metric] of Object.entries(COUNTS)) {
		const value = row[field];
		if (
			!positiveOrZero(value) ||
			(metric === "completionPercent"
				? value > 1
				: metric !== "watchTotalSeconds" &&
					metric !== "avgWatchSeconds" &&
					!Number.isSafeInteger(value))
		) {
			gaps.push({ metric, reason });
		} else
			values[metric] = metric === "completionPercent" ? value * 100 : value;
	}
	return { values, gaps };
}

function failure(code: string, service?: ServiceFacts): never {
	throw new PublishError(
		code,
		`TikTok Business: video analytics could not be read${service ? ` (${factsText(service)})` : ""}`,
		false,
		service ? { service } : undefined,
	);
}

async function page(
	request: Fetcher,
	url: URL,
	token: string,
): Promise<Fields> {
	const res = await answered(
		() =>
			request(url, {
				method: "GET",
				headers: { "Access-Token": token },
				redirect: "error",
			}),
		(error) =>
			unanswered("network", "TikTok Business", "TikTok Business", error),
	);
	const body = await readJson(res);
	// the Business API answers `{code, message, request_id, data}`; `request_id` is what its support asks for
	const facts = serviceFacts(
		"TikTok Business",
		res,
		{ code: body.code, traceId: body.request_id },
		[token, ...url.searchParams.values()],
	);
	if (!res.ok) throw statusError(res.status, "TikTok Business", facts);
	if (body.code === 40100) failure("rate_limited", facts);
	if (body.code === 40105) failure("token_rejected", facts);
	if (body.code === 40001) failure("scope_missing", facts);
	if (body.code !== 0)
		failure(typeof body.code === "number" ? "refused" : "bad_answer", facts);
	return fields(body.data);
}

/** The user's Business and Display applications receive distinct app-scoped IDs. */
export async function verifyTikTokBusinessAccount(
	options: { env: NodeJS.ProcessEnv; fetch?: Fetcher },
	grant: { businessId: string; accessToken: string },
	identity: { username: string } | { videoIds: readonly string[] },
) {
	const profile = "username" in identity;
	const url = profile
		? businessUrl("get", grant.businessId, ["username"])
		: videoListUrl(grant.businessId, ["item_id"]);
	const answer = await page(
		guardedFetch(options.fetch, options.env, 15000),
		url,
		grant.accessToken,
	);
	if (profile) {
		if (
			typeof answer.username === "string" &&
			/^[a-zA-Z0-9._]{1,64}$/.test(answer.username) &&
			answer.username.toLowerCase() === identity.username.toLowerCase()
		)
			return;
	} else if (
		Array.isArray(answer.videos) &&
		answer.videos.some(
			(row) =>
				typeof row?.item_id === "string" &&
				/^\d+$/.test(row.item_id) &&
				identity.videoIds.includes(row.item_id),
		)
	)
		return;
	throw new PublishError(
		"identity_mismatch",
		"TikTok Business did not match the selected TikTok channel. Check the account and reconnect.",
	);
}

/** A user grant takes priority. Only when none exists may the explicitly paired
 * manual key be used. Never retry a refusal with a second identity. */
export async function readTikTokBusiness(
	options: TikTokBusinessOptions | undefined,
	ids: readonly string[],
	now: number,
	tables: boolean,
): Promise<TikTokBusinessRead | undefined> {
	if (!options || !ids.length) return;
	const { env, channelId } = options;
	if (!channelId) return;
	const rows = new Map<string, Reading>();
	const insights: InsightWrite[] = [];
	const wanted = new Set(ids);
	let error: string | undefined;
	let service: ServiceFacts | undefined;
	try {
		const grant = await options.grant?.();
		if (!grant && env.FISHCUT_TIKTOK_BUSINESS_CHANNEL_ID !== channelId) return;
		const id = grant ? grant.businessId : env.FISHCUT_TIKTOK_BUSINESS_ID;
		if (!id || !/^[A-Za-z0-9_.-]{1,256}$/.test(id)) failure("business_setup");
		const token = grant
			? grant.accessToken
			: createKeyReader(env)("TIKTOK_BUSINESS_API_KEY");
		if (!token) failure("business_setup");
		const request = guardedFetch(options.fetch, env, 15_000);
		const url = videoListUrl(
			id,
			tables ? VIDEO_FIELDS : ["item_id", ...Object.keys(COUNTS)],
		);
		const cursors = new Set<string>();
		const readAt = new Date(now).toISOString();
		for (let i = 0; i < 5; i++) {
			const data = await page(request, url, token);
			if (!Array.isArray(data.videos)) failure("bad_answer");
			for (const raw of data.videos) {
				const row = fields(raw);
				const key = row.item_id;
				// IDs can exceed JS's integer range. Never join a rounded ID.
				if (
					typeof key !== "string" ||
					!/^\d+$/.test(key) ||
					!wanted.delete(key)
				)
					continue;
				rows.set(key, reading(row));
				if (tables) insights.push(...series(row, key, readAt, token));
			}
			if (!wanted.size || data.has_more !== true) break;
			const cursor = data.cursor;
			if (
				!positiveOrZero(cursor) ||
				!Number.isSafeInteger(cursor) ||
				cursors.has(String(cursor))
			)
				failure("bad_answer");
			cursors.add(String(cursor));
			url.searchParams.set("cursor", String(cursor));
		}
		if (!rows.size) error = "not_available";
	} catch (e) {
		// a request without an answer is a PublishError already (`page`): anything else broke on this computer
		error =
			e instanceof PublishError
				? e.code
				: e instanceof KeyStoreError
					? e.code
					: "failed";
		service =
			e instanceof PublishError
				? e.failure?.service
				: { reason: networkWord(e) };
	}
	const reason =
		error === "scope_missing" || error === "rate_limited"
			? error
			: "not_available";
	for (const key of wanted) rows.set(key, reading({}, reason));
	return {
		rows,
		insights,
		...truthy({ failure: error, service }),
	};
}
