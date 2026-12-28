// What `publish sync status` prints for a request that was sent again without the fields added in #1766, the request
// bound its help text states, and what `publish sync insights` prints of a channel's file (#1770). The real run against a fake daemon is publishing.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import {
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_BACKFILL_MEDIA_PER_SYNC,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
	INSTAGRAM_SYNC_COMMENTS_MAX,
	INSTAGRAM_SYNC_FALLBACK_REQUESTS,
	INSTAGRAM_SYNC_INSIGHTS_MAX,
	INSTAGRAM_SYNC_REQUESTS_MAX,
} from "@fishcut/core/publishing/metrics-read";
import {
	insightsLines,
	recordLine,
	syncResultLine,
	syncStatusLine,
	uploadProblem,
	withUploadOutcome,
} from "../src/publish.ts";

const row = (errors: { scope: string; reason: string }[]) => ({
	channelId: "c-ig",
	platform: "instagram",
	name: "Reels",
	attemptedAt: "2026-11-25T09:00:00.000Z",
	syncedAt: "2026-11-25T09:00:00.000Z",
	listed: 3,
	added: 0,
	errors,
	counts: null,
	nextAutoAt: null,
});

describe("publish sync status", () => {
	// 1ecfa56ef: each stored field-read reason names the affected request and gives only its own remedy.
	test("both extended-field scopes explain stored field and permission results independently", () => {
		for (const scope of ["videos_fields", "followers_fields"])
			for (const reason of ["fields_rejected", "scope_missing"]) {
				const text = syncStatusLine(row([{ scope, reason }]));
				expect(text).toContain(`${scope}: ${reason}`);
				expect(text.includes("read again without them")).toBe(
					reason === "fields_rejected",
				);
				expect(text.includes("connect the channel again with it granted")).toBe(
					reason === "scope_missing",
				);
			}
	});

	test("a request read without the added fields says so in words, next to the code", () => {
		const line = syncStatusLine(
			row([
				{ scope: "videos_fields", reason: "fields_rejected" },
				{ scope: "followers_fields", reason: "fields_rejected" },
			]),
		);
		expect(line).toContain("videos_fields: fields_rejected");
		expect(line).toContain("followers_fields: fields_rejected");
		expect(line).toContain("refused the added fields");
	});

	test("a reason that is not the fields' (a permission) keeps its own words, and a counts line without followers prints the numbers it has", () => {
		const line = syncStatusLine({
			...row([{ scope: "videos_fields", reason: "scope_missing" }]),
			counts: {
				fetchedAt: "2026-11-25T09:00:00.000Z",
				totalViews: 7,
				videoCount: 3,
			},
		});
		expect(line).toContain("videos_fields: scope_missing");
		expect(line).toContain("connect the channel again");
		expect(line).not.toContain("refused the added fields");
		expect(line).toContain("videos 3, views 7");
		expect(line).not.toContain("followers");
	});

	test("a connection made before a permission existed says to connect again, and that it is no failure", () => {
		const line = syncStatusLine(
			row([{ scope: "reach", reason: "needs_reconnect" }]),
		);
		expect(line).toContain("reach: needs_reconnect");
		expect(line).toContain("connect the channel again to read it");
		expect(line).not.toContain("scope_missing");
	});

	test("a sync without a refused field prints no such words", () => {
		expect(syncStatusLine(row([]))).not.toContain("refused the added fields");
	});

	test("the Instagram bound is counted from its parts", () => {
		expect(INSTAGRAM_SYNC_REQUESTS_MAX).toBe(
			2 +
				INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL * INSTAGRAM_SYNC_INSIGHTS_MAX +
				INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL *
					INSTAGRAM_BACKFILL_MEDIA_PER_SYNC +
				INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS +
				INSTAGRAM_SYNC_FALLBACK_REQUESTS +
				INSTAGRAM_SYNC_COMMENTS_MAX,
		);
	});
});

describe("publish sync insights", () => {
	const channel = {
		id: "c-yt",
		platform: "youtube",
		name: "My channel",
		withheld: false,
		connected: true,
	};
	const answer = (rowCount: number) => ({
		channel,
		summary: {
			readAt: "2026-11-25T09:00:00.000Z",
			videos: 2,
			videoBlocks: 4,
		},
		insights: {
			channel: {
				traffic: {
					readAt: "2026-11-25T09:00:00.000Z",
					since: "2026-10-28T00:00:00.000Z",
					until: "2026-11-25T00:00:00.000Z",
					columns: ["insightTrafficSourceType", "views"],
					rows: Array.from({ length: rowCount }, (_, i) => [`SOURCE_${i}`, i]),
				},
			},
			videos: {},
		},
	});

	// 31281d908: ranked tables keep their leading entries; time series report their newest entries in chronological order.
	test("the row limit preserves service ranking or chronology for each table type", () => {
		for (const count of [0, 1, 4, 9])
			for (const limit of [0, 1, 3, 6, 12]) {
				for (const [id, column, newest] of [
					["traffic", "source", false],
					["countries", "country", false],
					["views_per_day", "day", true],
					["observations", "since", true],
					["reach_follow_type", "category", true],
				] as const) {
					const base = answer(count);
					const rows = Array.from({ length: count }, (_, i) => [`item-${i}`]);
					const text = insightsLines(
						{
							...base,
							insights: {
								...base.insights,
								channel: {
									[id]: {
										...base.insights.channel.traffic,
										columns: [column],
										rows,
									},
								},
							},
						},
						limit,
					);
					const items = text
						.split("\n")
						.filter((line) => line.startsWith("    item-"))
						.map((line) => line.trim());
					const expected = rows
						.filter((_, i) => (newest ? i >= count - limit : i < limit))
						.flat();
					expect(items).toEqual(expected);
				}
			}
	});

	test("each table with its columns, and how many videos have tables: a ranked table shows its first rows, a table in time order its newest", () => {
		const base = answer(8);
		const text = insightsLines(
			{
				...base,
				insights: {
					...base.insights,
					channel: {
						...base.insights.channel,
						reach_follow_type: {
							readAt: "2026-11-25T09:00:00.000Z",
							columns: ["since", "until", "follow_type", "value"],
							rows: Array.from({ length: 8 }, (_, i) => [
								`day-${i}`,
								`day-${i + 1}`,
								"FOLLOWER",
								i,
							]),
						},
					},
				},
			},
			3,
		);
		expect(text).toContain("c-yt youtube My channel: read ");
		expect(text).toContain("2 videos with tables (4 tables)");
		expect(text).toContain("traffic");
		expect(text).toContain("8 rows");
		expect(text).toContain("insightTrafficSourceType | views");
		// the traffic sources are ranked by the service: the first three rows, not the last
		expect(text).toContain("SOURCE_0 | 0");
		expect(text).toContain("SOURCE_2 | 2");
		expect(text).not.toContain("SOURCE_3 | 3");
		expect(text).not.toContain("SOURCE_7 | 7");
		// the readings that are added up run in time: the newest three rows, not the oldest
		expect(text).toContain("day-7 | day-8 | FOLLOWER | 7");
		expect(text).toContain("day-5 | day-6 | FOLLOWER | 5");
		expect(text).not.toContain("day-4 | day-5 | FOLLOWER | 4");
		expect(text).not.toContain("day-0 | day-1 | FOLLOWER | 0");
	});

	test("a channel with no file says how to get one; a withheld YouTube channel says why it shows nothing", () => {
		expect(insightsLines({ channel, summary: null, insights: null })).toContain(
			"no tables yet (publish sync c-yt reads them)",
		);
		const withheld = insightsLines({
			channel: { ...channel, withheld: true, connected: false },
			summary: null,
			insights: null,
		});
		expect(withheld).toContain("not connected");
		expect(withheld).not.toContain("no tables yet");
	});
});

// 65538df27: the CLI reports the actual local date and offset of the preservation deadline, including DST and half-hour zones.
test("printed local deadlines describe the same instant in every supported zone and season", () => {
	const dates = [
		"2024-02-29T23:59:00Z",
		"2025-07-01T00:15:00Z",
		"2026-12-31T23:45:00Z",
	];
	const moduleUrl = new URL("../src/publish.ts", import.meta.url).href;
	for (const [zone, winterOffset, summerOffset] of [
		["UTC", "+00:00", "+00:00"],
		["America/St_Johns", "-03:30", "-02:30"],
		["Asia/Kathmandu", "+05:45", "+05:45"],
		["Australia/Adelaide", "+10:30", "+09:30"],
	] as const) {
		const script = `import {localTime} from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(${JSON.stringify(dates)}.map(localTime)))`;
		const processResult = Bun.spawnSync([process.execPath, "--eval", script], {
			env: { TZ: zone },
		});
		expect(processResult.exitCode).toBe(0);
		const rendered = JSON.parse(processResult.stdout.toString()) as string[];
		expect(rendered).toHaveLength(dates.length);
		for (const [i, date] of dates.entries()) {
			const text = rendered[i] ?? "";
			expect(text).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} [+-]\d{2}:\d{2}$/);
			const [day, minute, offset] = text.split(" ");
			expect(Date.parse(`${day}T${minute}:00${offset}`)).toBe(Date.parse(date));
			expect(offset).toBe(i === 1 ? summerOffset : winterOffset);
		}
	}
});

describe("failures in words (#2223)", () => {
	const service = { name: "Instagram", httpStatus: 400, code: 4 };
	test("a sync names the service's numbers, and a channel that failed its own sentence", () => {
		expect(
			syncStatusLine(
				row([{ scope: "followers", reason: "rate_limited", service } as never]),
			),
		).toContain("followers: rate_limited (HTTP 400, code 4)");
		expect(
			syncResultLine({
				channelId: "c",
				platform: "youtube",
				name: "Main",
				status: "failed",
				listed: 0,
				added: 0,
				observed: 0,
				errors: [],
				error: { code: "token_rejected", message: "the connection ended" },
			}),
		).toContain("token_rejected: the connection ended");
	});

	const daemon = (records: object[] | undefined) =>
		({
			request: async () =>
				records
					? { ok: true, records }
					: { ok: false, error: { code: "x", message: "x" } },
		}) as never;
	const ended = (error: string | null, status = "failed") => ({
		ok: true,
		job: {
			id: "job_1",
			type: "publish.upload",
			status,
			error,
			result: null,
			created_at: "2026-12-16T00:00:00.000Z",
			finished_at: "2026-12-16T00:01:00.000Z",
		},
	});
	const left = {
		id: "pub_left",
		channelId: "c",
		platform: "instagram",
		status: "uploading",
		title: "t",
		createdAt: "2026-12-16T00:00:30.000Z",
	};

	test("an upload whose process died is uncertain when a record of that time is still sending, or cannot be read", async () => {
		const died = ended("worker exited (137) without a result");
		for (const [records, code] of [
			[[left], 4],
			[undefined, 4],
			[[], 1],
			// another upload, after this job ended
			[[{ ...left, createdAt: "2026-12-16T00:02:00.000Z" }], 1],
		] as const) {
			const a = await withUploadOutcome(
				daemon(records as object[] | undefined),
				died,
			);
			expect(uploadProblem(a)?.code).toBe(code);
		}
		const canceled = await withUploadOutcome(
			daemon([left]),
			ended("cancelled", "canceled"),
		);
		expect(uploadProblem(canceled)?.lines.join("\n")).toContain("pub_left");
	});

	test("a refusal before anything was sent asks nothing of the daemon and is a failure", async () => {
		const a = await withUploadOutcome(
			{
				request: async () => {
					throw new Error("asked");
				},
			} as never,
			ended("approval_mismatch: not sent: the approval does not match"),
		);
		const end = uploadProblem(a);
		expect(end?.code).toBe(1);
		expect(end?.lines.at(-1)).toContain("published nothing");
	});

	test("a job that still runs, and any other job, stays as it is", async () => {
		const running = ended(null, "running");
		expect(await withUploadOutcome(daemon([]), running)).toBe(running);
		const other = {
			ok: true,
			job: { ...running.job, type: "export.render", status: "failed" },
		};
		expect(await withUploadOutcome(daemon([]), other)).toBe(other);
		expect(uploadProblem(other)).toBeUndefined();
	});

	test("a record with an odd failure (a damaged or foreign file) prints its sentence and nothing of it", () => {
		const text = recordLine({
			...left,
			status: "failed",
			error: {
				code: "upload_failed",
				message: "a\u001b[31m sentence",
				failure: { step: "https://example.com/?token=1" },
			},
		});
		expect(text).toContain("sentence");
		expect(text).not.toContain("\u001b");
		expect(text).not.toContain("example.com");
	});
});
