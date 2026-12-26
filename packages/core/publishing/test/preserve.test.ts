// Preserving a disconnected channel's data and putting it back on a reconnect (glossary 보존, 보존 기한; #1769).
// Temp data folders and a memory vault only; no service is called.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChannelAnalysis } from "../analysis.ts";
import {
	type Channel,
	type ChannelInsights,
	MemoryVault,
	PRESERVE_DAYS,
	Publisher,
	preserveDays,
} from "../index.ts";
import type { MetricSnapshot, Platform, PublishRecord } from "../types.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// real time: a disconnect stamps the real clock, so the ages in these tests are counted from it too
const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function setup() {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-preserve-"));
	dirs.push(dir);
	const publisher = new Publisher({
		dir: join(dir, "publishing"),
		vault: new MemoryVault(),
		env: { FISHCUT_API_FAKE_ONLY: "1" } as NodeJS.ProcessEnv,
	});
	return { dir: join(dir, "publishing"), publisher, store: publisher.store };
}

const channel = (
	id: string,
	platform: Platform,
	account: string | null,
): Channel => ({
	id,
	platform,
	name: id,
	...(account ? { account: { id: account, title: id } } : {}),
	createdAt: ago(60),
});

const record = (
	id: string,
	channelId: string,
	platform: Platform,
	over: Partial<PublishRecord> = {},
): PublishRecord => ({
	id,
	project: "/p",
	channelId,
	platform,
	filename: "a.mp4",
	sha256: `sha-${id}`,
	bytes: 1,
	title: `title ${id}`,
	privacy: "public",
	status: "complete",
	postId: `post-${id}`,
	approval: "a",
	createdAt: ago(3),
	...over,
});
const snap = (
	recordId: string,
	platform: Platform,
	fetchedAt: string,
	views = 1,
): MetricSnapshot => ({
	recordId,
	platform,
	fetchedAt,
	values: { views },
	gaps: [],
});
const video = (
	channelId: string,
	platform: Platform,
	videoId: string,
	observed: string[],
	seenAt = ago(1),
): ChannelAnalysis["videos"][number] => ({
	id: `${platform}:${videoId}`,
	platform,
	videoId,
	channelId,
	title: `video ${videoId}`,
	publishedAt: ago(20),
	seenAt,
	observations: observed.map((at, i) =>
		snap(`${platform}:${videoId}`, platform, at, i),
	),
	retention: [
		{ fetchedAt: observed[0] ?? ago(5), points: [{ elapsed: 0, ratio: 1 }] },
	],
});

/** A channel with two records, their metrics, claims and an analysis row of two videos. */
function fill(store: Publisher["store"], ch: Channel) {
	for (const n of ["a", "b"]) {
		const id = `r-${ch.id}-${n}`;
		store.saveRecord(record(id, ch.id, ch.platform));
		store.saveSnapshot(snap(id, ch.platform, ago(2)));
		store.saveSnapshot(snap(id, ch.platform, ago(1), 5));
		store.claim(ch.id, `sha-${id}`);
	}
	const state = store.channelAnalysis() ?? {
		version: 1 as const,
		importedAt: ago(10),
		channels: [],
		unmapped: [],
	};
	store.saveChannelAnalysis({
		...state,
		channels: [
			...state.channels,
			{
				channelId: ch.id,
				videos: [
					video(ch.id, ch.platform, "v1", [ago(5), ago(2)]),
					video(ch.id, ch.platform, "v2", [ago(4)]),
				],
				stats: [{ fetchedAt: ago(3), followers: 10 }],
				errors: [],
			},
		],
	});
}

/** A channel's insights file (#1770) with one channel table, one video table and the comment text of one post. */
const insightsOf = (
	channelId: string,
	platform: Platform,
	readAt: string,
): ChannelInsights => ({
	version: 1,
	channelId,
	platform,
	channel: {
		traffic: { readAt, columns: ["source", "views"], rows: [["x", 3]] },
	},
	videos: {
		v1: { daily: { readAt, columns: ["day", "views"], rows: [["d", 1]] } },
		p9: {
			comments: { readAt, columns: ["text"], rows: [["someone's words"]] },
		},
	},
});

const preservedFiles = (dir: string) => {
	const d = join(dir, "preserved");
	return existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".json")) : [];
};

describe("the preserve limit table", () => {
	test("TikTok and Instagram keep 30 days, YouTube 7 (policy III.D.2.c.i)", () => {
		expect(PRESERVE_DAYS).toEqual({ youtube: 7, instagram: 30, tiktok: 30 });
		expect(preserveDays("youtube")).toBe(7);
	});
});

describe("disconnect preserves instead of deleting", () => {
	test("TikTok: no reader sees the data, one file holds it, and the answer says until when", async () => {
		const { publisher, store, dir } = setup();
		const tt = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(tt);
		fill(store, tt);
		const other = channel("ch_other", "tiktok", "acct-other");
		store.saveChannel(other);
		fill(store, other);
		const answer = await publisher.disconnect("ch_old");
		expect(answer.preserved?.records).toBe(2);
		expect(answer.preserved?.videos).toBe(2);
		expect(answer.preserved?.observations).toBe(3);
		const until = Date.parse(answer.preserved?.until ?? "");
		expect(Math.abs(until - (Date.now() + 30 * DAY))).toBeLessThan(60_000);
		// where every reader looks: only the other channel is left
		expect(store.records().map((r) => r.channelId)).toEqual([
			"ch_other",
			"ch_other",
		]);
		expect(Object.keys(store.allSnapshots()).sort()).toEqual([
			"r-ch_other-a",
			"r-ch_other-b",
		]);
		expect(store.channelAnalysis()?.channels.map((c) => c.channelId)).toEqual([
			"ch_other",
		]);
		expect(existsSync(join(dir, "claims", "ch_old-sha-r-ch_old-a"))).toBe(
			false,
		);
		expect(existsSync(join(dir, "claims", "ch_other-sha-r-ch_other-a"))).toBe(
			true,
		);
		expect(preservedFiles(dir)).toHaveLength(1);
		expect(preservedFiles(dir)[0]).toMatch(/^tiktok-[0-9a-f]{24}\.json$/);
	});

	test("a channel with no account id cannot be bound, so it is deleted as before", async () => {
		const { publisher, store, dir } = setup();
		const lost = channel("ch_lost", "tiktok", null);
		store.saveChannel(lost);
		fill(store, lost);
		const answer = await publisher.disconnect("ch_lost");
		expect(answer.preserved).toBeUndefined();
		expect(store.records()).toEqual([]);
		expect(store.channelAnalysis()?.channels).toEqual([]);
		expect(preservedFiles(dir)).toEqual([]);
	});

	test("a channel with nothing stored preserves nothing and writes no file", async () => {
		const { publisher, store, dir } = setup();
		store.saveChannel(channel("ch_empty", "instagram", "acct-ig"));
		const answer = await publisher.disconnect("ch_empty");
		expect(answer.preserved).toBeUndefined();
		expect(preservedFiles(dir)).toEqual([]);
	});

	test("a send that was still going is kept as uncertain, never as uploading", async () => {
		const { publisher, store } = setup();
		const tt = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(tt);
		store.saveRecord(
			record("r-up", "ch_old", "tiktok", { status: "uploading" }),
		);
		await publisher.disconnect("ch_old");
		const back = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(back);
		store.attachPreserved(back, NOW);
		expect(store.records().map((r) => [r.id, r.status])).toEqual([
			["r-up", "uncertain"],
		]);
	});

	test("a service whose limit is 0 days is deleted at once, as before #1769", async () => {
		const { publisher, store, dir } = setup();
		const table = PRESERVE_DAYS as Record<string, number>;
		table.instagram = 0;
		try {
			const ig = channel("ch_ig", "instagram", "acct-ig");
			store.saveChannel(ig);
			fill(store, ig);
			const answer = await publisher.disconnect("ch_ig");
			expect(answer.preserved).toBeUndefined();
			expect(store.records()).toEqual([]);
			expect(preservedFiles(dir)).toEqual([]);
		} finally {
			table.instagram = 30;
		}
	});

	test("YouTube is preserved too, for 7 days", async () => {
		const { publisher, store } = setup();
		const yt = channel("ch_yt", "youtube", "UCabc");
		store.saveChannel(yt);
		fill(store, yt);
		const answer = await publisher.disconnect("ch_yt");
		const days = (Date.parse(answer.preserved?.until ?? "") - Date.now()) / DAY;
		expect(days).toBeGreaterThan(6.99);
		expect(days).toBeLessThan(7.01);
	});
});

describe("a damaged earlier file does not stop a disconnect", () => {
	// 22ba952b0 (#1769): an unreadable old preservation file must not block saving the next disconnect of that account.
	test("each platform can replace a truncated previous copy with a recoverable current record", async () => {
		for (const platform of ["youtube", "instagram", "tiktok"] as const) {
			for (const length of [0, 1, 9]) {
				const { publisher, store, dir } = setup();
				const old = channel("old", platform, "account");
				store.saveChannel(old);
				store.saveRecord(record("old_record", old.id, platform));
				await publisher.disconnect(old.id);
				const file = join(dir, "preserved", preservedFiles(dir)[0] as string);
				writeFileSync(file, readFileSync(file).subarray(0, length));
				const next = channel("next", platform, "account");
				store.saveChannel(next);
				store.saveRecord(record("next_record", next.id, platform));
				const result = await publisher.disconnect(next.id);
				expect(result.preserved?.records).toBe(1);
				expect(store.channel(next.id)).toBeUndefined();
				const back = channel("back", platform, "account");
				store.saveChannel(back);
				expect(store.attachPreserved(back, NOW)?.records).toBe(1);
				expect(store.records().map((r) => r.id)).toEqual(["next_record"]);
			}
		}
	});
	test("it is replaced: the token is already gone, so the disconnect has to be able to finish", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		await publisher.disconnect("ch_old");
		const file = join(dir, "preserved", preservedFiles(dir)[0] as string);
		writeFileSync(file, "{ damaged");
		const second = channel("ch_second", "tiktok", "acct-tt");
		store.saveChannel(second);
		fill(store, second);
		const answer = await publisher.disconnect("ch_second");
		expect(answer.preserved?.records).toBe(2);
		expect(preservedFiles(dir)).toHaveLength(1);
		const back = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(back);
		expect(store.attachPreserved(back, NOW)?.records).toBe(2);
	});
});

describe("connecting the same account again takes the data back", () => {
	test("records, metrics, analysis and claims move to the new channel id, once", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		store.updateChannelInsights("ch_old", () =>
			insightsOf("ch_old", "tiktok", ago(1)),
		);
		await publisher.disconnect("ch_old");
		// no reader finds the insights file any more: it is in the preserved file
		expect(existsSync(join(dir, "channel-insights", "ch_old.json"))).toBe(
			false,
		);

		const fresh = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(fresh);
		expect(store.attachPreserved(fresh, NOW - 5 * DAY)).toEqual({
			records: 2,
			videos: 2,
			observations: 3,
		});
		expect(store.records().map((r) => r.channelId)).toEqual([
			"ch_new",
			"ch_new",
		]);
		expect(store.snapshots("r-ch_old-a").map((s) => s.values.views)).toEqual([
			1, 5,
		]);
		const row = store.channelAnalysis()?.channels[0];
		expect(row?.channelId).toBe("ch_new");
		expect(row?.videos.map((v) => v.channelId)).toEqual(["ch_new", "ch_new"]);
		expect(row?.stats).toHaveLength(1);
		// the insights file comes back as the new channel's own (its id is the new one, or it would not be read), without the
		// comment text, which is never kept
		const insights = store.channelInsights("ch_new");
		expect(insights?.channelId).toBe("ch_new");
		expect(insights?.channel.traffic?.rows).toEqual([["x", 3]]);
		expect(Object.keys(insights?.videos ?? {})).toEqual(["v1"]);
		// the duplicate guard comes back under the new id
		expect(store.claim("ch_new", "sha-r-ch_old-a")).toBe(false);
		expect(existsSync(join(dir, "claims", "ch_old-sha-r-ch_old-a"))).toBe(
			false,
		);
		expect(preservedFiles(dir)).toEqual([]);
		// nothing is left to take
		expect(store.attachPreserved(fresh, NOW)).toBeUndefined();
	});

	test("a different account never gets the data; another service neither", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		await publisher.disconnect("ch_old");
		const stranger = channel("ch_stranger", "tiktok", "acct-someone-else");
		store.saveChannel(stranger);
		expect(store.attachPreserved(stranger, NOW)).toBeUndefined();
		const sameIdOtherService = channel("ch_ig", "instagram", "acct-tt");
		store.saveChannel(sameIdOtherService);
		expect(store.attachPreserved(sameIdOtherService, NOW)).toBeUndefined();
		expect(store.records()).toEqual([]);
		expect(preservedFiles(dir)).toHaveLength(1);
	});

	test("a crash after the merge and before the file was deleted finishes without adding anything twice", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		await publisher.disconnect("ch_old");
		const file = join(dir, "preserved", preservedFiles(dir)[0] as string);
		const saved = await Bun.file(file).text();
		const fresh = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(fresh);
		store.attachPreserved(fresh, NOW);
		// the crash: the merge was written, the preserved file was not deleted
		await Bun.write(file, saved);
		const again = store.attachPreserved(fresh, NOW);
		expect(again).toEqual({ records: 0, videos: 2, observations: 0 });
		expect(store.records()).toHaveLength(2);
		expect(store.snapshots("r-ch_old-a")).toHaveLength(2);
		const row = store.channelAnalysis()?.channels[0];
		expect(row?.videos).toHaveLength(2);
		expect(row?.videos[0]?.observations).toHaveLength(2);
		expect(row?.stats).toHaveLength(1);
	});

	test("newer values of the new channel are not replaced by the preserved ones", async () => {
		const { publisher, store } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		await publisher.disconnect("ch_old");
		const fresh = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(fresh);
		// the new channel was synced before the data came back: same video, newer sight, one newer observation
		store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "ch_new",
					videos: [
						{
							...video("ch_new", "tiktok", "v1", [ago(0.5)], ago(0.5)),
							title: "renamed",
						},
					],
					stats: [],
					errors: [{ scope: "sync", reason: "x" }],
				},
			],
			unmapped: [],
		});
		store.attachPreserved(fresh, NOW);
		const row = store.channelAnalysis()?.channels[0];
		const v1 = row?.videos.find((v) => v.videoId === "v1");
		expect(v1?.title).toBe("renamed");
		expect(v1?.observations.map((o) => o.fetchedAt)).toEqual([
			ago(5),
			ago(2),
			ago(0.5),
		]);
		expect(row?.videos.map((v) => v.videoId).sort()).toEqual(["v1", "v2"]);
		// the row's last read stays the new channel's own
		expect(row?.errors).toEqual([{ scope: "sync", reason: "x" }]);
	});

	// 65538df27 (#1769): several disconnects within the retention window preserve the union with the last disconnect's clock.
	test("every disconnect of the same account refreshes its preservation time and keeps the prior records", () => {
		for (const platform of ["youtube", "instagram", "tiktok"] as const) {
			const { store, dir } = setup();
			for (let i = 0; i < 4; i++) {
				const ch = channel(`ch_${i}`, platform, "same-account");
				store.saveChannel(ch);
				store.saveRecord(record(`r-${i}`, ch.id, platform));
				const at = NOW + i * 2 * DAY;
				const result = store.preserveChannelData(ch, at);
				expect(result.preserved?.records, platform).toBe(i + 1);
				const files = preservedFiles(dir);
				expect(files).toHaveLength(1);
				const saved = JSON.parse(
					readFileSync(join(dir, "preserved", files[0] as string), "utf8"),
				);
				expect(saved.preservedAt).toBe(new Date(at).toISOString());
				store.removeChannel(ch.id);
			}
		}
	});
	test("a second disconnect of the account before the data was taken merges into one file with the LATER time", () => {
		const { store, dir } = setup();
		const t0 = NOW;
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		store.preserveChannelData(old, t0);
		store.removeChannel("ch_old");
		const second = channel("ch_second", "tiktok", "acct-tt");
		store.saveChannel(second);
		store.saveRecord(record("r-second", "ch_second", "tiktok"));
		// the account came back, the file was not taken (it stays), then the person disconnected again 10 days later
		const result = store.preserveChannelData(second, t0 + 10 * DAY);
		expect(result.preserved?.records).toBe(3);
		expect(preservedFiles(dir)).toHaveLength(1);
		const file = join(dir, "preserved", preservedFiles(dir)[0] as string);
		const merged = JSON.parse(readFileSync(file, "utf8"));
		expect(merged.preservedAt).toBe(new Date(t0 + 10 * DAY).toISOString());
		expect(merged.channelId).toBe("ch_second");
		// the data just kept has its whole 30 days: 35 days after the first disconnect it is still there, and 41 days it is not
		const { publisher } = {
			publisher: new Publisher({ dir: store.dir, vault: new MemoryVault() }),
		};
		publisher.expireStoredData(t0 + 35 * DAY);
		expect(preservedFiles(dir)).toHaveLength(1);
		publisher.expireStoredData(t0 + 41 * DAY);
		expect(preservedFiles(dir)).toEqual([]);
	});

	test("a second disconnect 31 days after the first replaces the expired file instead of inheriting its date, so the new data is not deleted at once", () => {
		const { store, dir } = setup();
		const t0 = NOW;
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		store.preserveChannelData(old, t0);
		store.removeChannel("ch_old");
		const second = channel("ch_second", "tiktok", "acct-tt");
		store.saveChannel(second);
		store.saveRecord(record("r-second", "ch_second", "tiktok"));
		store.saveSnapshot(snap("r-second", "tiktok", ago(1)));
		const result = store.preserveChannelData(second, t0 + 31 * DAY);
		// only the new data: the expired file's records are gone, not merged in
		expect(result.preserved?.records).toBe(1);
		expect(result.preserved?.until).toBe(new Date(t0 + 61 * DAY).toISOString());
		const file = join(dir, "preserved", preservedFiles(dir)[0] as string);
		const kept = JSON.parse(readFileSync(file, "utf8"));
		expect(kept.preservedAt).toBe(new Date(t0 + 31 * DAY).toISOString());
		expect(
			kept.records.map((r: { record: { id: string } }) => r.record.id),
		).toEqual(["r-second"]);
		// and the sweep that runs right after does not delete it
		store.expirePreserved(t0 + 31 * DAY + 1000);
		expect(preservedFiles(dir)).toHaveLength(1);
		const back = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(back);
		expect(store.attachPreserved(back, t0 + 32 * DAY)?.records).toBe(1);
	});
});

describe("a damaged file never stops a disconnect (the token is already gone)", () => {
	// 65538df27 (#1769): any subset of unreadable records survives in place and is reported, while its readable peers are preserved.
	test("unreadable record subsets never prevent disconnecting the synthetic account", async () => {
		for (let mask = 0; mask < 8; mask++) {
			const { publisher, store, dir } = setup();
			const tt = channel("ch_old", "tiktok", "acct-tt");
			store.saveChannel(tt);
			const damaged: string[] = [];
			for (let i = 0; i < 3; i++) {
				const id = `r-${i}`;
				store.saveRecord(record(id, tt.id, tt.platform));
				if (mask & (1 << i)) {
					damaged.push(`record:${id}.json`);
					writeFileSync(join(dir, "records", `${id}.json`), "{ incomplete");
				}
			}
			const res = await publisher.disconnect(tt.id);
			expect([...(res.skipped ?? [])].sort(), String(mask)).toEqual(damaged);
			expect(res.preserved?.records ?? 0).toBe(3 - damaged.length);
			expect(store.channel(tt.id)).toBeUndefined();
			for (const entry of damaged)
				expect(
					readFileSync(
						join(dir, "records", entry.slice("record:".length)),
						"utf8",
					),
				).toBe("{ incomplete");
		}
	});
	test("one damaged metrics file: that record is kept without its numbers, the file is renamed, the answer names it, the channel is removed", async () => {
		const { publisher, store, dir } = setup();
		const tt = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(tt);
		fill(store, tt);
		const bad = join(dir, "metrics", "r-ch_old-a.json");
		writeFileSync(bad, "{ not json");
		const answer = await publisher.disconnect("ch_old");
		expect(answer.skipped).toEqual(["metrics:r-ch_old-a"]);
		expect(answer.preserved?.records).toBe(2);
		// the channel is gone and nothing of it is left where a reader looks
		expect(store.channel("ch_old")).toBeUndefined();
		expect(store.records()).toEqual([]);
		expect(existsSync(bad)).toBe(false);
		// the bytes were not destroyed, and no reader sees them
		expect(existsSync(`${bad}.damaged`)).toBe(true);
		expect(store.allSnapshots()).toEqual({});
		// the good record's numbers come back with the account
		const back = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(back);
		expect(store.attachPreserved(back, NOW)?.records).toBe(2);
		expect(store.snapshots("r-ch_old-b")).toHaveLength(2);
		expect(store.snapshots("r-ch_old-a")).toEqual([]);
	});

	test("a damaged record file of any channel is left in place and named; the disconnect goes through", async () => {
		const { publisher, store, dir } = setup();
		const tt = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(tt);
		fill(store, tt);
		writeFileSync(join(dir, "records", "broken.json"), "{ not json");
		const answer = await publisher.disconnect("ch_old");
		expect(answer.skipped).toEqual(["record:broken.json"]);
		expect(answer.preserved?.records).toBe(2);
		expect(store.channel("ch_old")).toBeUndefined();
		expect(existsSync(join(dir, "records", "broken.json"))).toBe(true);
	});

	test("a damaged channel analysis file: the records are kept, the analysis is named as skipped", async () => {
		const { publisher, store, dir } = setup();
		const tt = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(tt);
		fill(store, tt);
		writeFileSync(join(dir, "channel-analysis.json"), "{ not json");
		const answer = await publisher.disconnect("ch_old");
		expect(answer.skipped).toEqual(["analysis"]);
		expect(answer.preserved).toMatchObject({ records: 2, videos: 0 });
		expect(store.channel("ch_old")).toBeUndefined();
	});

	test("the same without an account id (nothing to bind to): the readable parts are deleted, the damaged one is named", async () => {
		const { publisher, store, dir } = setup();
		const lost = channel("ch_lost", "tiktok", null);
		store.saveChannel(lost);
		fill(store, lost);
		writeFileSync(join(dir, "metrics", "r-ch_lost-a.json"), "{ not json");
		const answer = await publisher.disconnect("ch_lost");
		expect(answer.preserved).toBeUndefined();
		expect(store.channel("ch_lost")).toBeUndefined();
		expect(existsSync(join(dir, "records", "r-ch_lost-a.json"))).toBe(false);
	});
});

describe("a send that finished after the disconnect", () => {
	test("the record it wrote back under the removed channel id is adopted by the new channel, not skipped as already there", async () => {
		const { publisher, store } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		store.saveRecord(
			record("r-late", "ch_old", "tiktok", { status: "uploading" }),
		);
		await publisher.disconnect("ch_old");
		// the worker finishes and writes the record under the channel id it was started with, no reader looks at it
		store.saveRecord({
			...record("r-late", "ch_old", "tiktok", { status: "complete" }),
			title: "finished title",
		});
		store.saveSnapshot(snap("r-late", "tiktok", ago(0.5), 9));
		const back = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(back);
		expect(store.attachPreserved(back, NOW)?.records).toBe(1);
		const adopted = store.records().filter((r) => r.channelId === "ch_new");
		expect(adopted).toHaveLength(1);
		// what the worker wrote stays (it is newer than the kept copy, which said `uncertain`)
		expect(adopted[0]).toMatchObject({
			id: "r-late",
			status: "complete",
			title: "finished title",
		});
		expect(store.records().filter((r) => r.channelId === "ch_old")).toEqual([]);
		expect(store.snapshots("r-late")).toHaveLength(1);
	});

	test("a record of a channel that is still in the state is never taken over", () => {
		const { store } = setup();
		const a = channel("ch_a", "tiktok", "acct-a");
		const b = channel("ch_b", "tiktok", "acct-b");
		store.saveChannel(a);
		store.saveChannel(b);
		store.saveRecord(record("r-shared", "ch_a", "tiktok"));
		const counts = store.restoreChannelData(b, {
			analysis: null,
			records: [
				{ record: record("r-shared", "ch_b", "tiktok"), snapshots: [] },
			],
		});
		expect(counts).toMatchObject({ recordsRestored: 0, recordsSkipped: 1 });
		expect(store.records()[0]?.channelId).toBe("ch_a");
	});
});

describe("the preserve limit", () => {
	test("TikTok data is deleted after 30 days and not before", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		await publisher.disconnect("ch_old");
		const at = NOW;
		publisher.expireStoredData(at + 29 * DAY);
		expect(preservedFiles(dir)).toHaveLength(1);
		publisher.expireStoredData(at + 31 * DAY);
		expect(preservedFiles(dir)).toEqual([]);
		const fresh = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(fresh);
		expect(store.attachPreserved(fresh, at + 31 * DAY)).toBeUndefined();
		expect(store.records()).toEqual([]);
	});

	test("data past its limit is not taken even when the expire has not run", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "instagram", "acct-ig");
		store.saveChannel(old);
		fill(store, old);
		await publisher.disconnect("ch_old");
		const fresh = channel("ch_new", "instagram", "acct-ig");
		store.saveChannel(fresh);
		expect(store.attachPreserved(fresh, Date.now() + 31 * DAY)).toBeUndefined();
		expect(preservedFiles(dir)).toEqual([]);
		expect(store.records()).toEqual([]);
	});

	test("YouTube data is deleted after 7 days, and what was read more than 30 days ago is cut sooner", async () => {
		const { publisher, store, dir } = setup();
		const yt = channel("ch_yt", "youtube", "UCabc");
		store.saveChannel(yt);
		store.saveRecord(record("r-yt", "ch_yt", "youtube"));
		store.saveSnapshot(snap("r-yt", "youtube", ago(40)));
		store.saveSnapshot(snap("r-yt", "youtube", ago(2)));
		store.saveChannelAnalysis({
			version: 1,
			channels: [
				{
					channelId: "ch_yt",
					videos: [
						video("ch_yt", "youtube", "old", [ago(40)], ago(35)),
						video("ch_yt", "youtube", "new", [ago(40), ago(3)], ago(2)),
					],
					stats: [{ fetchedAt: ago(40), followers: 1 }],
					errors: [],
				},
			],
			unmapped: [],
		});
		// an insights table read 40 days ago and one read 2 days ago
		store.updateChannelInsights("ch_yt", () => ({
			...insightsOf("ch_yt", "youtube", ago(2)),
			channel: {
				...insightsOf("ch_yt", "youtube", ago(2)).channel,
				countries: { readAt: ago(40), columns: ["c", "n"], rows: [["KR", 1]] },
			},
		}));
		await publisher.disconnect("ch_yt");
		const at = NOW;
		// day 0: the preserved file is cut by the 30-day read rule at once
		publisher.expireStoredData(at);
		const file = join(dir, "preserved", preservedFiles(dir)[0] as string);
		const kept = JSON.parse(await Bun.file(file).text());
		expect(
			kept.records[0].snapshots.map((s: MetricSnapshot) => s.fetchedAt),
		).toEqual([ago(2)]);
		expect(
			kept.analysis.videos.map((v: { videoId: string }) => v.videoId),
		).toEqual(["new"]);
		expect(kept.analysis.videos[0].observations).toHaveLength(1);
		expect(kept.analysis.stats).toEqual([]);
		// the insights tables read more than 30 days ago are cut in the kept file too, the fresh ones stay
		expect(Object.keys(kept.insights.channel)).toEqual(["traffic"]);
		expect(Object.keys(kept.insights.videos)).toEqual(["v1"]);
		// the record itself stays until the limit
		expect(kept.records).toHaveLength(1);
		publisher.expireStoredData(at + 6 * DAY);
		expect(preservedFiles(dir)).toHaveLength(1);
		publisher.expireStoredData(at + 8 * DAY);
		expect(preservedFiles(dir)).toEqual([]);
	});

	test("a preserved YouTube file taken back is cut by the 30-day rule on the way", async () => {
		const { publisher, store } = setup();
		const yt = channel("ch_yt", "youtube", "UCabc");
		store.saveChannel(yt);
		store.saveRecord(record("r-yt", "ch_yt", "youtube"));
		store.saveSnapshot(snap("r-yt", "youtube", ago(40)));
		store.saveSnapshot(snap("r-yt", "youtube", ago(2)));
		await publisher.disconnect("ch_yt");
		const fresh = channel("ch_new", "youtube", "UCabc");
		store.saveChannel(fresh);
		store.attachPreserved(fresh);
		expect(store.snapshots("r-yt").map((s) => s.fetchedAt)).toEqual([ago(2)]);
	});

	test("a preserved file that cannot be read is deleted by its own age with the limit of the service its name says, and left alone before", async () => {
		const { publisher, dir } = setup();
		mkdirSync(join(dir, "preserved"), { recursive: true });
		const make = (name: string, days: number) => {
			const file = join(dir, "preserved", name);
			writeFileSync(file, "{ not json");
			const at = new Date(Date.now() - days * DAY);
			utimesSync(file, at, at);
			return file;
		};
		const youngYoutube = make("youtube-aaa.json", 6);
		const oldYoutube = make("youtube-bbb.json", 8);
		const oldTikTok = make("tiktok-ccc.json", 8);
		const expiredTikTok = make("tiktok-ddd.json", 31);
		const unknown = make("myspace-eee.json", 20);
		const unknownOld = make("myspace-fff.json", 31);
		const leftover = make("tiktok-ggg.json.123.abc.tmp", 31);
		publisher.expireStoredData(Date.now());
		expect(existsSync(youngYoutube)).toBe(true);
		// YouTube's own limit (7 days), not the longest
		expect(existsSync(oldYoutube)).toBe(false);
		expect(existsSync(oldTikTok)).toBe(true);
		expect(existsSync(expiredTikTok)).toBe(false);
		// a name that says no service has the longest limit
		expect(existsSync(unknown)).toBe(true);
		expect(existsSync(unknownOld)).toBe(false);
		// the leftover of a write that crashed goes the same way
		expect(existsSync(leftover)).toBe(false);
	});

	test("the sweep never throws: a missing folder, a file that vanished (dangling link) and a folder in the way are all left for the next call", () => {
		const { publisher, store, dir } = setup();
		publisher.expireStoredData(Date.now());
		mkdirSync(join(dir, "preserved"), { recursive: true });
		symlinkSync(
			join(dir, "nowhere"),
			join(dir, "preserved", "youtube-gone.json"),
		);
		symlinkSync(
			join(dir, "nowhere"),
			join(dir, "preserved", "youtube-gone.json.1.x.tmp"),
		);
		mkdirSync(join(dir, "preserved", "tiktok-folder.json"));
		expect(() =>
			publisher.expireStoredData(Date.now() + 40 * DAY),
		).not.toThrow();
		expect(() => store.expirePreserved(Date.now())).not.toThrow();
	});
});

describe("preserved data is outside every reader", () => {
	test("the 30-day rule's sweep of channels that are gone does not touch preserved YouTube data, and the read model has none", async () => {
		const { publisher, store, dir } = setup();
		const yt = channel("ch_yt", "youtube", "UCabc");
		store.saveChannel(yt);
		fill(store, yt);
		await publisher.disconnect("ch_yt");
		publisher.expireStoredData(Date.now());
		expect(preservedFiles(dir)).toHaveLength(1);
		expect(store.records()).toEqual([]);
	});
});

describe("the channel's insights file is preserved with the rest (#1770)", () => {
	const keptOf = async (dir: string) =>
		JSON.parse(
			await Bun.file(
				join(dir, "preserved", preservedFiles(dir)[0] as string),
			).text(),
		);

	test("an Instagram channel's comment text is never kept: it is in no preserved file, and what else the file held is", async () => {
		const { publisher, store, dir } = setup();
		const ig = channel("ch_ig", "instagram", "17841");
		store.saveChannel(ig);
		fill(store, ig);
		store.updateChannelInsights("ch_ig", () =>
			insightsOf("ch_ig", "instagram", ago(1)),
		);
		await publisher.disconnect("ch_ig");
		const text = await Bun.file(
			join(dir, "preserved", preservedFiles(dir)[0] as string),
		).text();
		expect(text).not.toContain("someone's words");
		expect(text).not.toContain('"comments"');
		const kept = await keptOf(dir);
		expect(Object.keys(kept.insights.videos)).toEqual(["v1"]);
		// and the file at its place is gone with the rest
		expect(existsSync(join(dir, "channel-insights", "ch_ig.json"))).toBe(false);
	});

	test("a channel whose only data is comment text has nothing to keep: no preserved file, and the file is deleted", async () => {
		const { publisher, store, dir } = setup();
		const ig = channel("ch_ig", "instagram", "17841");
		store.saveChannel(ig);
		store.updateChannelInsights("ch_ig", () => ({
			...insightsOf("ch_ig", "instagram", ago(1)),
			channel: {},
			videos: {
				p9: {
					comments: { readAt: ago(1), columns: ["text"], rows: [["words"]] },
				},
			},
		}));
		const answer = await publisher.disconnect("ch_ig");
		expect(answer.preserved).toBeUndefined();
		expect(preservedFiles(dir)).toEqual([]);
		expect(existsSync(join(dir, "channel-insights", "ch_ig.json"))).toBe(false);
	});

	test("a channel with only an insights file is kept, and comes back under the new id", async () => {
		const { publisher, store, dir } = setup();
		const tt = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(tt);
		store.updateChannelInsights("ch_old", () =>
			insightsOf("ch_old", "tiktok", ago(1)),
		);
		const answer = await publisher.disconnect("ch_old");
		expect(answer.preserved).toBeDefined();
		expect(preservedFiles(dir)).toHaveLength(1);
		const fresh = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(fresh);
		store.attachPreserved(fresh, NOW);
		expect(store.channelInsights("ch_new")?.channel.traffic).toBeDefined();
		expect(preservedFiles(dir)).toEqual([]);
	});

	test("a channel with no account id is deleted as before, the insights file with it", async () => {
		const { publisher, store, dir } = setup();
		const lost = channel("ch_lost", "tiktok", null);
		store.saveChannel(lost);
		store.updateChannelInsights("ch_lost", () =>
			insightsOf("ch_lost", "tiktok", ago(1)),
		);
		await publisher.disconnect("ch_lost");
		expect(existsSync(join(dir, "channel-insights", "ch_lost.json"))).toBe(
			false,
		);
		expect(preservedFiles(dir)).toEqual([]);
	});

	test("two disconnects of one account without a reconnect keep both readings, the later one winning a table", async () => {
		const { publisher, store, dir } = setup();
		const first = channel("ch_1", "tiktok", "acct-tt");
		store.saveChannel(first);
		store.updateChannelInsights("ch_1", () => ({
			...insightsOf("ch_1", "tiktok", ago(5)),
			channel: {
				traffic: { readAt: ago(5), columns: ["s"], rows: [["early"]] },
				only_early: { readAt: ago(5), columns: ["s"], rows: [["e"]] },
			},
		}));
		await publisher.disconnect("ch_1");
		const second = channel("ch_2", "tiktok", "acct-tt");
		store.saveChannel(second);
		store.updateChannelInsights("ch_2", () => ({
			...insightsOf("ch_2", "tiktok", ago(1)),
			channel: {
				traffic: { readAt: ago(1), columns: ["s"], rows: [["late"]] },
			},
		}));
		await publisher.disconnect("ch_2");
		expect(preservedFiles(dir)).toHaveLength(1);
		const kept = await keptOf(dir);
		expect(kept.insights.channelId).toBe("ch_2");
		expect(kept.insights.channel.traffic.rows).toEqual([["late"]]);
		expect(Object.keys(kept.insights.channel).sort()).toEqual([
			"only_early",
			"traffic",
		]);
	});

	test("attaching twice (a crash after the merge) is the same as once, and a table the new channel already read later is not overwritten", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		store.updateChannelInsights("ch_old", () =>
			insightsOf("ch_old", "tiktok", ago(3)),
		);
		await publisher.disconnect("ch_old");
		const file = join(dir, "preserved", preservedFiles(dir)[0] as string);
		const saved = await Bun.file(file).text();
		const fresh = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(fresh);
		// the new channel has read the same table since, with another answer
		store.updateChannelInsights("ch_new", () => ({
			...insightsOf("ch_new", "tiktok", ago(0.5)),
			channel: {
				traffic: { readAt: ago(0.5), columns: ["s"], rows: [["newer"]] },
			},
			videos: {},
		}));
		store.attachPreserved(fresh, NOW);
		const once = store.channelInsights("ch_new");
		expect(once?.channel.traffic?.rows).toEqual([["newer"]]);
		expect(once?.videos.v1).toBeDefined();
		await Bun.write(file, saved);
		store.attachPreserved(fresh, NOW);
		expect(store.channelInsights("ch_new")).toEqual(once);
	});

	test("a file the old version wrote (no insights) is read and taken back; a kept file with a null table inside is damaged", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		await publisher.disconnect("ch_old");
		const file = join(dir, "preserved", preservedFiles(dir)[0] as string);
		const kept = JSON.parse(await Bun.file(file).text());
		const { insights: _none, ...older } = kept;
		await Bun.write(file, `${JSON.stringify(older)}\n`);
		const fresh = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(fresh);
		expect(store.attachPreserved(fresh, NOW)?.records).toBe(2);
		expect(store.channelInsights("ch_new")).toBeUndefined();

		// a kept file with a null table: the file is damaged (never guessed at), the limit's age deletes it
		await Bun.write(
			file,
			`${JSON.stringify({ ...kept, insights: { ...insightsOf("ch_old", "tiktok", ago(1)), channel: { t: null } } })}\n`,
		);
		const other = channel("ch_other", "tiktok", "acct-tt");
		store.saveChannel(other);
		expect(() => store.attachPreserved(other, NOW)).toThrow();
		expect(existsSync(file)).toBe(true);
		expect(() => store.expirePreserved(NOW)).not.toThrow();
	});

	test("an insights file that cannot be read at the disconnect is named, left out of the kept file, and does not stop the disconnect", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		mkdirSync(join(dir, "channel-insights"), { recursive: true });
		writeFileSync(join(dir, "channel-insights", "ch_old.json"), "{ not json");
		const answer = await publisher.disconnect("ch_old");
		expect(answer.skipped).toEqual(["insights"]);
		expect(answer.preserved?.records).toBe(2);
		expect((await keptOf(dir)).insights).toBeNull();
		// derived data: gone with the channel, not kept where no rule would reach it
		expect(existsSync(join(dir, "channel-insights", "ch_old.json"))).toBe(
			false,
		);
	});

	test("an insights file the disk will not give is left in place and named (not deleted as damage); the rest is kept and the disconnect finishes", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		fill(store, old);
		// a folder where the file should be: reading it fails with something other than "missing", which says nothing
		// about its bytes
		mkdirSync(join(dir, "channel-insights", "ch_old.json"), {
			recursive: true,
		});
		const answer = await publisher.disconnect("ch_old");
		expect(answer.skipped).toEqual(["insights"]);
		expect(answer.preserved?.records).toBe(2);
		expect((await keptOf(dir)).insights).toBeNull();
		expect(existsSync(join(dir, "channel-insights", "ch_old.json"))).toBe(true);
	});

	test("a channel with no account id and an insights file the disk will not give: the file stays and is named, the rest is deleted as before", async () => {
		const { publisher, store, dir } = setup();
		const lost = channel("ch_lost", "tiktok", null);
		store.saveChannel(lost);
		fill(store, lost);
		mkdirSync(join(dir, "channel-insights", "ch_lost.json"), {
			recursive: true,
		});
		const answer = await publisher.disconnect("ch_lost");
		expect(answer.skipped).toContain("insights");
		expect(store.records()).toEqual([]);
		expect(existsSync(join(dir, "channel-insights", "ch_lost.json"))).toBe(
			true,
		);
	});

	test("a damaged insights file of the new channel is replaced when the kept one comes back", async () => {
		const { publisher, store, dir } = setup();
		const old = channel("ch_old", "tiktok", "acct-tt");
		store.saveChannel(old);
		store.updateChannelInsights("ch_old", () =>
			insightsOf("ch_old", "tiktok", ago(1)),
		);
		await publisher.disconnect("ch_old");
		const fresh = channel("ch_new", "tiktok", "acct-tt");
		store.saveChannel(fresh);
		mkdirSync(join(dir, "channel-insights"), { recursive: true });
		writeFileSync(join(dir, "channel-insights", "ch_new.json"), "{ not json");
		store.attachPreserved(fresh, NOW);
		expect(store.channelInsights("ch_new")?.channel.traffic).toBeDefined();
	});
});

// 65538df27: successful reconnect adopts the worker's finished record when its old channel disappeared, without touching another live channel's row.
test("late records and live record-id collisions remain owned by the right channel on each platform", async () => {
	for (const platform of ["youtube", "instagram", "tiktok"] as const)
		for (const ownerStillLive of [false, true]) {
			const { store, publisher } = setup();
			const old = channel("old", platform, "fixture-account");
			const other = channel("other", platform, "separate-account");
			store.saveChannel(old);
			store.saveChannel(other);
			store.saveRecord(
				record("late", old.id, platform, { status: "uploading" }),
			);
			await publisher.disconnect(old.id);
			const owner = ownerStillLive ? other : old;
			store.saveRecord(
				record("late", owner.id, platform, {
					title: "Latest title",
					status: "complete",
				}),
			);
			store.saveSnapshot(snap("late", platform, ago(1), 42));
			const next = channel("reconnected", platform, "fixture-account");
			store.saveChannel(next);
			store.attachPreserved(next, NOW);
			expect(store.records()).toHaveLength(1);
			expect(store.records()[0]).toMatchObject({
				channelId: ownerStillLive ? other.id : next.id,
				title: "Latest title",
				status: "complete",
			});
			expect(store.snapshots("late").map((s) => s.values.views)).toEqual([42]);
		}
});

// 65538df27: when contents are unavailable, each service's file age determines whether its preservation period passed.
test("expired unreadable preservation files follow each service's deadline across the boundary", () => {
	const { dir, store } = setup();
	const kept = join(dir, "preserved");
	mkdirSync(kept, { recursive: true });
	const entries: { file: string; keep: boolean }[] = [];
	for (const [platform, days] of [
		["youtube", 7],
		["tiktok", 30],
		["instagram", 30],
	] as const) {
		for (const offset of [-3600, -5, 5, 3600]) {
			const file = join(kept, `${platform}-${entries.length}.json`);
			writeFileSync(file, "{");
			const at = new Date(NOW - days * DAY - offset * 1000);
			utimesSync(file, at, at);
			entries.push({ file, keep: offset < 0 });
		}
	}
	store.expirePreserved(NOW);
	for (const { file, keep } of entries) expect(existsSync(file)).toBe(keep);
});

// 31281d908: a missing, damaged or unreadable insights file has a distinct disconnect result, with or without an account to preserve.
test("disconnect preserves the readable records and reports the exact disposition of the insights file", async () => {
	for (const platform of ["youtube", "instagram", "tiktok"] as const)
		for (const account of ["fixture", null])
			for (const kind of ["missing", "damaged", "unreadable"] as const) {
				const { dir, store, publisher } = setup();
				const ch = channel("fixture", platform, account);
				store.saveChannel(ch);
				store.saveRecord(record("one", ch.id, platform));
				const folder = join(dir, "channel-insights"),
					file = join(folder, `${ch.id}.json`);
				mkdirSync(folder, { recursive: true });
				if (kind === "unreadable") mkdirSync(file);
				if (kind === "damaged") writeFileSync(file, "{");
				const result = await publisher.disconnect(ch.id);
				expect(store.channel(ch.id)).toBeUndefined();
				expect(result.skipped ?? []).toEqual(
					kind === "unreadable" || (account && kind === "damaged")
						? ["insights"]
						: [],
				);
				expect(existsSync(file)).toBe(kind === "unreadable");
				expect(result.preserved?.records).toBe(account ? 1 : undefined);
			}
});
