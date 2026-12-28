// YouTube reads that need a permission beyond `youtube.readonly` (#1771), kept apart from youtube.ts:
//   reach    the Reporting API's `channel_reach_basic_a1`: a job made once per channel, then one CSV report per day with
//            each video's thumbnail impressions and click-through rate (`yt-analytics.readonly`)
//   revenue  the Analytics API's per-video revenue report (`yt-analytics-monetary.readonly`, asked only when a person opts in)
// Request shapes from https://developers.google.com/youtube/reporting/v1/reports and
// https://developers.google.com/youtube/analytics/channel_reports (2026-11); the tests run against the fake server.
// The token goes to the Reporting API's own host only: a report's download address comes from the service, so it is
// checked against `Endpoints.reportingHost` before the token is sent, and it is never stored.
import { gunzipSync } from "node:zlib";
import { defined, truthy } from "../kernel/index.ts";
import {
	type DayKey,
	REVENUE_METRICS,
	type ReachNumbers,
	type RevenueMetric,
} from "./channel-detail.ts";
import {
	type Endpoints,
	endpoints,
	type Fetcher,
	guardedFetch,
} from "./endpoints.ts";
import { googleFacts } from "./google-errors.ts";
import {
	answered,
	listOf,
	networkWord,
	numberOf,
	readJson,
	statusError,
	textOf,
	unanswered,
	withQuery,
} from "./http.ts";
import { PublishError } from "./types.ts";
import {
	apiDisabled,
	type ClientOptions,
	reportQuery,
	reportTable,
	throwIfLimited,
} from "./youtube.ts";

/** The report type for thumbnail impressions and click-through rate, per video per day. */
export const REACH_REPORT_TYPE = "channel_reach_basic_a1";
export const REACH_JOB_NAME = "fishcut-channel-reach";
/** The most reports one run downloads (a job's first reports are 30 days of backfill, about one a day). */
export const REACH_REPORTS_MAX = 60;
/** Pages of the report list one run reads (100 reports a page). */
export const REACH_LIST_PAGES_MAX = 5;
/** The largest report body read, in bytes: a day's report is a few hundred kilobytes at most. */
export const REACH_REPORT_MAX_BYTES = 20 * 1024 * 1024;
/** The most videos one revenue report lists (the Analytics API's top-videos limit, as `topVideos`). */
export const REVENUE_ROWS = 200;

export interface ReachJob {
	readonly id: string;
	readonly createTime?: string;
}
/** One report of a job: one day. `downloadUrl` is the service's address for it and is used once, never stored. */
export interface ReachReport {
	readonly id: string;
	readonly startTime: string;
	readonly createTime?: string;
	readonly downloadUrl: string;
}
export type RevenueRefusal = "api_disabled" | "not_monetized";
type ScopeRefusal = "scope_missing" | "api_disabled";

const badReport = (why: string) =>
	new PublishError("bad_answer", `YouTube reach report: ${why}`);
/** A job of the service's answer; undefined when it has no id. */
const jobOf = (j: Record<string, unknown>): ReachJob | undefined =>
	textOf(j.id)
		? {
				id: textOf(j.id),
				...truthy({ createTime: textOf(j.createTime) }),
			}
		: undefined;

/** `20261115` or `2026-11-15` as `2026-11-15`; undefined for anything else. */
export function dayKey(value: unknown): DayKey | undefined {
	const s = String(value ?? "").trim();
	const plain = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
	if (plain) return `${plain[1]}-${plain[2]}-${plain[3]}`;
	return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : undefined;
}

/** One CSV line as fields (a quoted field may hold commas and doubled quotes). */
function csvFields(line: string): string[] {
	const out: string[] = [];
	let field = "";
	let quoted = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i] as string;
		if (quoted) {
			if (c === '"' && line[i + 1] === '"') {
				field += '"';
				i++;
			} else if (c === '"') quoted = false;
			else field += c;
		} else if (c === '"') quoted = true;
		else if (c === ",") {
			out.push(field);
			field = "";
		} else field += c;
	}
	out.push(field);
	return out;
}

/** What the rows of one video on one day add up to (a report has one row per combination of its other dimensions). */
interface ReachSum {
	impressions?: number;
	/** The impressions of the rows that also gave a rate: the weights of the weighted mean. */
	weight: number;
	/** The sum of `impressions x rate` over those rows. */
	weighted: number;
	/** The rates of every row that gave one, for a day with no impressions to weigh them by. */
	rates: number[];
}

/**
 * A reach report (CSV, a header row of column names) as its numbers per day and video. The report has one row for each
 * combination of its other dimensions (`live_or_on_demand`, `subscribed_status`, `country_code`, and whatever the service
 * adds), so the rows of one video on one day are added up: the impressions are summed, and the click-through rate is the
 * mean of the rows' rates weighted by their impressions (the video's rate over the whole day; a day with no impressions
 * takes the plain mean). The columns are found by name, so a column the service adds later does not move the others; a row
 * without a video or a day is skipped. A report with no `date` or `video_id` column, or text that is not CSV with a
 * header, is `bad_answer`.
 */
export function parseReachCsv(
	body: string,
): Map<DayKey, Record<string, ReachNumbers>> {
	const lines = body
		.replace(/^﻿/, "")
		.split(/\r?\n/)
		.filter((l) => l.trim() !== "");
	const header = csvFields(lines[0] ?? "").map((h) => h.trim());
	const col = (name: string) => header.indexOf(name);
	const [date, video, impressions, ctr] = [
		col("date"),
		col("video_id"),
		col("video_thumbnail_impressions"),
		col("video_thumbnail_impressions_ctr"),
	];
	if (date < 0 || video < 0)
		throw badReport("the report has no date and video columns");
	const sums = new Map<DayKey, Map<string, ReachSum>>();
	for (const line of lines.slice(1)) {
		const f = csvFields(line);
		const day = dayKey(f[date]);
		const id = (f[video] ?? "").trim();
		if (!day || !id) continue;
		const num = (i: number) => {
			return numberOf(f[i]?.trim() || undefined);
		};
		const imp = num(impressions);
		const rate = num(ctr);
		if (imp === undefined && rate === undefined) continue;
		const videos = sums.get(day) ?? new Map<string, ReachSum>();
		sums.set(day, videos);
		const sum = videos.get(id) ?? { weight: 0, weighted: 0, rates: [] };
		videos.set(id, sum);
		if (imp !== undefined) sum.impressions = (sum.impressions ?? 0) + imp;
		if (rate !== undefined) {
			sum.rates.push(rate);
			if (imp !== undefined) {
				sum.weight += imp;
				sum.weighted += imp * rate;
			}
		}
	}
	const days = new Map<DayKey, Record<string, ReachNumbers>>();
	for (const [day, videos] of sums) {
		const rows: Record<string, ReachNumbers> = {};
		for (const [id, sum] of videos) {
			const rate =
				sum.rates.length === 0
					? undefined
					: sum.weight > 0
						? sum.weighted / sum.weight
						: sum.rates.reduce((a, b) => a + b, 0) / sum.rates.length;
			rows[id] = defined({
				impressions: sum.impressions,
				// twelve digits: the mean of equal rates is that rate, not that rate and the noise of the division
				ctr: rate === undefined ? undefined : Number(rate.toPrecision(12)),
			});
		}
		days.set(day, rows);
	}
	return days;
}

const bearer = (accessToken: string) => ({
	Authorization: `Bearer ${accessToken}`,
});
const factsOf = (
	response: Response,
	body: Record<string, unknown>,
	url: URL | string,
	accessToken: string,
) =>
	googleFacts("YouTube", response, body, url, { headers: bearer(accessToken) });

export class YouTubeExtra {
	readonly #fetch: Fetcher;
	readonly ep: Endpoints;
	constructor(options: ClientOptions = {}) {
		const env = options.env ?? process.env;
		this.#fetch = guardedFetch(options.fetch, env);
		this.ep = endpoints("youtube", env);
	}

	#send(
		url: string | URL,
		init: RequestInit,
		doing: string,
	): Promise<Response> {
		return answered(
			() => this.#fetch(url, init),
			(error) => unanswered("network", doing, "YouTube", error),
		);
	}

	/**
	 * A Reporting or Analytics call's JSON. A refusal is told apart without the service's words: 401 and 403 are
	 * `scope_missing` (the connection lacks the permission) or `api_disabled` (the API is off in the app client's project);
	 * the rest are the shared status errors.
	 */
	async #json(
		url: string | URL,
		accessToken: string,
		doing: string,
		init: RequestInit = {},
		refusal: "scope" | "revenue" = "scope",
		/** The thing asked about may be gone (a stored job id): a 404 is then `gone`, not an error. */
		mayBeGone = false,
	): Promise<
		| Record<string, unknown>
		| RevenueRefusal
		| "scope_missing"
		| "exists"
		| "gone"
	> {
		const headers = {
			...(init.headers as Record<string, string> | undefined),
			...bearer(accessToken),
		};
		const response = await this.#send(url, { ...init, headers }, doing);
		if (
			response.status === 403 ||
			(response.status === 401 && refusal === "scope")
		) {
			const answer = await readJson(response);
			// a quota or a rate limit is a 403 too: it passes, so it is neither a missing permission nor a channel that earns nothing
			throwIfLimited(
				answer,
				doing,
				factsOf(response, answer, url, accessToken),
			);
			if (apiDisabled(answer)) return "api_disabled";
			return refusal === "revenue" ? "not_monetized" : "scope_missing";
		}
		// a job that already exists is a 409 to the request that makes it (a second device of the same channel)
		if (response.status === 409 && init.method === "POST") return "exists";
		if (response.status === 404 && mayBeGone) return "gone";
		const body = await readJson(response);
		if (!response.ok)
			throw statusError(
				response.status,
				doing,
				factsOf(response, body, url, accessToken),
			);
		return body;
	}

	/** The channel's reach job, system-managed ones too; undefined when there is none. */
	async #findReachJob(
		accessToken: string,
	): Promise<ReachJob | undefined | ScopeRefusal> {
		const listed = await this.#json(
			`${this.ep.reporting}/jobs?includeSystemManaged=true`,
			accessToken,
			"YouTube reach job",
		);
		if (typeof listed === "string") return listed as ScopeRefusal;
		return listOf(listed.jobs)
			.filter((j) => j?.reportTypeId === REACH_REPORT_TYPE)
			.map(jobOf)
			.find(Boolean);
	}

	/**
	 * The channel's reach job: the one already made (`jobs.list`), else a new one (`jobs.create`). YouTube starts making
	 * reports only after a job exists, so a new job has no report for about two days (`created: true`).
	 */
	async reachJob(
		accessToken: string,
	): Promise<{ job: ReachJob; created: boolean } | ScopeRefusal> {
		const found = await this.#findReachJob(accessToken);
		if (typeof found === "string") return found;
		if (found) return { job: found, created: false };
		const made = await this.#json(
			`${this.ep.reporting}/jobs`,
			accessToken,
			"YouTube reach job",
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					reportTypeId: REACH_REPORT_TYPE,
					name: REACH_JOB_NAME,
				}),
			},
		);
		if (made === "exists") {
			// another device made the job between our listing and our request: it is there now
			const again = await this.#findReachJob(accessToken);
			if (typeof again === "string") return again;
			if (again) return { job: again, created: false };
			throw new PublishError(
				"refused",
				"YouTube reach job: the service says it exists and does not list it",
			);
		}
		if (typeof made === "string") return made as ScopeRefusal;
		const job = jobOf(made);
		if (!job)
			throw new PublishError(
				"bad_answer",
				"YouTube reach job: the answer had no job id",
			);
		return { job, created: true };
	}

	/**
	 * The reports a job has, oldest made first, up to `REACH_LIST_PAGES_MAX` pages. `createdAfter` (an ISO time, the
	 * `createTime` of the newest report already read) limits the list to reports made later, which includes a day YouTube
	 * made again. A report without an address is left out. `job_gone`: the service has no such job (it was deleted, or it
	 * is another account's: a stored id outlived it).
	 */
	async reachReports(
		accessToken: string,
		jobId: string,
		options: { createdAfter?: string } = {},
	): Promise<ReachReport[] | ScopeRefusal | "job_gone"> {
		if (!/^[A-Za-z0-9_.-]{1,128}$/.test(jobId))
			throw new PublishError("bad_params", "YouTube reach job: not a job id");
		const out: ReachReport[] = [];
		let pageToken: string | undefined;
		for (let page = 0; page < REACH_LIST_PAGES_MAX; page++) {
			const url = withQuery(
				`${this.ep.reporting}/jobs/${encodeURIComponent(jobId)}/reports`,
				{
					pageSize: "100",
					...truthy({ createdAfter: options.createdAfter, pageToken }),
				},
			);
			const body = await this.#json(
				url,
				accessToken,
				"YouTube reach reports",
				{},
				"scope",
				true,
			);
			if (body === "gone") return "job_gone";
			if (typeof body === "string") return body as ScopeRefusal;
			for (const r of listOf(body.reports)) {
				const id = textOf(r?.id);
				const startTime = textOf(r?.startTime);
				const downloadUrl = textOf(r?.downloadUrl);
				if (id && startTime && downloadUrl)
					out.push({
						id,
						startTime,
						...truthy({ createTime: textOf(r.createTime) }),
						downloadUrl,
					});
			}
			pageToken = textOf(body.nextPageToken);
			if (!pageToken) break;
		}
		return out.sort((a, b) =>
			(a.createTime ?? a.startTime).localeCompare(b.createTime ?? b.startTime),
		);
	}

	/**
	 * One report's numbers per day and video. The address is the service's: only a host `Endpoints.reportingHost` names
	 * receives the token. The body is read up to `REACH_REPORT_MAX_BYTES` and unzipped when it is gzip (the fetch has
	 * usually done that already).
	 */
	async downloadReach(
		accessToken: string,
		report: ReachReport,
	): Promise<Map<DayKey, Record<string, ReachNumbers>>> {
		let url: URL;
		try {
			url = new URL(report.downloadUrl);
		} catch {
			// the address is not shown: it may carry a key
			throw badReport("the download address is not an address");
		}
		if (
			!(
				url.protocol === "https:" ||
				(this.ep.fake && url.protocol === "http:")
			) ||
			!this.ep.reportingHost(url.host)
		)
			throw badReport(
				"the download address is not the Reporting API's; nothing was sent",
			);
		const response = await this.#send(
			url,
			{ headers: { ...bearer(accessToken), "Accept-Encoding": "gzip" } },
			"YouTube reach report",
		);
		if (response.status === 401 || response.status === 403) {
			const answer = await readJson(response);
			const service = factsOf(response, answer, url, accessToken);
			throwIfLimited(answer, "YouTube reach report", service);
			if (apiDisabled(answer))
				throw new PublishError(
					"api_disabled",
					"YouTube Reporting API is disabled.",
					false,
					{ service },
				);
			throw new PublishError(
				"scope_missing",
				"YouTube reach report: the connection lacks the permission this needs; connect the channel again",
				false,
				{ service },
			);
		}
		if (!response.ok)
			throw statusError(
				response.status,
				"YouTube reach report",
				factsOf(response, await readJson(response), url, accessToken),
			);
		const length = Number(response.headers.get("content-length"));
		if (Number.isFinite(length) && length > REACH_REPORT_MAX_BYTES)
			throw badReport("too large");
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (bytes.length > REACH_REPORT_MAX_BYTES) throw badReport("too large");
		let body: string;
		try {
			// the size cap holds for what the bytes unpack to as well (a small gzip body can hold a very large report)
			body =
				bytes[0] === 0x1f && bytes[1] === 0x8b
					? gunzipSync(bytes, {
							maxOutputLength: REACH_REPORT_MAX_BYTES,
						}).toString("utf8")
					: new TextDecoder().decode(bytes);
		} catch (error) {
			throw badReport(
				`the body is too large or cannot be unpacked (${networkWord(error)})`,
			);
		}
		return parseReachCsv(body);
	}

	/**
	 * Each video's revenue numbers from `since` to today (Analytics API, `dimensions=video`, the best `REVENUE_ROWS` by
	 * `estimatedRevenue`; needs `yt-analytics-monetary.readonly`, which the caller has checked the connection holds). A
	 * 403 with the permission held means the channel is not in the YouTube Partner Program (`not_monetized`), unless the
	 * API is switched off (`api_disabled`). The answer's wording is never read for it.
	 */
	async revenue(
		accessToken: string,
		since: Date,
		now: Date,
	): Promise<
		| {
				startDate: DayKey;
				endDate: DayKey;
				videos: Record<string, Partial<Record<RevenueMetric, number>>>;
		  }
		| RevenueRefusal
	> {
		const query = reportQuery(since, now);
		const body = await this.#json(
			withQuery(`${this.ep.analytics}/reports`, {
				...query,
				dimensions: "video",
				metrics: REVENUE_METRICS.join(","),
				sort: "-estimatedRevenue",
				maxResults: String(REVENUE_ROWS),
			}),
			accessToken,
			"YouTube revenue",
			{},
			"revenue",
		);
		if (typeof body === "string") return body as RevenueRefusal;
		const { headers, rows } = reportTable(body);
		const at = (row: unknown[], name: string) => row[headers.indexOf(name)];
		const videos: Record<string, Partial<Record<RevenueMetric, number>>> = {};
		for (const row of rows) {
			const id = textOf(at(row, "video"));
			if (id === "") continue;
			videos[id] = defined(
				Object.fromEntries(
					REVENUE_METRICS.map((m) => [m, numberOf(at(row, m))]),
				),
			);
		}
		return { startDate: query.startDate, endDate: query.endDate, videos };
	}
}
