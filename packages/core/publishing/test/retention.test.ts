// Stored data a disconnect removes from the readers' reach, the delete itself (`removeChannelData`, which `preserveChannelData`
// calls after it has written the preserved file, #1769; preserve.test.ts holds the preserving) and the 30-day rule for YouTube
// data (#1233, YouTube API policy III.D.2.c.i, III.E.4.c).
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryVault, Publisher } from "../index.ts";
import { PublishingStore } from "../store.ts";
import type { MetricSnapshot, Platform, PublishRecord } from "../types.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const NOW = Date.parse("2026-12-01T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function setup() {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-retention-"));
	dirs.push(dir);
	const publisher = new Publisher({
		dir: join(dir, "publishing"),
		vault: new MemoryVault(),
		env: { FISHCUT_API_FAKE_ONLY: "1" } as NodeJS.ProcessEnv,
	});
	const { store } = publisher;
	for (const [id, platform] of [
		["yt", "youtube"],
		["yt2", "youtube"],
		["ig", "instagram"],
	] as const)
		store.saveChannel({
			id,
			platform,
			name: id,
			account: { id: `acct-${id}`, title: id },
			createdAt: ago(60),
		});
	return { dir, publisher, store };
}

const record = (
	id: string,
	channelId: string,
	platform: Platform,
): PublishRecord => ({
	id,
	project: "/p",
	channelId,
	platform,
	filename: "a.mp4",
	sha256: `sha-${id}`,
	bytes: 1,
	title: "t",
	privacy: "public",
	status: "complete",
	postId: `post-${id}`,
	approval: "a",
	createdAt: ago(1),
});
const snap = (recordId: string, fetchedAt: string): MetricSnapshot => ({
	recordId,
	platform: "youtube",
	fetchedAt,
	values: { views: 1 },
	gaps: [],
});

describe("disconnect leaves the channel's stored data where no reader looks (preserve.test.ts: it is kept elsewhere)", () => {
	test("records, metrics, claims and analysis of that channel are gone; other channels keep theirs", async () => {
		const { publisher, store, dir } = setup();
		for (const [id, ch, pl] of [
			["r-yt", "yt", "youtube"],
			["r-yt2", "yt2", "youtube"],
			["r-ig", "ig", "instagram"],
		] as const) {
			store.saveRecord(record(id, ch, pl));
			store.saveSnapshot(snap(id, ago(1)));
			store.claim(ch, `sha-${id}`);
		}
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(10),
			channels: [
				{ channelId: "yt", videos: [], stats: [], errors: [] },
				{ channelId: "yt2", videos: [], stats: [], errors: [] },
			],
			unmapped: [],
		});
		await publisher.disconnect("yt");
		const pub = join(dir, "publishing");
		expect(existsSync(join(pub, "records", "r-yt.json"))).toBe(false);
		expect(existsSync(join(pub, "metrics", "r-yt.json"))).toBe(false);
		expect(existsSync(join(pub, "claims", "yt-sha-r-yt"))).toBe(false);
		expect(store.channelAnalysis()?.channels.map((c) => c.channelId)).toEqual([
			"yt2",
		]);
		expect(
			store
				.records()
				.map((r) => r.id)
				.sort(),
		).toEqual(["r-ig", "r-yt2"]);
		expect(Object.keys(store.allSnapshots()).sort()).toEqual(["r-ig", "r-yt2"]);
		expect(existsSync(join(pub, "claims", "ig-sha-r-ig"))).toBe(true);
	});
});

describe("the 30-day rule", () => {
	test("YouTube metrics older than 30 days are deleted, younger ones and other platforms stay", () => {
		const { publisher, store } = setup();
		store.saveRecord(record("r-yt", "yt", "youtube"));
		store.saveRecord(record("r-old", "yt2", "youtube"));
		store.saveRecord(record("r-ig", "ig", "instagram"));
		store.saveSnapshot(snap("r-yt", ago(31)));
		store.saveSnapshot(snap("r-yt", ago(29)));
		store.saveSnapshot(snap("r-old", ago(45)));
		store.saveSnapshot(snap("r-ig", ago(90)));
		publisher.expireStoredData(NOW);
		expect(store.snapshots("r-yt").map((s) => s.fetchedAt)).toEqual([ago(29)]);
		expect(store.snapshots("r-old")).toEqual([]);
		expect(store.snapshots("r-ig")).toHaveLength(1);
		expect(store.records()).toHaveLength(3);
	});

	test("imported YouTube analysis: old observations, stats and videos go, young ones and other platforms stay", () => {
		const { publisher, store } = setup();
		const video = (id: string, platform: Platform, seenAt: string) => ({
			id,
			platform,
			videoId: id,
			channelId: "x",
			title: "t",
			publishedAt: ago(100),
			seenAt,
			observations: [snap(id, ago(40)), snap(id, ago(5))],
			retention: [{ fetchedAt: ago(40), points: [] }],
		});
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(40),
			channels: [
				{
					channelId: "yt",
					videos: [
						video("old", "youtube", ago(40)),
						video("new", "youtube", ago(3)),
					],
					stats: [
						{ fetchedAt: ago(40), followers: 1 },
						{ fetchedAt: ago(2), followers: 2 },
					],
					errors: [{ scope: "s", reason: "r" }],
				},
				{
					channelId: "ig",
					videos: [video("ig1", "instagram", ago(90))],
					stats: [{ fetchedAt: ago(90), followers: 9 }],
					errors: [],
				},
			],
			unmapped: [],
		});
		publisher.expireStoredData(NOW);
		const [yt, ig] = store.channelAnalysis()?.channels ?? [];
		expect(yt?.videos.map((v) => v.id)).toEqual(["new"]);
		expect(yt?.videos[0]?.observations).toHaveLength(1);
		expect(yt?.videos[0]?.retention).toHaveLength(0);
		expect(yt?.stats).toEqual([{ fetchedAt: ago(2), followers: 2 }]);
		expect(yt?.errors).toHaveLength(1);
		expect(ig?.videos[0]?.observations).toHaveLength(2);
		expect(ig?.stats).toHaveLength(1);
	});

	test("YouTube data of a channel that is no longer connected (removed before this rule) is deleted", () => {
		const { publisher, store } = setup();
		store.saveRecord(record("r-gone", "gone", "youtube"));
		store.saveSnapshot(snap("r-gone", ago(1)));
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(1),
			channels: [{ channelId: "gone", videos: [], stats: [], errors: [] }],
			unmapped: [],
		});
		publisher.expireStoredData(NOW);
		expect(store.records()).toEqual([]);
		expect(store.allSnapshots()).toEqual({});
		expect(store.channelAnalysis()?.channels).toEqual([]);
	});

	test("an expire with nothing old does not rewrite the analysis file", () => {
		const { publisher, store, dir } = setup();
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(1),
			channels: [
				{
					channelId: "yt",
					videos: [],
					stats: [{ fetchedAt: ago(2), followers: 1 }],
					errors: [],
				},
			],
			unmapped: [],
		});
		const file = join(dir, "publishing", "channel-analysis.json");
		const old = new Date(NOW - 5 * DAY);
		utimesSync(file, old, old);
		publisher.expireStoredData(NOW);
		publisher.expireStoredData(NOW);
		expect(statSync(file).mtimeMs).toBe(old.getTime());
		// and one with something old does rewrite it
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(1),
			channels: [
				{
					channelId: "yt",
					videos: [],
					stats: [{ fetchedAt: ago(40), followers: 1 }],
					errors: [],
				},
			],
			unmapped: [],
		});
		utimesSync(file, old, old);
		publisher.expireStoredData(NOW);
		expect(statSync(file).mtimeMs).not.toBe(old.getTime());
		expect(store.channelAnalysis()?.channels[0]?.stats).toEqual([]);
	});

	test("a mixed channel: Instagram and TikTok videos keep old observations and retention, YouTube ones are cut", () => {
		const { publisher, store } = setup();
		const video = (id: string, platform: Platform) => ({
			id,
			platform,
			videoId: id,
			channelId: "yt",
			title: "t",
			publishedAt: ago(100),
			seenAt: ago(2),
			observations: [snap(id, ago(40)), snap(id, ago(5))],
			retention: [
				{ fetchedAt: ago(40), points: [] },
				{ fetchedAt: ago(5), points: [] },
			],
		});
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(1),
			channels: [
				{
					channelId: "yt",
					videos: [
						video("y", "youtube"),
						video("i", "instagram"),
						video("t", "tiktok"),
					],
					stats: [],
					errors: [],
				},
			],
			unmapped: [],
		});
		publisher.expireStoredData(NOW);
		const videos = store.channelAnalysis()?.channels[0]?.videos ?? [];
		const by = (id: string) => videos.find((v) => v.id === id);
		expect(by("y")?.observations).toHaveLength(1);
		expect(by("y")?.retention).toHaveLength(1);
		for (const id of ["i", "t"]) {
			expect(by(id)?.observations).toHaveLength(2);
			expect(by(id)?.retention).toHaveLength(2);
		}
	});

	// a8339c344, b7c6a419d, 595407192 (#1233): the cutoff applies only to YouTube; repeating a sweep preserves the file.
	test("a mixed catalog keeps exactly the eligible observations across retention sweeps", () => {
		const { publisher, store, dir } = setup();
		const ages = [0, 1, 29, 30, 30 + 1 / DAY, 31, 61];
		const platforms = ["youtube", "tiktok", "instagram"] as const;
		const videos = platforms.map((platform) => ({
			id: platform,
			videoId: platform,
			channelId: "yt",
			platform,
			title: "clip",
			publishedAt: ago(90),
			seenAt: ago(0),
			observations: ages.map((age) => ({
				...snap(platform, ago(age)),
				platform,
			})),
			retention: ages.map((age) => ({ fetchedAt: ago(age), points: [] })),
		}));
		store.saveChannelAnalysis({
			version: 1,
			importedAt: ago(0),
			channels: [{ channelId: "yt", videos, stats: [], errors: [] }],
			unmapped: [],
		});
		publisher.expireStoredData(NOW);
		const file = join(dir, "publishing", "channel-analysis.json");
		const stamp = new Date(NOW - DAY);
		utimesSync(file, stamp, stamp);
		for (let i = 0; i < 3; i++) {
			publisher.expireStoredData(NOW);
			for (const platform of platforms) {
				const wanted = ages
					.filter((age) => platform !== "youtube" || age <= 30)
					.map(ago);
				const row = store
					.channelAnalysis()
					?.channels[0]?.videos.find((v) => v.platform === platform);
				expect(
					row?.observations.map((v) => v.fetchedAt),
					platform,
				).toEqual(wanted);
				expect(
					row?.retention.map((v) => v.fetchedAt),
					platform,
				).toEqual(wanted);
			}
			expect(statSync(file).mtimeMs).toBe(stamp.getTime());
		}
	});
	test("a snapshot younger than the cutoff next to old ones survives the metrics rewrite", () => {
		const { publisher, store } = setup();
		store.saveRecord(record("r", "yt", "youtube"));
		store.saveSnapshot(snap("r", ago(40)));
		publisher.expireStoredData(NOW);
		store.saveSnapshot(snap("r", ago(0.5)));
		store.saveSnapshot(snap("r", ago(35)));
		publisher.expireStoredData(NOW);
		expect(store.snapshots("r").map((s) => s.fetchedAt)).toEqual([ago(0.5)]);
	});
	// 595407192 (#1233): an independent writer between the expiry check and rewrite must keep its new snapshots.
	test("an intervening metrics write survives whether zero, one or several fresh readings preceded it", () => {
		for (const count of [0, 1, 3]) {
			const { publisher, store } = setup();
			const writer = new PublishingStore(store.dir);
			store.saveRecord(record("live", "yt", "youtube"));
			store.saveSnapshot(snap("live", ago(31)));
			for (let i = 0; i < count; i++)
				store.saveSnapshot(snap("live", ago(5 + i)));
			const oldRead = store.snapshots.bind(store);
			let wrote = false;
			const hook = spyOn(store, "snapshots").mockImplementation((id) => {
				const answer = oldRead(id);
				if (!wrote && id === "live") {
					wrote = true;
					writer.saveSnapshot(snap(id, ago(1)));
				}
				return answer;
			});
			try {
				publisher.expireStoredData(NOW);
			} finally {
				hook.mockRestore();
			}
			expect(wrote).toBe(true);
			expect(
				writer
					.snapshots("live")
					.map((s) => s.fetchedAt)
					.sort(),
			).toEqual(
				[...Array.from({ length: count }, (_, i) => ago(5 + i)), ago(1)].sort(),
			);
		}
	});
});
