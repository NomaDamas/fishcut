// Reference datasets (glossary 레퍼런스 데이터셋, #2215): the manifest and row checks, the link and id rules, the query with
// its facets, and the candidate record of a row. Synthetic rows only (packages/core/test/fixtures/reference-dataset.ts).
import { describe, expect, test } from "bun:test";
import {
	fillerRows,
	SYNTHETIC_COLLECTED_AT,
	suspiciousRows,
	syntheticManifest,
	syntheticRows,
} from "../test/fixtures/reference-dataset.ts";
import {
	buildDatasetIndex,
	checkedDatasetUrl,
	DATASET_HOSTS,
	DATASET_PLATFORMS,
	DatasetError,
	type DatasetRow,
	datasetPicture,
	datasetRowCandidate,
	datasetSaveable,
	parseDatasetManifest,
	parseDatasetQuery,
	parseDatasetRow,
	queryDataset,
	stepTerm,
} from "./dataset.ts";

const manifest = parseDatasetManifest(syntheticManifest());
function row(raw: Record<string, unknown>): DatasetRow {
	const parsed = parseDatasetRow(raw);
	if (!parsed.ok) throw new Error(`refused: ${parsed.reason}`);
	return parsed.value.row;
}
function code(fn: () => unknown): string {
	try {
		fn();
	} catch (error) {
		return error instanceof DatasetError ? error.code : `other:${error}`;
	}
	return "none";
}
const valid = syntheticRows().map(row);
const index = (extra: Record<string, unknown>[] = []) =>
	buildDatasetIndex(manifest, [...valid, ...extra.map(row)]);
const run = (query: string, from = index()) =>
	queryDataset(from, parseDatasetQuery(new URLSearchParams(query)));
const ids = (query: string, from = index()) =>
	run(query, from).rows.map((r) => r.id);

describe("manifest", () => {
	test("reads a version 1 manifest and keeps the collection time as a timestamp", () => {
		expect(manifest.id).toBe("fixture-set-a");
		expect(manifest.source.collected_at).toBe("2026-12-08T13:50:00.000Z");
		expect(manifest.source.url).toBe("https://source.example/about");
		expect(manifest.limitations).toEqual([
			"본문은 출처가 200자에서 자른 값이다",
		]);
	});
	test("refuses what is not version 1 or cannot be a folder name or has no observation time", () => {
		const bad = (over: Record<string, unknown>) =>
			code(() => parseDatasetManifest(syntheticManifest(over)));
		expect(bad({ schema: "other" })).toBe("bad_manifest");
		expect(bad({ version: 2 })).toBe("bad_manifest");
		for (const id of [
			"../escape",
			"Upper",
			"a/b",
			"",
			".hidden",
			"x".repeat(65),
		])
			expect(bad({ id })).toBe("bad_manifest");
		expect(bad({ name: "  " })).toBe("bad_manifest");
		expect(bad({ source: { name: "S" } })).toBe("bad_manifest");
		expect(bad({ source: { name: "S", collected_at: "yesterday" } })).toBe(
			"bad_manifest",
		);
		expect(
			bad({
				source: {
					name: "S",
					collected_at: SYNTHETIC_COLLECTED_AT,
					url: "http://x.example",
				},
			}),
		).toBe("bad_manifest");
		expect(bad({ limitations: "one" })).toBe("bad_manifest");
		expect(code(() => parseDatasetManifest("text"))).toBe("bad_manifest");
	});
});

describe("links", () => {
	test("each platform's own hosts over https are kept as the URL parser writes them", () => {
		for (const platform of DATASET_PLATFORMS)
			for (const host of DATASET_HOSTS[platform])
				expect(checkedDatasetUrl(platform, `https://${host}/x`)).toBe(
					`https://${host}/x`,
				);
		expect(
			checkedDatasetUrl(
				"youtube",
				"https://WWW.YouTube.com/watch?v=aaaaaaaaaaa",
			),
		).toBe("https://www.youtube.com/watch?v=aaaaaaaaaaa");
	});
	test("anything else is dropped: http, another host, a look-alike host, user information, a port, a script, spaces, a huge link", () => {
		for (const url of [
			"http://www.tiktok.com/@a/video/1",
			"https://evil.example/@a/video/1",
			"https://www.tiktok.com.evil.example/@a/video/1",
			"https://evil.example/www.tiktok.com/@a/video/1",
			"https://user:pass!@www.tiktok.com/@a/video/1",
			"https://www.tiktok.com:8443/@a/video/1",
			"javascript:alert(1)",
			"data:text/html,<b>x</b>",
			"//www.tiktok.com/@a/video/1",
			"https://www.tiktok.com/@a/video/1 x",
			`https://www.tiktok.com/${"a".repeat(2_001)}`,
			"",
			null,
			42,
		])
			expect(checkedDatasetUrl("tiktok", url)).toBeNull();
		// a host of one platform is not another platform's
		expect(
			checkedDatasetUrl("reddit", "https://www.tiktok.com/@a/video/1"),
		).toBeNull();
	});
});

describe("a row", () => {
	test("keeps its data and loses only what is wrong: the link, an unknown role, an unknown device", () => {
		const [http, other, prefix, script, vocabulary] = suspiciousRows().map(
			(r) => parseDatasetRow(r),
		);
		for (const r of [http, other, prefix, script]) {
			expect(r?.ok).toBe(true);
			if (!r?.ok) continue;
			expect(r.value.row.url).toBeNull();
			expect(r.value.link_dropped).toBe(true);
			// the rest is untouched
			expect(r.value.row.author).toBe("fixture_one");
			expect(r.value.row.metrics.views).toBe(1_000_000);
			expect(r.value.row.reading?.niche).toBe("beauty");
		}
		expect(vocabulary?.ok).toBe(true);
		if (!vocabulary?.ok) return;
		const [beat] = vocabulary.value.row.beats;
		expect(beat?.role).toBeNull();
		expect(beat?.devices).toEqual(["hook"]);
		expect(vocabulary.value.roles_dropped).toBe(1);
		expect(vocabulary.value.devices_dropped).toBe(1);
	});
	test("refuses an id that is not the platform's shape, a platform it does not know, and what is not an object", () => {
		const [, , , , , notNumber, shortVideo, unknown] = suspiciousRows().map(
			(r) => parseDatasetRow(r),
		);
		expect(notNumber).toEqual({ ok: false, reason: "bad_id" });
		expect(shortVideo).toEqual({ ok: false, reason: "bad_id" });
		expect(unknown).toEqual({ ok: false, reason: "bad_platform" });
		expect(parseDatasetRow("text")).toEqual({
			ok: false,
			reason: "not_object",
		});
		expect(parseDatasetRow([])).toEqual({ ok: false, reason: "not_object" });
		const ok = syntheticRows()[0] as Record<string, unknown>;
		// the prefix must be the row's platform; the YouTube id is exactly 11 characters (it builds a picture address)
		expect(parseDatasetRow({ ...ok, platform: "x" }).ok).toBe(false);
		expect(parseDatasetRow({ ...ok, id: "7000000000000000001" }).ok).toBe(
			false,
		);
		expect(
			parseDatasetRow({
				...ok,
				platform: "youtube",
				id: "youtube:aaaaaaaaaaaa",
			}).ok,
		).toBe(false);
		expect(
			parseDatasetRow({ ...ok, platform: "youtube", id: "youtube:aaaaaaaaaa/" })
				.ok,
		).toBe(false);
		expect(
			parseDatasetRow({ ...ok, platform: "reddit", id: "reddit:ABC" }).ok,
		).toBe(false);
	});
	test("a number that is not a count is null, a rank outside 0 to 1 is null, and the text is cleaned", () => {
		const base = syntheticRows()[0] as Record<string, unknown>;
		const kept = row({
			...base,
			metrics: {
				views: -5,
				likes: "10",
				comments: Number.NaN,
				shares: 3.5,
				upvotes: null,
			},
			rank: 1.5,
			published_at: "next week",
			seconds: -1,
			text: "a\u0000b‮c‍d\nline\u0007",
		});
		expect(kept.metrics).toEqual({
			views: null,
			likes: null,
			comments: null,
			shares: 3.5,
			upvotes: null,
			followers: null,
		});
		expect(kept.rank).toBeNull();
		expect(kept.published_at).toBeNull();
		expect(kept.seconds).toBeNull();
		// controls and the bidi override go, the zero-width joiner (emoji sequences) and the newline stay
		expect(kept.text).toBe("abc‍d\nline");
		expect(row({ ...base, text: "가".repeat(20_000) }).text.length).toBe(
			10_000,
		);
	});
	test("parsing a kept row again gives the same row, so the store can check every line it reads", () => {
		for (const raw of [...syntheticRows(), ...suspiciousRows()]) {
			const first = parseDatasetRow(raw);
			if (!first.ok) continue;
			const again = parseDatasetRow(
				JSON.parse(JSON.stringify(first.value.row)),
			);
			expect(again.ok && again.value.row).toEqual(first.value.row);
		}
	});
	test("only a YouTube row has a picture, built from its own id; only a row whose link names its own video can be saved", () => {
		const by = (id: string) => valid.find((r) => r.id === id) as DatasetRow;
		expect(datasetPicture(by("youtube:aaaaaaaaaaa"))).toBe(
			"https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg",
		);
		for (const r of valid.filter((v) => v.platform !== "youtube"))
			expect(datasetPicture(r)).toBeNull();
		expect(datasetSaveable(by("tiktok:7000000000000000001"))).toBe(true);
		expect(datasetSaveable(by("youtube:bbbbbbbbbbb"))).toBe(true);
		expect(datasetSaveable(by("instagram:FixtureAAA1"))).toBe(true);
		// a post link is not a reel; X, Reddit and LinkedIn have no video link to hold
		expect(datasetSaveable(by("instagram:FixtureBBB2"))).toBe(false);
		for (const id of [
			"x:1700000000000000001",
			"reddit:abc123",
			"linkedin:fixture-post-1",
		])
			expect(datasetSaveable(by(id))).toBe(false);
		// a link for another video than the row's own, or no link at all
		const base = syntheticRows()[0] as Record<string, unknown>;
		expect(
			datasetSaveable(
				row({
					...base,
					url: "https://www.tiktok.com/@a/video/7000000000000000099",
				}),
			),
		).toBe(false);
		expect(datasetSaveable(row({ ...base, url: null }))).toBe(false);
	});
	test("the candidate record is an external observation: the source's name, the collection day, the unverified note", () => {
		const record = datasetRowCandidate(manifest, valid[0] as DatasetRow) as {
			url: string;
			title: string;
			creator: string;
			duration_s: number;
			published_at: string;
			metrics: Record<string, unknown>;
			evidence: { source: string; observed_at: string; limitations: string[] };
		};
		expect(record.url).toBe(
			"https://www.tiktok.com/@fixture_one/video/7000000000000000001",
		);
		expect(record.title).toBe("합성 틱톡 글 하나. 화장품 이야기");
		expect(record.creator).toBe("fixture_one");
		expect(record.duration_s).toBe(31);
		expect(record.metrics).toEqual({
			views: 1_000_000,
			likes: 50_000,
			comments: 900,
			observed_at: "2026-12-08T13:50:00.000Z",
		});
		expect(record.evidence.source).toBe(
			"Fixture Source (레퍼런스 데이터셋 fixture-set-a)",
		);
		expect(record.evidence.observed_at).toBe("2026-12-08T13:50:00.000Z");
		expect(record.evidence.limitations).toEqual([
			"Fishcut이 확인하지 않은 값",
			"본문은 출처가 200자에서 자른 값이다",
		]);
		// the source's reading is not copied in: it stays the source's, on the dataset's own screen
		expect(JSON.stringify(record)).not.toContain("질문이라");
		// no number, no metrics: the evidence alone
		const none = datasetRowCandidate(
			manifest,
			row({ ...(syntheticRows()[0] as Record<string, unknown>), metrics: {} }),
		) as { metrics?: unknown };
		expect(none.metrics).toBeUndefined();
		expect(
			code(() =>
				datasetRowCandidate(
					manifest,
					valid.find((r) => r.platform === "x") as DatasetRow,
				),
			),
		).toBe("not_saveable");
	});
});

describe("query", () => {
	test("no filter: every row, the source's rank first, a row without a rank last, ties by id", () => {
		const page = run("limit=100");
		expect(page.total).toBe(valid.length);
		expect(page.rows.map((r) => r.id).slice(0, 3)).toEqual([
			"tiktok:7000000000000000001",
			"youtube:aaaaaaaaaaa",
			"tiktok:7000000000000000002",
		]);
		expect(page.rows.at(-1)?.id).toBe("instagram:FixtureBBB2");
	});
	test("platform, niche, hook, role and device each narrow the rows", () => {
		expect(ids("platform=youtube")).toEqual([
			"youtube:aaaaaaaaaaa",
			"youtube:bbbbbbbbbbb",
		]);
		expect(ids("niche=beauty")).toEqual([
			"tiktok:7000000000000000001",
			"instagram:FixtureAAA1",
		]);
		expect(ids("hook=question")).toEqual([
			"tiktok:7000000000000000002",
			"youtube:bbbbbbbbbbb",
			"reddit:abc123",
		]);
		expect(ids("role=cta")).toEqual(["tiktok:7000000000000000001"]);
		expect(ids("device=twist")).toEqual(["youtube:aaaaaaaaaaa"]);
		expect(ids("platform=tiktok&hook=question")).toEqual([
			"tiktok:7000000000000000002",
		]);
		expect(ids("platform=tiktok&niche=tech")).toEqual([]);
	});
	test("text search needs every word, ignores case, and looks at the text, author, community, topics and the source's why", () => {
		expect(ids("q=화장품")).toEqual([
			"tiktok:7000000000000000001",
			"instagram:FixtureAAA1",
		]);
		expect(ids("q=화장품 릴스")).toEqual(["instagram:FixtureAAA1"]);
		expect(ids("q=FIXTURE_ONE")).toEqual(["tiktok:7000000000000000001"]);
		expect(ids("q=r/fixture")).toEqual(["reddit:abc123"]);
		expect(ids("q=routine")).toEqual(["tiktok:7000000000000000001"]);
		expect(ids("q=반전")).toEqual(["youtube:aaaaaaaaaaa"]);
		expect(ids("q=없는말")).toEqual([]);
	});
	test("the period counts whole days back from the day the numbers were observed, not from today", () => {
		// observed 2026-12-08: a week back starts on 2026-12-01 (that day is in), 2026-11-30 is out
		expect(ids("period=week")).toEqual([
			"tiktok:7000000000000000001",
			"instagram:FixtureAAA1",
			"x:1700000000000000001",
			"linkedin:fixture-post-1",
		]);
		const month = ids("period=month&limit=100");
		expect(month).toContain("reddit:abc123");
		expect(month).toContain("youtube:aaaaaaaaaaa");
		expect(month).not.toContain("youtube:bbbbbbbbbbb");
		// a row with no date is in no period, a row of 2025 is out of a year
		const year = ids("period=year&limit=100");
		expect(year).not.toContain("instagram:FixtureBBB2");
		expect(year).not.toContain("youtube:bbbbbbbbbbb");
		expect(year).toContain("tiktok:7000000000000000002");
		expect(ids("period=all&limit=100")).toContain("instagram:FixtureBBB2");
		// a post dated after the observation day is in no window
		const late = row({
			...(syntheticRows()[0] as Record<string, unknown>),
			id: "tiktok:7400000000000000001",
			published_at: "2026-12-09",
		});
		expect(
			ids("period=week&limit=100", buildDatasetIndex(manifest, [late])),
		).toEqual([]);
	});
	test("sorts by views, by likes or upvotes, and by date, a missing value last", () => {
		expect(ids("sort=views&limit=100")).toEqual([
			"youtube:aaaaaaaaaaa",
			"tiktok:7000000000000000001",
			"tiktok:7000000000000000002",
			"instagram:FixtureAAA1",
			"x:1700000000000000001",
			"youtube:bbbbbbbbbbb",
			// no views: last, by id
			"instagram:FixtureBBB2",
			"linkedin:fixture-post-1",
			"reddit:abc123",
		]);
		// upvotes count as likes: the Reddit row (6,000) is above the X row (4,000)
		expect(ids("sort=likes&limit=100")).toEqual([
			"youtube:aaaaaaaaaaa",
			"tiktok:7000000000000000001",
			"tiktok:7000000000000000002",
			"instagram:FixtureAAA1",
			"reddit:abc123",
			"x:1700000000000000001",
			"youtube:bbbbbbbbbbb",
			"linkedin:fixture-post-1",
			"instagram:FixtureBBB2",
		]);
		expect(ids("sort=published&limit=100")).toEqual([
			"linkedin:fixture-post-1",
			"instagram:FixtureAAA1",
			"x:1700000000000000001",
			"tiktok:7000000000000000001",
			"youtube:aaaaaaaaaaa",
			"reddit:abc123",
			"tiktok:7000000000000000002",
			"youtube:bbbbbbbbbbb",
			// no date: last
			"instagram:FixtureBBB2",
		]);
	});
	test("a page is a slice of the same order: offsets and limits tile the whole result without a gap or a repeat", () => {
		const from = index(fillerRows(40));
		const whole = ids("sort=views&limit=100", from);
		expect(whole.length).toBe(valid.length + 40);
		const tiles = [0, 7, 14, 21, 28, 35, 42, 49].flatMap((offset) =>
			ids(`sort=views&limit=7&offset=${offset}`, from),
		);
		expect(tiles).toEqual(whole);
		expect(run("limit=5&offset=100", from).rows).toEqual([]);
		expect(run("limit=5&offset=100", from).total).toBe(valid.length + 40);
	});
	test("facet counts follow every filter except their own, so a person sees what a change would leave", () => {
		const page = run("platform=tiktok&niche=beauty");
		expect(page.total).toBe(1);
		// platform: counted under niche=beauty only (tiktok 1 and instagram 1), not under platform=tiktok
		expect(page.facets.platform).toEqual([
			{ value: "instagram", count: 1 },
			{ value: "tiktok", count: 1 },
		]);
		// niche: counted under platform=tiktok only
		expect(page.facets.niche).toEqual([
			{ value: "beauty", count: 1 },
			{ value: "finance", count: 1 },
		]);
		// hook, role, device: counted under both filters
		expect(page.facets.hook).toEqual([{ value: "story", count: 1 }]);
		expect(page.facets.role.map((f) => f.value).sort()).toEqual([
			"cta",
			"payload",
			"topic",
		]);
		expect(page.facets.device.map((f) => f.value).sort()).toEqual([
			"hook",
			"loop",
		]);
		// the text search and the period narrow every count and have none of their own
		expect(run("q=화장품").facets.platform).toEqual([
			{ value: "instagram", count: 1 },
			{ value: "tiktok", count: 1 },
		]);
		expect(stepTerm("role", "cta")).toBe("CTA");
		expect(stepTerm("device", "hook")).toBe("훅");
		expect(stepTerm("role", "unknown")).toBe("unknown");
	});
	test("a row of the page is a summary: a short snippet, the source's two labels, the picture and the save flag", () => {
		const tiktok = run("platform=tiktok&limit=1").rows[0];
		expect(tiktok?.snippet).toBe("합성 틱톡 글 하나. 화장품 이야기 둘째 줄");
		expect(tiktok?.hook).toBe("story");
		expect(tiktok?.niche).toBe("beauty");
		expect(tiktok?.beats).toBe(3);
		expect(tiktok?.saveable).toBe(true);
		expect(tiktok?.picture).toBeNull();
		expect(run("platform=youtube&limit=1").rows[0]?.picture).toBe(
			"https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg",
		);
		const long = index([
			{
				...(syntheticRows()[0] as Record<string, unknown>),
				id: "tiktok:7300000000000000001",
				text: "가".repeat(900),
			},
		]);
		expect(run("q=가가가가&limit=1", long).rows[0]?.snippet.length).toBe(241);
	});
	test("a request that names an unknown value is refused, not ignored", () => {
		for (const query of [
			"platform=mastodon",
			"period=decade",
			"sort=random",
			"role=banana",
			"device=bogus",
			"limit=0",
			"limit=101",
			"offset=-1",
			"limit=1.5",
			`q=${"a".repeat(201)}`,
			`niche=${"a".repeat(101)}`,
		])
			expect(code(() => parseDatasetQuery(new URLSearchParams(query)))).toBe(
				"bad_query",
			);
		expect(code(() => parseDatasetQuery({ platform: ["tiktok"] }))).toBe(
			"bad_query",
		);
		expect(
			parseDatasetQuery({ platform: "tiktok", limit: 5, offset: 0 }),
		).toEqual({
			platform: "tiktok",
			period: "all",
			sort: "rank",
			offset: 0,
			limit: 5,
		});
		expect(
			parseDatasetQuery(new URLSearchParams("q=&niche=")).q,
		).toBeUndefined();
	});
});
