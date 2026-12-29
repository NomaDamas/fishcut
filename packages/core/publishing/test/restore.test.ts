// Restoring a channel's rows from a 지표 사본 (glossary 복구, 지표 사본; #1769): the daemon's `GET /api/publishing/metrics`
// answer saved to a file. The copy here is made up with the same keys as a real one (no real account or title is in this
// repo). Temp data folders and a memory vault only.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChannelAnalysis } from "../analysis.ts";
import {
	type Channel,
	MemoryVault,
	PUBLISHING_METRICS_SCHEMA,
	Publisher,
	readMetricsCopy,
	savedFromCopy,
} from "../index.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

const FROM = "ch_old";
const ACCOUNT = "-acct-tt-1";

function setup(channels: Channel[] = [target()]) {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-restore-"));
	dirs.push(dir);
	const publisher = new Publisher({
		dir: join(dir, "publishing"),
		vault: new MemoryVault(),
		env: { FISHCUT_API_FAKE_ONLY: "1" } as NodeJS.ProcessEnv,
	});
	for (const c of channels) publisher.store.saveChannel(c);
	return { dir: join(dir, "publishing"), publisher, store: publisher.store };
}

function target(over: Partial<Channel> = {}): Channel {
	return {
		id: "ch_new",
		platform: "tiktok",
		name: "Main",
		account: { id: ACCOUNT, title: "Main" },
		createdAt: ago(1),
		...over,
	};
}

const obs = (at: string, views: number) => ({
	fetchedAt: at,
	values: { views },
	gaps: [],
});

/** A copy with 16 videos holding 340 observations, 6 records of the old channel and rows of another channel that must stay out. */
function copyOf(
	over: {
		channelAccount?: string | null;
		channelPlatform?: string;
		records?: Record<string, unknown>[];
		videos?: Record<string, unknown>[];
	} = {},
) {
	const videos =
		over.videos ??
		Array.from({ length: 16 }, (_, i) => ({
			id: `tiktok:v${i}`,
			platform: "tiktok",
			videoId: `v${i}`,
			channelId: FROM,
			title: `video ${i}`,
			caption: `caption ${i}`,
			publishedAt: ago(30 - i),
			url: `https://www.tiktok.com/@x/video/${i}`,
			thumbnailUrl: `https://cdn.example/${i}.jpg`,
			seenAt: ago(10),
			visibility: "public",
			observations: Array.from({ length: i < 4 ? 22 : 21 }, (_, k) => ({
				recordId: `tiktok:v${i}`,
				platform: "tiktok",
				fetchedAt: ago(20 - k * 0.5),
				values: { views: k },
				gaps: [],
			})),
			retention: [],
		}));
	const records = over.records ?? [
		...["a", "b", "c", "d", "e"].map((n, i) => ({
			recordId: `pub_${n}`,
			channelId: FROM,
			platform: "tiktok",
			title: `post ${n}`,
			privacy: i % 2 ? "private" : "public",
			postId: `post-${n}`,
			status: "complete",
			publishedAt: ago(8 - i),
			latest: null,
			observations: [obs(ago(6), i), obs(ago(5), i + 1)],
			retention: { points: [], gaps: [] },
		})),
		{
			recordId: "pub_failed",
			channelId: FROM,
			platform: "tiktok",
			title: "failed one",
			privacy: "public",
			status: "failed",
			error: { code: "canceled", message: "canceled" },
			publishedAt: ago(7),
			latest: null,
			observations: [],
			retention: { points: [], gaps: [] },
		},
	];
	return {
		ok: true,
		schema: PUBLISHING_METRICS_SCHEMA,
		channels: [
			{
				id: FROM,
				platform: over.channelPlatform ?? "tiktok",
				name: "Main",
				...(over.channelAccount === null
					? {}
					: {
							account: { id: over.channelAccount ?? ACCOUNT, title: "Main" },
						}),
				connected: true,
				withheld: false,
			},
			{
				id: "ch_elsewhere",
				platform: "tiktok",
				name: "Other",
				account: { id: "acct-other", title: "Other" },
				connected: true,
				withheld: false,
			},
		],
		records: [
			...records,
			{
				recordId: "pub_elsewhere",
				channelId: "ch_elsewhere",
				platform: "tiktok",
				title: "not mine",
				privacy: "public",
				status: "complete",
				publishedAt: ago(5),
				latest: null,
				observations: [],
				retention: { points: [], gaps: [] },
			},
		],
		channel_analysis: {
			importedAt: ago(40),
			channels: [
				{
					channelId: FROM,
					videos,
					stats: [{ fetchedAt: ago(9), followers: 77 }],
					errors: [{ scope: "user.info.stats", reason: "not_available" }],
				},
				{
					channelId: "ch_elsewhere",
					videos: [
						{
							id: "tiktok:z",
							platform: "tiktok",
							videoId: "z",
							channelId: "ch_elsewhere",
							title: "z",
							publishedAt: ago(9),
							seenAt: ago(9),
							observations: [],
							retention: [],
						},
					],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		},
	};
}

const text = (c: unknown) => JSON.stringify(c);
const run = (
	publisher: Publisher,
	c: unknown,
	options: { dryRun?: boolean; otherAccount?: boolean; from?: string } = {},
) =>
	publisher.restoreChannelData("ch_new", text(c), {
		from: options.from ?? FROM,
		...(options.dryRun ? { dryRun: true } : {}),
		...(options.otherAccount ? { otherAccount: true } : {}),
	});

const rowOf = (store: Publisher["store"], id = "ch_new") =>
	store.channelAnalysis()?.channels.find((c) => c.channelId === id) as
		| ChannelAnalysis
		| undefined;

describe("restoring a 지표 사본 into a channel", () => {
	test("a dry run counts and writes nothing; the real run gives the same counts and the rows are there", () => {
		const { publisher, store, dir } = setup();
		const dry = run(publisher, copyOf(), { dryRun: true });
		expect(dry.dry_run).toBe(true);
		expect(existsSync(join(dir, "records"))).toBe(false);
		expect(existsSync(join(dir, "channel-analysis.json"))).toBe(false);
		expect(store.records()).toEqual([]);

		const done = run(publisher, copyOf());
		expect({ ...done, dry_run: true }).toEqual(dry);
		expect(done).toMatchObject({
			from: FROM,
			channel: "ch_new",
			platform: "tiktok",
			source_account: ACCOUNT,
			target_account: ACCOUNT,
			videos: { matched: 0, added: 16, other_platform: 0 },
			observations_added: 340,
			followers_added: 1,
			records: { restored: 6, skipped: 0, other_platform: 0 },
			record_observations_added: 10,
		});
		expect(store.records()).toHaveLength(6);
		const row = rowOf(store);
		expect(row?.videos).toHaveLength(16);
		expect(row?.videos.reduce((n, v) => n + v.observations.length, 0)).toBe(
			340,
		);
		expect(row?.videos.every((v) => v.channelId === "ch_new")).toBe(true);
		expect(row?.stats).toEqual([{ fetchedAt: ago(9), followers: 77 }]);
		// the other channel's rows were not taken
		expect(store.records().some((r) => r.id === "pub_elsewhere")).toBe(false);
		expect(store.channelAnalysis()?.channels.map((c) => c.channelId)).toEqual([
			"ch_new",
		]);
	});

	test("a second run adds nothing", () => {
		const { publisher, store } = setup();
		run(publisher, copyOf());
		const again = run(publisher, copyOf());
		expect(again).toMatchObject({
			videos: { matched: 16, added: 0 },
			observations_added: 0,
			retention_added: 0,
			followers_added: 0,
			records: { restored: 0, skipped: 6 },
			record_observations_added: 0,
		});
		expect(store.records()).toHaveLength(6);
		expect(
			rowOf(store)?.videos.reduce((n, v) => n + v.observations.length, 0),
		).toBe(340);
		expect(store.snapshots("pub_a")).toHaveLength(2);
	});

	test("what is stored stays: newer values are not replaced, observations merge by time, the row's own sync and errors stay", () => {
		const { publisher, store } = setup();
		const own = {
			id: "tiktok:v0",
			platform: "tiktok",
			videoId: "v0",
			channelId: "ch_new",
			title: "renamed since",
			publishedAt: ago(30),
			seenAt: ago(0.1),
			extraKey: "kept",
			observations: [
				{
					recordId: "tiktok:v0",
					platform: "tiktok",
					fetchedAt: ago(20),
					values: { views: 999 },
					gaps: [],
				},
				{
					recordId: "tiktok:v0",
					platform: "tiktok",
					fetchedAt: ago(0.1),
					values: { views: 1000 },
					gaps: [],
				},
			],
			retention: [],
		};
		store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "ch_new",
					sync: { attemptedAt: ago(0.1), syncedAt: ago(0.1) },
					videos: [own as ChannelAnalysis["videos"][number]],
					stats: [],
					errors: [{ scope: "sync", reason: "network" }],
				},
			],
			unmapped: [],
		});
		const report = run(publisher, copyOf());
		expect(report.videos).toMatchObject({ matched: 1, added: 15 });
		const row = rowOf(store);
		const v0 = row?.videos.find((v) => v.videoId === "v0");
		expect(v0?.title).toBe("renamed since");
		expect(v0?.seenAt).toBe(ago(0.1));
		expect((v0 as Record<string, unknown>).extraKey).toBe("kept");
		// the key only the copy has comes in
		expect(v0?.caption).toBe("caption 0");
		// the observation at the same time was not replaced; the others came in around it, oldest first
		expect(
			v0?.observations.find((o) => o.fetchedAt === ago(20))?.values.views,
		).toBe(999);
		expect(v0?.observations.at(-1)?.values.views).toBe(1000);
		const times = (v0?.observations ?? []).map((o) => Date.parse(o.fetchedAt));
		expect(times).toEqual([...times].sort((a, b) => a - b));
		expect(row?.sync?.attemptedAt).toBe(ago(0.1));
		expect(row?.errors).toEqual([{ scope: "sync", reason: "network" }]);
	});

	test("a copy newer than the stored row wins the keys both have", () => {
		const { publisher, store } = setup();
		store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "ch_new",
					videos: [
						{
							id: "tiktok:v0",
							platform: "tiktok",
							videoId: "v0",
							channelId: "ch_new",
							title: "old name",
							publishedAt: ago(30),
							seenAt: ago(50),
							missing: true,
							observations: [],
							retention: [],
						},
					],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		});
		run(publisher, copyOf());
		const v0 = rowOf(store)?.videos.find((v) => v.videoId === "v0");
		expect(v0?.title).toBe("video 0");
		// `missing` is the newer row's own: the copy's row was not marked
		expect("missing" in (v0 ?? {})).toBe(false);
	});

	test("the read model's derived `visibility` is not stored", () => {
		const { publisher, store } = setup();
		run(publisher, copyOf());
		for (const v of rowOf(store)?.videos ?? [])
			expect("visibility" in v).toBe(false);
	});

	test("a restored record is a record: the new channel id, the copy's own fields, empty file fields, an uncertain send; its metrics are merged by time", () => {
		const { publisher, store } = setup();
		const c = copyOf();
		(c.records as Record<string, unknown>[])[0] = {
			...(c.records as Record<string, unknown>[])[0],
			status: "uploading",
		};
		run(publisher, c);
		const a = store.records().find((r) => r.id === "pub_a");
		expect(a).toMatchObject({
			channelId: "ch_new",
			platform: "tiktok",
			title: "post a",
			privacy: "public",
			status: "uncertain",
			postId: "post-a",
			project: "",
			filename: "",
			sha256: "",
			bytes: 0,
			approval: "",
		});
		expect(a?.createdAt).toBe(ago(8));
		expect(store.snapshots("pub_a").map((s) => s.fetchedAt)).toEqual([
			ago(6),
			ago(5),
		]);
		expect(store.snapshots("pub_a")[0]).toMatchObject({
			recordId: "pub_a",
			platform: "tiktok",
		});
		expect(store.records().find((r) => r.id === "pub_failed")?.error).toEqual({
			code: "canceled",
			message: "canceled",
		});
	});

	test("a record that exists is skipped whole, by id or by the service's post id; it is never rewritten", () => {
		const { publisher, store } = setup();
		store.saveRecord({
			id: "pub_a",
			project: "/p",
			channelId: "ch_new",
			platform: "tiktok",
			filename: "mine.mp4",
			sha256: "abc",
			bytes: 5,
			title: "kept title",
			privacy: "public",
			status: "complete",
			approval: "x",
			createdAt: ago(1),
		});
		store.saveRecord({
			id: "pub_other_id",
			project: "/p",
			channelId: "ch_new",
			platform: "tiktok",
			filename: "mine2.mp4",
			sha256: "def",
			bytes: 5,
			title: "same post",
			privacy: "public",
			status: "complete",
			postId: "post-b",
			approval: "x",
			createdAt: ago(1),
		});
		const report = run(publisher, copyOf());
		expect(report.records).toEqual({
			restored: 4,
			skipped: 2,
			other_platform: 0,
		});
		expect(store.records().find((r) => r.id === "pub_a")?.title).toBe(
			"kept title",
		);
		expect(store.records().some((r) => r.id === "pub_b")).toBe(false);
		// a skipped record's metrics are not touched
		expect(store.snapshots("pub_a")).toEqual([]);
	});

	test("rows of another service are skipped and counted", () => {
		const { publisher, store } = setup();
		const c = copyOf();
		(c.records as Record<string, unknown>[])[0] = {
			...(c.records as Record<string, unknown>[])[0],
			platform: "instagram",
		};
		const report = run(publisher, c);
		expect(report.records).toEqual({
			restored: 5,
			skipped: 0,
			other_platform: 1,
		});
		expect(store.records().some((r) => r.id === "pub_a")).toBe(false);
	});
});

describe("the project of a copy's record", () => {
	const text = (project?: unknown) => {
		const copy = copyOf();
		const [first] = copy.records;
		if (project !== undefined && first) Object.assign(first, { project });
		return JSON.stringify(copy);
	};

	test("a copy with it and one without it are both read, and neither gives a restored record a folder", () => {
		for (const project of [
			undefined,
			{ key: "0123456789abcdef" },
			{ key: "0123456789abcdef", id: "doc" },
		]) {
			const part = readMetricsCopy(text(project), FROM);
			expect(part.records[0]?.project).toEqual(project as never);
			const [saved] = savedFromCopy(part, "ch_new").records;
			expect(saved?.record.project).toBe("");
		}
	});

	test("one that is not a key is refused", () => {
		for (const project of ["/videos/one", {}, { key: 1 }, { key: "k", id: 2 }])
			expect(() => readMetricsCopy(text(project), FROM)).toThrow(
				"project is not a key",
			);
	});
});

describe("who a copy may be restored into", () => {
	test("a different account is refused with both ids, and allowed when the person says so", () => {
		const { publisher, store } = setup([
			target({ account: { id: "another-open-id", title: "Main" } }),
		]);
		expect(() => run(publisher, copyOf())).toThrow(/account/);
		try {
			run(publisher, copyOf());
		} catch (error) {
			expect((error as { code: string }).code).toBe("account_mismatch");
			expect((error as Error).message).toContain(ACCOUNT);
			expect((error as Error).message).toContain("another-open-id");
		}
		expect(store.records()).toEqual([]);
		const report = run(publisher, copyOf(), { otherAccount: true });
		expect(report.source_account).toBe(ACCOUNT);
		expect(report.target_account).toBe("another-open-id");
		expect(store.records()).toHaveLength(6);
	});

	test("a copy that does not say the account cannot be checked and needs the same word", () => {
		const { publisher } = setup();
		const c = copyOf({ channelAccount: null });
		expect(() => run(publisher, c)).toThrow(/not named in the copy/);
		expect(run(publisher, c, { otherAccount: true }).source_account).toBeNull();
	});

	test("a channel of another service is refused whatever the person says", () => {
		const { publisher, store } = setup([target({ platform: "instagram" })]);
		expect(() => run(publisher, copyOf(), { otherAccount: true })).toThrow(
			/tiktok.*instagram/,
		);
		expect(store.records()).toEqual([]);
	});

	test("an unknown channel is refused", () => {
		const { publisher } = setup();
		expect(() =>
			publisher.restoreChannelData("nope", text(copyOf()), { from: FROM }),
		).toThrow(/no channel/);
	});

	test("the channel is found by name too", () => {
		const { publisher, store } = setup();
		publisher.restoreChannelData("Main", text(copyOf()), { from: FROM });
		expect(store.records()).toHaveLength(6);
	});
});

describe("a copy comes from outside: a bad one is refused whole, before anything is written", () => {
	const bad = (c: unknown, pattern: RegExp, from = FROM) => {
		const { publisher, store, dir } = setup();
		let code = "";
		try {
			publisher.restoreChannelData("ch_new", text(c), { from });
		} catch (error) {
			code = (error as { code: string }).code;
			expect((error as Error).message).toMatch(pattern);
		}
		expect(code).toBe("bad_copy");
		expect(store.records()).toEqual([]);
		expect(existsSync(join(dir, "channel-analysis.json"))).toBe(false);
	};

	test("not JSON, not the metrics answer, nothing of that channel", () => {
		const { publisher } = setup();
		expect(() =>
			publisher.restoreChannelData("ch_new", "{ nope", { from: FROM }),
		).toThrow(/not JSON/);
		bad({ schema: "other/1" }, /not a copy/);
		bad({ ...copyOf(), records: "x" }, /records is not a list/);
		bad(copyOf(), /no rows of channel ch_nothing/, "ch_nothing");
	});

	test("a record id that is not a plain file name", () => {
		const records = copyOf().records.filter((r) => r.channelId === FROM);
		bad(
			copyOf({ records: [{ ...records[0], recordId: "../../state" }] }),
			/usable recordId/,
		);
	});

	test("an address that is not https, a time that cannot be read, a missing list", () => {
		const records = copyOf().records.filter((r) => r.channelId === FROM);
		bad(
			copyOf({ records: [{ ...records[0], url: "javascript:alert(1)" }] }),
			/url is not an https address/,
		);
		bad(
			copyOf({ records: [{ ...records[0], publishedAt: "yesterday" }] }),
			/publishedAt/,
		);
		const videos = copyOf().channel_analysis.channels[0]?.videos as Record<
			string,
			unknown
		>[];
		bad(
			copyOf({
				videos: [{ ...videos[0], thumbnailUrl: "http://cdn.example/x.jpg" }],
			}),
			/thumbnailUrl/,
		);
		bad(
			copyOf({
				videos: [{ ...videos[0], observations: [{ values: {}, gaps: [] }] }],
			}),
			/fetchedAt/,
		);
		bad(copyOf({ videos: [{ ...videos[0], seenAt: "x" }] }), /seenAt/);
		bad(
			copyOf({ videos: [{ ...videos[0], observations: undefined }] }),
			/observations is not a list/,
		);
	});

	// 65538df27: restoration uses canonical UTC timestamps and complete video identities.
	test("only the daemon's own time form passes (the merge compares times as text): no offset, no missing milliseconds, no bare date", () => {
		const records = copyOf().records.filter((r) => r.channelId === FROM);
		const videos = copyOf().channel_analysis.channels[0]?.videos as Record<
			string,
			unknown
		>[];
		const observation = (fetchedAt: string) => ({
			fetchedAt,
			values: { views: 1 },
			gaps: [],
		});
		for (const time of [
			"2026-11-24T11:14:03Z",
			"2026-11-24T20:14:03.367+09:00",
			"2026-11-24",
			"2026-11-24 11:14:03.367",
			"2026-02-30T00:00:00.000Z",
		]) {
			bad(
				copyOf({
					videos: [{ ...videos[0], observations: [observation(time)] }],
				}),
				/ISO fetchedAt/,
			);
			bad(
				copyOf({ records: [{ ...records[0], publishedAt: time }] }),
				/ISO publishedAt/,
			);
			bad(copyOf({ videos: [{ ...videos[0], seenAt: time }] }), /ISO seenAt/);
		}
	});

	test("a video row needs its own id, a title and a publishedAt before it is written", () => {
		const videos = copyOf().channel_analysis.channels[0]?.videos as Record<
			string,
			unknown
		>[];
		bad(copyOf({ videos: [{ ...videos[0], id: undefined }] }), /has no id/);
		bad(copyOf({ videos: [{ ...videos[0], id: 5 }] }), /has no id/);
		bad(
			copyOf({ videos: [{ ...videos[0], title: undefined }] }),
			/has no title/,
		);
		bad(copyOf({ videos: [{ ...videos[0], title: 5 }] }), /has no title/);
		bad(
			copyOf({ videos: [{ ...videos[0], publishedAt: undefined }] }),
			/ISO publishedAt/,
		);
	});
});

// #2792: post ids without a row, judged gone, travel with the rows
describe("posts gone from the channel that have no row", () => {
	const gone = (store: Publisher["store"], id = "ch_new") =>
		rowOf(store, id)?.missingPosts;
	const copyGone = (missingPosts: unknown) => {
		const copy = copyOf();
		Object.assign(copy.channel_analysis.channels[0] ?? {}, { missingPosts });
		return copy;
	};
	const own = (missingPosts: readonly string[]) => ({
		version: 1 as const,
		channels: [
			{
				channelId: "ch_new",
				videos: [],
				missingPosts,
				stats: [],
				errors: [],
			},
		],
		unmapped: [],
	});

	test("a copy brings them, except one it also brings a row for", () => {
		const { publisher, store } = setup();
		run(publisher, copyGone(["post-a", "v0"]));
		expect(gone(store)).toEqual(["post-a"]);
	});

	test("the channel keeps its own, except one the copy brings a row for", () => {
		const { publisher, store } = setup();
		store.saveChannelAnalysis(own(["v1", "post-b"]));
		run(publisher, copyGone(["post-a"]));
		expect(gone(store)?.toSorted()).toEqual(["post-a", "post-b"]);
	});

	test("a disconnect and a reconnect keep them", () => {
		const { store } = setup();
		store.saveChannelAnalysis(own(["post-b"]));
		store.preserveChannelData(target());
		expect(gone(store)).toBeUndefined();
		const back = target({ id: "ch_back" });
		store.saveChannel(back);
		store.attachPreserved(back);
		expect(gone(store, "ch_back")).toEqual(["post-b"]);
	});

	test("a list that is not post ids refuses the whole copy", () => {
		for (const bad of ["post-a", [1], [""]]) {
			const { publisher, store } = setup();
			expect(() => run(publisher, copyGone(bad))).toThrow(/missingPosts/);
			expect(store.records()).toEqual([]);
		}
	});
});
