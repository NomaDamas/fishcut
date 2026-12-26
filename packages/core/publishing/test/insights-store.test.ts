// The channel's insights file at the store's edge (#1770): the deep shape check, the file merge a restored channel uses, what
// a disconnect may keep, and the care the expiry takes with files that are bad. Temp data folders only; no service.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Channel,
	type ChannelInsights,
	expireInsights,
	type InsightBlock,
	isChannelInsights,
	mergeInsightFiles,
	PublishingStore,
	preservable,
} from "../index.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-25T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const ago = (days: number) => iso(NOW - days * DAY);

const block = (
	readAt: string,
	rows: (string | number)[][] = [["a", 1]],
	columns = ["k", "n"],
): InsightBlock => ({ readAt, columns, rows });

const file = (
	channelId: string,
	platform: ChannelInsights["platform"],
	channel: Record<string, InsightBlock> = {},
	videos: Record<string, Record<string, InsightBlock>> = {},
): ChannelInsights => ({
	version: 1,
	channelId,
	platform,
	channel,
	videos,
});

const channelOf = (id: string, platform: Channel["platform"]): Channel => ({
	id,
	platform,
	name: id,
	createdAt: ago(60),
});

function setup() {
	const base = mkdtempSync(join(tmpdir(), "fishcut-insights-store-"));
	dirs.push(base);
	const dir = join(base, "publishing");
	const store = new PublishingStore(dir);
	const path = (id: string) => join(dir, "channel-insights", `${id}.json`);
	const put = (id: string, text: string) => {
		mkdirSync(join(dir, "channel-insights"), { recursive: true });
		writeFileSync(path(id), text);
	};
	return { dir, store, path, put };
}

describe("the shape of a file", () => {
	test("every table is checked, so a null where a table or a video should be makes the file damaged", () => {
		const ok = file(
			"c1",
			"youtube",
			{ t: block(ago(1)) },
			{ v: { d: block(ago(1)) } },
		);
		expect(isChannelInsights(ok, "c1")).toBe(true);
		expect(isChannelInsights(ok, "other")).toBe(false);
		const bad = (change: (f: Record<string, unknown>) => void) => {
			const copy = JSON.parse(JSON.stringify(ok)) as Record<string, unknown>;
			change(copy);
			return isChannelInsights(copy, "c1");
		};
		expect(bad((f) => (f.channel = null))).toBe(false);
		expect(bad((f) => (f.channel = { t: null }))).toBe(false);
		expect(bad((f) => (f.videos = { v: null }))).toBe(false);
		expect(bad((f) => (f.videos = { v: { d: null } }))).toBe(false);
		expect(bad((f) => (f.videos = []))).toBe(false);
		expect(
			bad((f) => (f.channel = { t: { readAt: 3, columns: [], rows: [] } })),
		).toBe(false);
		expect(
			bad((f) => (f.channel = { t: { readAt: "x", columns: [], rows: [1] } })),
		).toBe(false);
		expect(bad((f) => (f.channel = { t: { readAt: "x", rows: [] } }))).toBe(
			false,
		);
	});

	test("the expiry of a table that is not one drops it instead of throwing", () => {
		const raw = {
			version: 1,
			channelId: "c1",
			platform: "youtube",
			channel: { gone: null, kept: block(ago(1)) },
			videos: { a: null, b: { x: null }, c: { y: block(ago(2)) } },
		} as unknown as ChannelInsights;
		const cut = expireInsights(raw, ago(30));
		expect(Object.keys(cut?.channel ?? {})).toEqual(["kept"]);
		expect(Object.keys(cut?.videos ?? {})).toEqual(["c"]);
	});
});

describe("what a disconnect may keep", () => {
	test("comment blocks are taken out, a post with no block left goes, and a file with nothing left is nothing", () => {
		const f = file(
			"ig",
			"instagram",
			{ reach_follow_type: block(ago(1)) },
			{
				p1: { comments: block(ago(1)), insights_x: block(ago(1)) },
				p2: { comments: block(ago(1)) },
			},
		);
		const kept = preservable(f);
		expect(Object.keys(kept?.videos ?? {})).toEqual(["p1"]);
		expect(Object.keys(kept?.videos.p1 ?? {})).toEqual(["insights_x"]);
		expect(Object.keys(kept?.channel ?? {})).toEqual(["reach_follow_type"]);
		expect(
			preservable(
				file("ig", "instagram", {}, { p: { comments: block(ago(1)) } }),
			),
		).toBeUndefined();
		// nothing taken out: the same object
		const clean = file("ig", "instagram", { t: block(ago(1)) });
		expect(preservable(clean)).toBe(clean);
		expect(preservable(undefined)).toBeUndefined();
	});
});

describe("two files of one account as one", () => {
	test("the later reading of a table wins, a tie keeps the file that was there, and the result belongs to the new channel", () => {
		const there = file(
			"new",
			"youtube",
			{ t: block(ago(1), [["there", 1]]), both: block(ago(5), [["old", 1]]) },
			{ v: { d: block(ago(3), [["there", 1]]) } },
		);
		const saved = file(
			"old",
			"youtube",
			{
				t: block(ago(1), [["saved", 2]]),
				both: block(ago(2), [["fresh", 2]]),
				onlySaved: block(ago(2)),
			},
			{ v: { d: block(ago(9), [["older", 9]]) }, w: { d: block(ago(2)) } },
		);
		const merged = mergeInsightFiles(there, saved, "new", "youtube");
		expect(merged.channelId).toBe("new");
		expect(merged.channel.t?.rows).toEqual([["there", 1]]);
		expect(merged.channel.both?.rows).toEqual([["fresh", 2]]);
		expect(Object.keys(merged.channel).sort()).toEqual([
			"both",
			"onlySaved",
			"t",
		]);
		expect(merged.videos.v?.d?.rows).toEqual([["there", 1]]);
		expect(Object.keys(merged.videos).sort()).toEqual(["v", "w"]);
		// the same file merged in again changes nothing
		expect(mergeInsightFiles(merged, saved, "new", "youtube")).toEqual(merged);
		// with nothing there, the saved file comes under the new id
		expect(
			mergeInsightFiles(undefined, saved, "new", "youtube").channelId,
		).toBe("new");
	});

	test("the rows of an appended block are added up once each, in the order of their windows", () => {
		const row = (since: string, n: number) => [since, `${since}x`, n];
		const cols = ["since", "until", "reach"];
		const there = file("new", "instagram", {
			reach_follow_type: block(
				ago(1),
				[row("2026-11-20", 1), row("2026-11-22", 2)],
				cols,
			),
		});
		const saved = file("old", "instagram", {
			reach_follow_type: block(
				ago(3),
				[row("2026-11-18", 9), row("2026-11-20", 1)],
				cols,
			),
		});
		const merged = mergeInsightFiles(there, saved, "new", "instagram");
		expect(merged.channel.reach_follow_type?.rows.map((r) => r[0])).toEqual([
			"2026-11-18",
			"2026-11-20",
			"2026-11-22",
		]);
		// the table's own times are the later reading's
		expect(merged.channel.reach_follow_type?.readAt).toBe(ago(1));
		expect(mergeInsightFiles(merged, saved, "new", "instagram")).toEqual(
			merged,
		);
	});
});

describe("the files of a store", () => {
	test("a file with a null table is damaged: it is not read, and the expiry deletes it, whatever the platform, and leaves the others", () => {
		const { store, path, put } = setup();
		for (const id of ["yt", "ig", "yt2"])
			store.saveChannel(channelOf(id, id === "ig" ? "instagram" : "youtube"));
		put(
			"yt",
			JSON.stringify({ ...file("yt", "youtube"), channel: { t: null } }),
		);
		put("ig", "{ not json");
		put("yt2", JSON.stringify(file("yt2", "youtube", { t: block(ago(1)) })));
		expect(() => store.channelInsights("yt")).toThrow();
		expect(() => store.channelInsights("ig")).toThrow();
		expect(() => store.expireYouTubeData(NOW)).not.toThrow();
		expect(existsSync(path("yt"))).toBe(false);
		expect(existsSync(path("ig"))).toBe(false);
		expect(store.channelInsights("yt2")?.channel.t).toBeDefined();
	});

	test("a file the disk will not give is left alone (that is not damage)", () => {
		const { store, dir, path } = setup();
		store.saveChannel(channelOf("yt", "youtube"));
		// a folder where the file should be: reading it fails with something other than "missing"
		mkdirSync(path("yt"), { recursive: true });
		expect(existsSync(dir)).toBe(true);
		expect(() => store.expireYouTubeData(NOW)).not.toThrow();
		expect(existsSync(path("yt"))).toBe(true);
	});

	test("one bad file does not stop the cut of the next, and the cut of the records runs first even when it fails", () => {
		const { store, dir, path, put } = setup();
		store.saveChannel(channelOf("a", "youtube"));
		store.saveChannel(channelOf("b", "youtube"));
		put("a", "{ not json");
		put(
			"b",
			JSON.stringify(
				file("b", "youtube", { old: block(ago(40)), fresh: block(ago(1)) }),
			),
		);
		// a damaged record file makes the cut of the records throw (as before this change); the insights are cut anyway
		mkdirSync(join(dir, "records"), { recursive: true });
		writeFileSync(join(dir, "records", "bad.json"), "{ not json");
		try {
			store.expireYouTubeData(NOW);
		} catch {
			// the records' own failure is not what this test is about
		}
		expect(existsSync(path("a"))).toBe(false);
		expect(Object.keys(store.channelInsights("b")?.channel ?? {})).toEqual([
			"fresh",
		]);
	});

	test("the leftover of an interrupted write is deleted after a minute, not before", () => {
		const { store, dir, put } = setup();
		put("x", "");
		const tmp = (name: string, secondsOld: number) => {
			const p = join(dir, "channel-insights", name);
			writeFileSync(p, "{}");
			const at = new Date(NOW - secondsOld * 1000);
			utimesSync(p, at, at);
			return p;
		};
		const young = tmp("yt.1.abc.tmp", 10);
		const old = tmp("yt.2.def.tmp", 120);
		store.expireYouTubeData(NOW);
		expect(existsSync(young)).toBe(true);
		expect(existsSync(old)).toBe(false);
	});

	test("a state that cannot be read leaves the YouTube files of unknown channels alone, but still deletes a damaged one", () => {
		const { dir, store, path, put } = setup();
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "state.json"), "{ not json");
		put("ok", JSON.stringify(file("ok", "youtube", { t: block(ago(1)) })));
		put("bad", "{ not json");
		expect(() => store.expireYouTubeInsights(NOW)).not.toThrow();
		expect(existsSync(path("ok"))).toBe(true);
		expect(existsSync(path("bad"))).toBe(false);
		expect(readFileSync(path("ok"), "utf8")).toContain('"channelId":"ok"');
	});
});
