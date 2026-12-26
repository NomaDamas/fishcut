// Reference datasets (glossary 레퍼런스 데이터셋, #2215): a folder of public posts that a person installs on this machine
// (`manifest.json` and `rows.jsonl`, version 1). This file is the pure half: the shape of both files, what is kept of a
// row, the checks on a link and an id, the query with its filters and counts, and the `discover import` body of a row.
// It has no `node:` import because the page imports it (check-deps `web-node-free`); `dataset-store.ts` reads and writes
// the files. Everything a person gave is checked again whenever it is read: a row is never trusted because it was
// installed once.
//
// The numbers are what the source observed on `source.collected_at`, `reading` is the source's own reading, and the
// `role` and `devices` of a beat are a rule mapping onto structure-vocabulary.json. None of it is Fishcut's finding.
import { defined } from "../kernel/index.ts";
import {
	isStepDevice,
	isStepRole,
	STEP_DEVICES,
	STEP_ROLES,
} from "../templates/structure-vocabulary.ts";
import {
	discoveryIdOfUrl,
	normalizeDiscoveryUrl,
	sanitizeDiscoveryThumbnail,
} from "./index.ts";
import {
	isThumbnailPlatform,
	type ThumbnailPlatform,
} from "./thumbnail-fetch.ts";

export const DATASET_SCHEMA = "fishcut.reference-dataset";
export const DATASET_VERSION = 1;
export const DATASET_PLATFORMS = [
	"tiktok",
	"youtube",
	"instagram",
	"x",
	"reddit",
	"linkedin",
] as const;
/** The places a dataset's posts come from. Not `DiscoveryPlatform`: only three of these have a video link a candidate can hold. */
export type DatasetPlatform = (typeof DATASET_PLATFORMS)[number];
export const DATASET_PLATFORM_NAMES: Record<DatasetPlatform, string> = {
	tiktok: "TikTok",
	youtube: "YouTube",
	instagram: "Instagram",
	x: "X",
	reddit: "Reddit",
	linkedin: "LinkedIn",
};
export const isDatasetPlatform = (value: unknown): value is DatasetPlatform =>
	DATASET_PLATFORMS.includes(value as DatasetPlatform);

/** The hosts a row's link may have, per platform. A link anywhere else is dropped (the row keeps its data). */
export const DATASET_HOSTS: Record<DatasetPlatform, readonly string[]> = {
	tiktok: ["www.tiktok.com", "tiktok.com", "m.tiktok.com"],
	youtube: ["www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be"],
	instagram: ["www.instagram.com", "instagram.com"],
	x: ["x.com", "www.x.com", "twitter.com", "www.twitter.com"],
	reddit: ["www.reddit.com", "reddit.com", "old.reddit.com"],
	linkedin: ["www.linkedin.com", "linkedin.com"],
};

/**
 * What the source's id (the part after `<platform>:`) looks like. YouTube is exact because the card's picture address is
 * built from it. The others are bounded but not guessed narrower than the services publish.
 */
const ID_SHAPE: Record<DatasetPlatform, RegExp> = {
	tiktok: /^\d{1,25}$/,
	youtube: /^[\w-]{11}$/,
	instagram: /^[\w-]{1,40}$/,
	x: /^\d{1,25}$/,
	reddit: /^[a-z0-9]{1,12}$/,
	linkedin: /^[\w-]{1,64}$/,
};

/** A dataset id is a folder name under `reference-datasets/`, so it is strict. */
export const DATASET_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Platforms whose rows can become a 레퍼런스 후보 (they have a video link `normalizeDiscoveryUrl` knows). */
export const DATASET_CANDIDATE_PLATFORMS = [
	"tiktok",
	"youtube",
	"instagram",
] as const;

export const DATASET_LIMITS = {
	/** One dataset holds at most this many rows. */
	rows: 100_000,
	/** One line of `rows.jsonl`, in characters. */
	line: 512 * 1024,
	rowsFile: 128 * 1024 * 1024,
	manifestFile: 256 * 1024,
	text: 10_000,
	why: 4_000,
	what: 2_000,
	label: 100,
	name: 200,
	beats: 60,
	topics: 20,
	limitations: 20,
	limitation: 1_000,
	url: 2_000,
	/** The most values one count list holds. */
	facet: 100,
	/** A page of rows is at most this many. */
	page: 100,
} as const;
const DAY_MS = 86_400_000;

export type DatasetErrorCode =
	| "bad_path"
	| "bad_manifest"
	| "bad_rows"
	| "too_large"
	| "empty"
	| "exists"
	| "not_found"
	| "bad_query"
	| "not_saveable";

/** A refusal with a stable code; the daemon says it as `dataset_<code>`. */
export class DatasetError extends Error {
	constructor(
		readonly code: DatasetErrorCode,
		message: string,
		readonly details?: Record<string, unknown>,
	) {
		super(message);
	}
}

export interface DatasetManifest {
	schema: typeof DATASET_SCHEMA;
	version: typeof DATASET_VERSION;
	id: string;
	name: string;
	source: { name: string; url: string | null; collected_at: string };
	limitations: string[];
	/** How many rows the dataset holds. The installer writes the rows it kept, not the number the file claimed. */
	count: number;
}

/** What a dataset says about itself on the list and above its rows. */
export interface DatasetHeader {
	id: string;
	name: string;
	source: DatasetManifest["source"];
	limitations: string[];
	count: number;
}
/** A dataset on the list: its header and when it was installed on this machine. */
export interface DatasetSummary extends DatasetHeader {
	installed_at: string;
}
export const datasetHeader = (m: DatasetManifest): DatasetHeader => ({
	id: m.id,
	name: m.name,
	source: m.source,
	limitations: m.limitations,
	count: m.count,
});

export interface DatasetMetrics {
	views: number | null;
	likes: number | null;
	comments: number | null;
	shares: number | null;
	upvotes: number | null;
	followers: number | null;
}
/** One piece of a post's timeline as the source split it, with the rule mapping onto the structure vocabulary. */
export interface DatasetBeat {
	at: string | null;
	start_s: number | null;
	end_s: number | null;
	/** The source's own label. */
	label: string | null;
	what: string | null;
	/** A role id of structure-vocabulary.json, or null. A rule mapping, not the source's. */
	role: string | null;
	/** Device ids of structure-vocabulary.json. A rule mapping, not the source's. */
	devices: string[];
}
/** The source's reading of a post (glossary 출처 해석). `hook` and `niche` are the source's labels, not Fishcut's words. */
export interface DatasetReading {
	why: string | null;
	hook: string | null;
	niche: string | null;
	topics: string[];
}
export interface DatasetRow {
	id: string;
	platform: DatasetPlatform;
	/** A link that passed `checkedDatasetUrl`, or null (none given, or one that did not pass). */
	url: string | null;
	author: string | null;
	community: string | null;
	/** The post's text. The source may have cut it. */
	text: string;
	published_at: string | null;
	seconds: number | null;
	vertical: boolean | null;
	metrics: DatasetMetrics;
	/** The source's own ranking (0 to 1). Not a Fishcut measure. */
	rank: number | null;
	reading: DatasetReading | null;
	beats: DatasetBeat[];
}

// bidi overrides and isolates can reorder what a person reads; other control characters are never text
const BIDI = /[‪-‮⁦-⁩]/gu;
const CONTROLS = /\p{Cc}/gu;
/** Text from a file: controls and bidi overrides removed (newline and tab stay), cut at `max`, never ends on half a pair. */
function cleanText(value: unknown, max: number): string {
	if (typeof value !== "string") return "";
	let text = value.replace(CONTROLS, (c) =>
		c === "\n" || c === "\t" ? c : "",
	);
	text = text.replace(BIDI, "");
	if (text.length > max) {
		text = text.slice(0, max);
		const last = text.charCodeAt(text.length - 1);
		if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, -1);
	}
	return text.trim();
}
/** A one-line label: whitespace runs become one space; empty is null. */
function cleanLabel(value: unknown, max: number): string | null {
	const text = cleanText(value, max * 2)
		.replace(/\s+/gu, " ")
		.trim();
	if (!text) return null;
	return text.length > max ? text.slice(0, max).trim() : text;
}
const optionalText = (value: unknown, max: number): string | null =>
	cleanText(value, max) || null;
function count(value: unknown, max = 1e13): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? Math.min(value, max)
		: null;
}
/** A date or a date with a time, the way a source writes `published_at`; otherwise null. */
function dateText(value: unknown): string | null {
	if (typeof value !== "string" || value.length > 40) return null;
	const text = value.trim();
	if (!/^\d{4}-\d{2}-\d{2}(?:[T ][\d:.+\-Zz]*)?$/u.test(text)) return null;
	return Number.isFinite(Date.parse(text)) ? text : null;
}
/** ISO time the way the stores write it, or null. */
function instant(value: unknown): string | null {
	if (typeof value !== "string" || value.length > 50) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** `value` as an https link with no user information, port or space, at most 2,000 characters; else undefined. */
export function plainHttpsUrl(value: unknown): URL | undefined {
	if (
		typeof value !== "string" ||
		value.length > DATASET_LIMITS.url ||
		/\s/u.test(value)
	)
		return undefined;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return undefined;
	}
	return url.protocol === "https:" &&
		!url.username &&
		!url.password &&
		!url.port
		? url
		: undefined;
}

/**
 * A link the page may open: `plainHttpsUrl` on the platform's own host. Anything else is null. Never fetched by Fishcut.
 */
export function checkedDatasetUrl(
	platform: DatasetPlatform,
	value: unknown,
): string | null {
	const url = plainHttpsUrl(value);
	return url && DATASET_HOSTS[platform].includes(url.hostname.toLowerCase())
		? url.href
		: null;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}
function bad(message: string): never {
	throw new DatasetError("bad_manifest", message);
}

/** Reads `manifest.json`: a version-1 manifest, or a `DatasetError` that names the first thing wrong. */
export function parseDatasetManifest(raw: unknown): DatasetManifest {
	const m = record(raw);
	if (!m) bad("manifest.json must be a JSON object");
	if (m.schema !== DATASET_SCHEMA)
		bad(`manifest.schema must be "${DATASET_SCHEMA}"`);
	if (m.version !== DATASET_VERSION)
		bad(
			`manifest.version must be ${DATASET_VERSION} (this Fishcut reads only that)`,
		);
	if (typeof m.id !== "string" || !DATASET_ID.test(m.id))
		bad(
			`manifest.id must match ${DATASET_ID} (lowercase letters, digits, dot, dash, underscore; it is a folder name)`,
		);
	const name = cleanLabel(m.name, DATASET_LIMITS.name);
	if (!name) bad("manifest.name must be a non-empty text");
	const source = record(m.source);
	if (!source) bad("manifest.source must be an object");
	const sourceName = cleanLabel(source.name, DATASET_LIMITS.name);
	if (!sourceName) bad("manifest.source.name must be a non-empty text");
	const collected = instant(source.collected_at);
	if (!collected)
		bad(
			"manifest.source.collected_at must be a timestamp: it is when the numbers were observed",
		);
	let sourceUrl: string | null = null;
	if (source.url !== undefined && source.url !== null) {
		try {
			const u = new URL(String(source.url));
			if (
				u.protocol !== "https:" ||
				u.username ||
				u.password ||
				String(source.url).length > DATASET_LIMITS.url
			)
				throw new Error("not https");
			sourceUrl = u.href;
		} catch {
			bad("manifest.source.url must be an https link or null");
		}
	}
	const limitations: string[] = [];
	if (m.limitations !== undefined) {
		if (
			!Array.isArray(m.limitations) ||
			m.limitations.length > DATASET_LIMITS.limitations
		)
			bad(
				`manifest.limitations must be a list of at most ${DATASET_LIMITS.limitations} texts`,
			);
		for (const item of m.limitations) {
			const text = cleanLabel(item, DATASET_LIMITS.limitation);
			if (text) limitations.push(text);
		}
	}
	return {
		schema: DATASET_SCHEMA,
		version: DATASET_VERSION,
		id: m.id,
		name,
		source: { name: sourceName, url: sourceUrl, collected_at: collected },
		limitations,
		count: count(m.count, DATASET_LIMITS.rows) ?? 0,
	};
}

export type DatasetRowRefusal = "not_object" | "bad_platform" | "bad_id";
export interface ParsedRow {
	row: DatasetRow;
	/** A link was given and did not pass. */
	link_dropped: boolean;
	roles_dropped: number;
	devices_dropped: number;
}

/**
 * What is kept of one line of `rows.jsonl`. A row without a known platform or an id of that platform's shape is refused:
 * the id is the row's key and builds the YouTube picture address. Everything else is made safe instead: a link that does
 * not pass is dropped, a number that is not a count is null, a role or device not in structure-vocabulary.json is dropped.
 * Parsing a kept row again gives the same row.
 */
export function parseDatasetRow(
	raw: unknown,
): { ok: true; value: ParsedRow } | { ok: false; reason: DatasetRowRefusal } {
	const r = record(raw);
	if (!r) return { ok: false, reason: "not_object" };
	const platform = r.platform;
	if (!isDatasetPlatform(platform))
		return { ok: false, reason: "bad_platform" };
	const id = r.id;
	if (
		typeof id !== "string" ||
		!id.startsWith(`${platform}:`) ||
		!ID_SHAPE[platform].test(id.slice(platform.length + 1))
	)
		return { ok: false, reason: "bad_id" };
	const url = checkedDatasetUrl(platform, r.url);
	const metricsIn = record(r.metrics) ?? {};
	const metrics: DatasetMetrics = {
		views: count(metricsIn.views),
		likes: count(metricsIn.likes),
		comments: count(metricsIn.comments),
		shares: count(metricsIn.shares),
		upvotes: count(metricsIn.upvotes),
		followers: count(metricsIn.followers),
	};
	const rank = typeof r.rank === "number" ? r.rank : null;
	const readingIn = record(r.reading);
	const reading: DatasetReading | null = readingIn
		? {
				why: optionalText(readingIn.why, DATASET_LIMITS.why),
				hook: cleanLabel(readingIn.hook, DATASET_LIMITS.label),
				niche: cleanLabel(readingIn.niche, DATASET_LIMITS.label),
				topics: (Array.isArray(readingIn.topics) ? readingIn.topics : [])
					.slice(0, DATASET_LIMITS.topics)
					.flatMap((t) => cleanLabel(t, DATASET_LIMITS.label) ?? []),
			}
		: null;
	let roles = 0;
	let devices = 0;
	const beats: DatasetBeat[] = [];
	for (const item of Array.isArray(r.beats)
		? r.beats.slice(0, DATASET_LIMITS.beats)
		: []) {
		const b = record(item);
		if (!b) continue;
		const role = typeof b.role === "string" ? b.role : null;
		if (role !== null && !isStepRole(role)) roles++;
		const kept: string[] = [];
		for (const d of Array.isArray(b.devices) ? b.devices : []) {
			if (typeof d === "string" && isStepDevice(d)) {
				if (!kept.includes(d)) kept.push(d);
			} else devices++;
		}
		beats.push({
			at: cleanLabel(b.at, 40),
			start_s: count(b.start_s, 86_400),
			end_s: count(b.end_s, 86_400),
			label: cleanLabel(b.label, DATASET_LIMITS.label),
			what: optionalText(b.what, DATASET_LIMITS.what),
			role: role !== null && isStepRole(role) ? role : null,
			devices: kept,
		});
	}
	return {
		ok: true,
		value: {
			row: {
				id,
				platform,
				url,
				author: cleanLabel(r.author, DATASET_LIMITS.name),
				community: cleanLabel(r.community, DATASET_LIMITS.name),
				text: cleanText(r.text, DATASET_LIMITS.text),
				published_at: dateText(r.published_at),
				seconds: count(r.seconds, 86_400),
				vertical: typeof r.vertical === "boolean" ? r.vertical : null,
				metrics,
				rank:
					rank !== null && Number.isFinite(rank) && rank >= 0 && rank <= 1
						? rank
						: null,
				reading,
				beats,
			},
			link_dropped: r.url !== undefined && r.url !== null && url === null,
			roles_dropped: roles,
			devices_dropped: devices,
		},
	};
}

// ---------------------------------------------------------------------------------------------------------------------
// What the page is given

/** The picture address of a YouTube row, built from its video id (the one image origin the app allows), or null. */
export function datasetPicture(
	row: Pick<DatasetRow, "id" | "platform">,
): string | null {
	if (row.platform !== "youtube") return null;
	const id = row.id.slice("youtube:".length);
	return /^[\w-]{11}$/u.test(id)
		? sanitizeDiscoveryThumbnail(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`)
		: null;
}

/**
 * Can this row become a 레퍼런스 후보? Its link must be a public video link the candidate store knows and must name the
 * row's own post (an Instagram link that is not a reel, or one for another video, is not saved).
 */
export function datasetSaveable(
	row: Pick<DatasetRow, "id" | "platform" | "url">,
): boolean {
	return (
		row.url !== null &&
		(DATASET_CANDIDATE_PLATFORMS as readonly string[]).includes(row.platform) &&
		discoveryIdOfUrl(row.url) === row.id
	);
}

/**
 * The link a TikTok or Instagram row's picture is fetched from (glossary 후보 썸네일, #2229): the row's own post, as the
 * candidate store normalizes it, which is what yt-dlp is given. Null for any other row (YouTube builds its own address;
 * the rest have no picture source) and for a row whose link is missing or names another post.
 */
export function datasetPictureLink(
	row: Pick<DatasetRow, "id" | "platform" | "url">,
): { platform: ThumbnailPlatform; link: string } | null {
	if (!isThumbnailPlatform(row.platform) || !datasetSaveable(row)) return null;
	try {
		const video = normalizeDiscoveryUrl(row.url);
		return video.platform === row.platform
			? { platform: row.platform, link: video.url }
			: null;
	} catch {
		return null;
	}
}

export interface DatasetRowSummary {
	id: string;
	platform: DatasetPlatform;
	url: string | null;
	author: string | null;
	community: string | null;
	/** The first part of the text, on one line. */
	snippet: string;
	published_at: string | null;
	seconds: number | null;
	vertical: boolean | null;
	metrics: DatasetMetrics;
	rank: number | null;
	/** The source's labels (not Fishcut's 훅 and 니치). */
	hook: string | null;
	niche: string | null;
	beats: number;
	/** The card's picture: a YouTube row's address, otherwise null (the card is text). */
	picture: string | null;
	saveable: boolean;
}
export interface DatasetRowDetail extends DatasetRow {
	picture: string | null;
	saveable: boolean;
}
const SNIPPET = 240;
export function datasetRowSummary(row: DatasetRow): DatasetRowSummary {
	const flat = row.text.replace(/\s+/gu, " ");
	return {
		id: row.id,
		platform: row.platform,
		url: row.url,
		author: row.author,
		community: row.community,
		snippet:
			flat.length > SNIPPET ? `${flat.slice(0, SNIPPET).trimEnd()}…` : flat,
		published_at: row.published_at,
		seconds: row.seconds,
		vertical: row.vertical,
		metrics: row.metrics,
		rank: row.rank,
		hook: row.reading?.hook ?? null,
		niche: row.reading?.niche ?? null,
		beats: row.beats.length,
		picture: datasetPicture(row),
		saveable: datasetSaveable(row),
	};
}
export function datasetRowDetail(row: DatasetRow): DatasetRowDetail {
	return {
		...row,
		picture: datasetPicture(row),
		saveable: datasetSaveable(row),
	};
}

/** The `discover import` record of a row (glossary 외부 관측): the source's numbers, its name and the day it observed them. */
export function datasetRowCandidate(
	manifest: Pick<DatasetManifest, "id" | "source" | "limitations">,
	row: DatasetRow,
): Record<string, unknown> {
	if (!datasetSaveable(row) || row.url === null)
		throw new DatasetError(
			"not_saveable",
			"only a row with a public TikTok video, YouTube video or Shorts, or Instagram reel link that names its own post can be saved as a candidate",
		);
	const { views, likes, comments } = row.metrics;
	const observed = { views, likes, comments };
	const any = Object.values(observed).some((v) => v !== null);
	const firstLine = row.text.split("\n", 1)[0]?.trim() ?? "";
	return {
		url: row.url,
		...(firstLine ? { title: firstLine.slice(0, 120) } : {}),
		...(row.author ? { creator: row.author } : {}),
		...(row.seconds !== null ? { duration_s: row.seconds } : {}),
		...(row.published_at ? { published_at: row.published_at } : {}),
		...(any
			? {
					metrics: {
						...Object.fromEntries(
							Object.entries(observed).filter(([, v]) => v !== null),
						),
						observed_at: manifest.source.collected_at,
					},
				}
			: {}),
		evidence: {
			source: `${manifest.source.name} (레퍼런스 데이터셋 ${manifest.id})`,
			observed_at: manifest.source.collected_at,
			limitations: [
				"Fishcut이 확인하지 않은 값",
				...manifest.limitations,
			].slice(0, DATASET_LIMITS.limitations - 1),
		},
	};
}

// ---------------------------------------------------------------------------------------------------------------------
// Query

export const DATASET_PERIODS = ["all", "week", "month", "year"] as const;
export type DatasetPeriod = (typeof DATASET_PERIODS)[number];
/** Whole days back from the day of `source.collected_at` (a dataset is a snapshot: "last 7 days" from today would empty it). */
export const DATASET_PERIOD_DAYS: Record<
	Exclude<DatasetPeriod, "all">,
	number
> = {
	week: 7,
	month: 30,
	year: 365,
};
export const DATASET_SORTS = ["rank", "views", "likes", "published"] as const;
export type DatasetSort = (typeof DATASET_SORTS)[number];

export interface DatasetQuery {
	platform?: DatasetPlatform;
	/** Words that must all appear (case does not matter) in the text, author, community, topics or the source's why. */
	q?: string;
	/** The source's industry label, exactly. */
	niche?: string;
	/** The source's hook label, exactly. */
	hook?: string;
	/** A role id of structure-vocabulary.json: some beat has it. */
	role?: string;
	/** A device id of structure-vocabulary.json: some beat has it. */
	device?: string;
	period: DatasetPeriod;
	sort: DatasetSort;
	offset: number;
	limit: number;
}
export interface DatasetFacet {
	value: string;
	count: number;
}
/** How many rows each value would give, under every other filter (so a person can see what a change would leave). */
export interface DatasetFacets {
	platform: DatasetFacet[];
	niche: DatasetFacet[];
	hook: DatasetFacet[];
	role: DatasetFacet[];
	device: DatasetFacet[];
}
export interface DatasetPage {
	total: number;
	offset: number;
	limit: number;
	rows: DatasetRowSummary[];
	facets: DatasetFacets;
}
function wrong(message: string): never {
	throw new DatasetError("bad_query", message);
}

/** The filters of a request (a query string or a JSON object), checked. Unknown values are refused, not ignored. */
export function parseDatasetQuery(
	input: URLSearchParams | Record<string, unknown>,
): DatasetQuery {
	const get = (key: string): string | undefined => {
		const value =
			input instanceof URLSearchParams ? input.get(key) : input[key];
		if (value === undefined || value === null) return undefined;
		if (typeof value !== "string" && typeof value !== "number")
			return wrong(`${key} must be a text or a number`);
		const text = String(value).trim();
		return text === "" ? undefined : text;
	};
	const whole = (key: string, fallback: number, min: number, max: number) => {
		const text = get(key);
		if (text === undefined) return fallback;
		const n = Number(text);
		if (!Number.isInteger(n) || n < min || n > max)
			wrong(`${key} must be a whole number from ${min} to ${max}`);
		return n;
	};
	const platform = get("platform");
	if (platform !== undefined && !isDatasetPlatform(platform))
		wrong(`platform must be one of ${DATASET_PLATFORMS.join(", ")}`);
	const period = get("period") ?? "all";
	if (!(DATASET_PERIODS as readonly string[]).includes(period))
		wrong(`period must be one of ${DATASET_PERIODS.join(", ")}`);
	const sort = get("sort") ?? "rank";
	if (!(DATASET_SORTS as readonly string[]).includes(sort))
		wrong(`sort must be one of ${DATASET_SORTS.join(", ")}`);
	const role = get("role");
	if (role !== undefined && !isStepRole(role))
		wrong(`role must be one of ${STEP_ROLES.map((w) => w.id).join(", ")}`);
	const device = get("device");
	if (device !== undefined && !isStepDevice(device))
		wrong(`device must be one of ${STEP_DEVICES.map((w) => w.id).join(", ")}`);
	const label = (key: string) => {
		const text = get(key);
		if (text !== undefined && text.length > DATASET_LIMITS.label)
			wrong(`${key} is at most ${DATASET_LIMITS.label} characters`);
		return text;
	};
	const q = get("q");
	if (q !== undefined && q.length > 200) wrong("q is at most 200 characters");
	const niche = label("niche");
	const hook = label("hook");
	return {
		...(platform !== undefined
			? { platform: platform as DatasetPlatform }
			: {}),
		...defined({ q, niche, hook, role, device }),
		period: period as DatasetPeriod,
		sort: sort as DatasetSort,
		offset: whole("offset", 0, 0, 10_000_000),
		limit: whole("limit", 24, 1, DATASET_LIMITS.page),
	};
}

/** The rows of a dataset with what a query needs to know about each, built once when the rows are read. */
export interface DatasetIndex {
	manifest: DatasetManifest;
	rows: readonly DatasetRow[];
	/** Milliseconds of each row's `published_at`, or null. */
	published: readonly (number | null)[];
	/** Row id -> position. */
	positions: ReadonlyMap<string, number>;
}
export function buildDatasetIndex(
	manifest: DatasetManifest,
	rows: readonly DatasetRow[],
): DatasetIndex {
	const positions = new Map<string, number>();
	const published = rows.map((r, i) => {
		positions.set(r.id, i);
		return r.published_at === null ? null : Date.parse(r.published_at);
	});
	return { manifest, rows, published, positions };
}

type FilterKey =
	| "platform"
	| "q"
	| "niche"
	| "hook"
	| "role"
	| "device"
	| "period";
type FacetKey = Exclude<FilterKey, "q" | "period">;
const FACET_KEYS: readonly FacetKey[] = [
	"platform",
	"niche",
	"hook",
	"role",
	"device",
];

/** The values a row would count for under one facet: its platform, the source's two labels, and its beats' roles or devices. */
function facetValues(row: DatasetRow, key: FacetKey): readonly string[] {
	if (key === "platform") return [row.platform];
	if (key === "niche") return row.reading?.niche ? [row.reading.niche] : [];
	if (key === "hook") return row.reading?.hook ? [row.reading.hook] : [];
	const seen = new Set<string>();
	for (const b of row.beats) {
		if (key === "role") {
			if (b.role) seen.add(b.role);
		} else for (const d of b.devices) seen.add(d);
	}
	return [...seen];
}
const reaction = (m: DatasetMetrics) => m.likes ?? m.upvotes;

/** One page of the rows that pass every filter, in the chosen order, with the facet counts. Reads nothing but the index. */
export function queryDataset(
	index: DatasetIndex,
	query: DatasetQuery,
): DatasetPage {
	const { rows, published } = index;
	const terms = query.q
		? query.q.toLowerCase().split(/\s+/u).filter(Boolean)
		: [];
	// whole days (UTC) counted back from the day of the observation: a date without a time is a day, so a post of the
	// first day of the window is in it, and a post after the observation day is in no window
	const observedDay =
		Math.floor(Date.parse(index.manifest.source.collected_at) / DAY_MS) *
		DAY_MS;
	const since =
		query.period === "all"
			? null
			: observedDay - DATASET_PERIOD_DAYS[query.period] * DAY_MS;
	const filters: {
		key: FilterKey;
		pass(row: DatasetRow, at: number): boolean;
	}[] = [];
	if (query.platform)
		filters.push({
			key: "platform",
			pass: (r) => r.platform === query.platform,
		});
	if (query.niche)
		filters.push({
			key: "niche",
			pass: (r) => r.reading?.niche === query.niche,
		});
	if (query.hook)
		filters.push({ key: "hook", pass: (r) => r.reading?.hook === query.hook });
	if (query.role)
		filters.push({
			key: "role",
			pass: (r) => r.beats.some((b) => b.role === query.role),
		});
	if (query.device)
		filters.push({
			key: "device",
			pass: (r) =>
				r.beats.some(
					(b) => query.device !== undefined && b.devices.includes(query.device),
				),
		});
	if (since !== null)
		filters.push({
			key: "period",
			pass: (_r, i) => {
				const at = published[i];
				return (
					at !== null &&
					at !== undefined &&
					at >= since &&
					at < observedDay + DAY_MS
				);
			},
		});
	// the costly one last
	if (terms.length)
		filters.push({
			key: "q",
			pass: (r) => {
				const hay = [
					r.text,
					r.author,
					r.community,
					r.reading?.why,
					...(r.reading?.topics ?? []),
				]
					.filter(Boolean)
					.join("\n")
					.toLowerCase();
				return terms.every((t) => hay.includes(t));
			},
		});
	const counts = Object.fromEntries(
		FACET_KEYS.map((k) => [k, new Map<string, number>()]),
	) as Record<FacetKey, Map<string, number>>;
	const add = (key: FacetKey, row: DatasetRow) => {
		const map = counts[key];
		for (const v of facetValues(row, key)) map.set(v, (map.get(v) ?? 0) + 1);
	};
	const matched: number[] = [];
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i] as DatasetRow;
		let failed = 0;
		let failedKey: FilterKey | undefined;
		for (const f of filters) {
			if (f.pass(row, i)) continue;
			failed++;
			failedKey = f.key;
			if (failed > 1) break;
		}
		if (failed === 0) {
			matched.push(i);
			for (const k of FACET_KEYS) add(k, row);
		} else if (
			failed === 1 &&
			failedKey &&
			failedKey !== "q" &&
			failedKey !== "period"
		)
			add(failedKey, row);
	}
	const number = (n: number | null | undefined) =>
		n === null || n === undefined ? -1 : n;
	const key = (i: number): number => {
		const row = rows[i] as DatasetRow;
		if (query.sort === "views") return number(row.metrics.views);
		if (query.sort === "likes") return number(reaction(row.metrics));
		if (query.sort === "published") return number(published[i]);
		return number(row.rank);
	};
	// largest first; a row without the value goes last; ties by id so a page is the same every time
	matched.sort(
		(a, b) =>
			key(b) - key(a) ||
			((rows[a] as DatasetRow).id < (rows[b] as DatasetRow).id ? -1 : 1),
	);
	const facet = (k: FacetKey): DatasetFacet[] =>
		[...counts[k]]
			.map(([value, n]) => ({ value, count: n }))
			.sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1))
			.slice(0, DATASET_LIMITS.facet);
	return {
		total: matched.length,
		offset: query.offset,
		limit: query.limit,
		rows: matched
			.slice(query.offset, query.offset + query.limit)
			.map((i) => datasetRowSummary(rows[i] as DatasetRow)),
		facets: {
			platform: facet("platform"),
			niche: facet("niche"),
			hook: facet("hook"),
			role: facet("role"),
			device: facet("device"),
		},
	};
}

export function datasetRowOf(
	index: DatasetIndex,
	id: string,
): DatasetRow | undefined {
	const at = index.positions.get(id);
	return at === undefined ? undefined : index.rows[at];
}

/** The Korean word of a role or device id (structure-vocabulary.json), or the id when it has none. */
export function stepTerm(kind: "role" | "device", id: string): string {
	return (
		(kind === "role" ? STEP_ROLES : STEP_DEVICES).find((w) => w.id === id)
			?.term ?? id
	);
}
