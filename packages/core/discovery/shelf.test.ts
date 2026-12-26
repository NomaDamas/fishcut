// 레퍼런스 보관함 (#2827): the pure half. Invented links, names and numbers only.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	buildPublishingMetricsRead,
	type PublishRecord,
} from "../publishing/index.ts";
import type { VideoGroups } from "../publishing/video-groups.ts";
import { type DiscoveryCandidateView, importedCandidate } from "./index.ts";
import {
	filterShelf,
	type ShelfInput,
	type ShelfProject,
	type ShelfReference,
	shelfEntries,
	shelfLink,
	shelfStateOf,
} from "./shelf.ts";

const NOW = Date.parse("2026-06-30T00:00:00Z");
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW - days * DAY).toISOString();
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const linkId = (url: string) => `link:${hash(url).slice(0, 16)}`;

const SHORT = "https://www.youtube.com/shorts/aaaaaaaaaaa";
const SHORT_ID = "youtube:aaaaaaaaaaa";
const REEL = "https://www.instagram.com/reel/Bbbbbbbbbbb/";
const REEL_ID = "instagram:Bbbbbbbbbbb";
const TWEET = "https://x.com/example/status/1000000000000000001";

function saved(
	url: string,
	extra: Partial<DiscoveryCandidateView> = {},
): DiscoveryCandidateView {
	return { ...importedCandidate(url, daysAgo(40)), saved: true, ...extra };
}

/** A project of the folder `folder`; its metrics key is `k-<folder>` unless the test gives the line's. */
function project(
	folder: string,
	references: readonly ShelfReference[],
	extra: Partial<ShelfProject> = {},
): ShelfProject {
	return {
		key: `k-${folder}`,
		id: `id-${folder}`,
		name: `project ${folder}`,
		made_at: daysAgo(30),
		changed_at: NOW - 30 * DAY,
		references,
		...extra,
	};
}

interface Post {
	/** The record's id; its post is `<platform>:p-<id>`. */
	id: string;
	/** The project key, as the daemon names a folder. */
	key: string;
	channel?: "ig" | "yt" | "yt-off";
	title?: string;
	views?: number;
	privacy?: PublishRecord["privacy"];
	days?: number;
}

/** A metrics answer holding these finished posts. "yt-off" is a YouTube channel without its token (#336). */
function metrics(posts: readonly Post[], groups?: VideoGroups) {
	const channels = (["ig", "yt", "yt-off"] as const).map((id) => ({
		id,
		platform: id === "ig" ? ("instagram" as const) : ("youtube" as const),
		name: `channel ${id}`,
		createdAt: daysAgo(100),
		connected: id !== "yt-off",
	}));
	const records: PublishRecord[] = posts.map((p) => ({
		id: p.id,
		// the key stands for the folder: `nameProject` below gives it back
		project: p.key,
		channelId: p.channel ?? "ig",
		platform: (p.channel ?? "ig") === "ig" ? "instagram" : "youtube",
		filename: "x.mp4",
		sha256: p.id,
		bytes: 1,
		title: p.title ?? `post ${p.id}`,
		privacy: p.privacy ?? "public",
		postId: `p-${p.id}`,
		status: "complete",
		approval: "a",
		createdAt: daysAgo(p.days ?? 10),
	}));
	const snapshots = Object.fromEntries(
		posts.map((p) => [
			p.id,
			p.views === undefined
				? []
				: [
						{
							recordId: p.id,
							platform: "instagram" as const,
							fetchedAt: daysAgo(1),
							values: { views: p.views },
							gaps: [],
						},
					],
		]),
	);
	return buildPublishingMetricsRead(
		channels,
		records,
		snapshots,
		null,
		(key) => ({ key }),
		groups,
	);
}

function shelf(
	input: {
		saved?: readonly DiscoveryCandidateView[];
		projects?: readonly ShelfProject[];
		posts?: readonly Post[];
		groups?: VideoGroups;
		published?: readonly string[];
	},
	over: Partial<ShelfInput> = {},
) {
	const posts = input.posts ?? [];
	return shelfEntries({
		saved: input.saved ?? [],
		projects: input.projects ?? [],
		metrics: metrics(posts, input.groups),
		published: new Set(input.published ?? posts.map((p) => p.key)),
		now: NOW,
		hash,
		...over,
	});
}

describe("shelfLink: which link it is", () => {
	test("a video page has the candidate's id, however it is spelled", () => {
		for (const url of [
			SHORT,
			"http://youtube.com/shorts/aaaaaaaaaaa?si=xyz",
			"https://m.youtube.com/shorts/aaaaaaaaaaa/",
		])
			expect(shelfLink(url, hash)).toMatchObject({
				id: SHORT_ID,
				url: SHORT,
				platform: "youtube",
			});
	});

	test("the two hosts of X and the addresses of one post are one link, without tracking values", () => {
		const one = shelfLink(TWEET, hash);
		expect(one).toEqual({
			id: linkId("https://x.com/i/status/1000000000000000001"),
			url: TWEET,
			platform: "x",
		});
		for (const url of [
			"https://twitter.com/example/status/1000000000000000001?s=20&t=abc",
			"https://www.x.com/Example/status/1000000000000000001/photo/1",
			"https://x.com/i/web/status/1000000000000000001#here",
			"https://mobile.twitter.com/i/status/1000000000000000001",
		])
			expect(shelfLink(url, hash)?.id).toBe(one?.id);
	});

	test("an Instagram post is its code under every path, with or without the account", () => {
		const code = "Bbbbbbbbbbb";
		for (const [url, kind] of [
			[`https://www.instagram.com/reel/${code}/`, "reel"],
			[`https://instagram.com/reels/${code}?igsh=abc`, "reel"],
			[`https://www.instagram.com/example.account/reel/${code}/`, "reel"],
			[`https://www.instagram.com/p/${code}/?utm_source=a`, "p"],
			[`https://www.instagram.com/tv/${code}/`, "p"],
			[`https://www.instagram.com/example.account/p/${code}`, "p"],
			// the phone site's name is the same page
			[`https://m.instagram.com/p/${code}/`, "p"],
		] as const)
			expect(shelfLink(url, hash)).toEqual({
				id: `instagram:${code}`,
				url: `https://www.instagram.com/${kind}/${code}/`,
				platform: "instagram",
			});
		// a share link stays none, and a page that is no post stays a link of its own
		expect(
			shelfLink(`https://www.instagram.com/share/p/${code}`, hash),
		).toBeUndefined();
		expect(
			shelfLink("https://www.instagram.com/example.account/", hash)?.id,
		).toStartWith("link:");
	});

	test("other services are named, and their tracking query goes", () => {
		expect(
			shelfLink(
				"https://linkedin.com/posts/example-made-up-7/?utm_source=a",
				hash,
			),
		).toEqual({
			id: linkId("https://www.linkedin.com/posts/example-made-up-7"),
			url: "https://www.linkedin.com/posts/example-made-up-7",
			platform: "linkedin",
		});
		expect(
			shelfLink(
				"https://old.reddit.com/r/example/comments/abc/made_up/?a=1",
				hash,
			),
		).toMatchObject({
			url: "https://www.reddit.com/r/example/comments/abc/made_up",
			platform: "reddit",
		});
		expect(
			shelfLink("https://m.facebook.com/watch/?v=123&mibextid=zz", hash),
		).toMatchObject({
			url: "https://www.facebook.com/watch?v=123",
			platform: "facebook",
		});
		// a page of a video service that is no video stays a link of that service
		expect(shelfLink("https://youtube.com/@example?si=a", hash)).toMatchObject({
			url: "https://www.youtube.com/@example",
			platform: "youtube",
		});
	});

	test("an unknown host keeps the query that may tell the page and loses the tracking values", () => {
		expect(
			shelfLink("https://example.com/watch/?id=7&utm_medium=x&fbclid=y", hash),
		).toEqual({
			id: linkId("https://example.com/watch?id=7"),
			url: "https://example.com/watch?id=7",
			platform: null,
		});
	});

	test("a link it cannot keep is none", () => {
		for (const url of [
			"http://x.com/example/status/1",
			"https://user:pw@example.com/a",
			"https://example.com:8443/a",
			"https://example.com/a b",
			`https://example.com/${"a".repeat(2000)}`,
			"file:///tmp/someone/clip.mp4",
			"/tmp/someone/clip.mp4",
			"",
			7,
			undefined,
			// a share link stands for one share and can tell who shared it
			"https://vm.tiktok.com/abcdefg/",
			"https://www.instagram.com/share/reel/abc",
		])
			expect(shelfLink(url, hash)).toBeUndefined();
	});
});

describe("shelfEntries: the references", () => {
	test("saved candidates alone, newest first, unused, without the folders of their downloads", () => {
		const older = saved(SHORT);
		const newer = saved(REEL, {
			created_at: daysAgo(2),
			saved_at: daysAgo(1),
			title: "a made-up reel",
			creator: "someone",
			user_notes: "first cut at 0.8s",
			downloads: [
				{
					project_dir: "/secret/folder",
					asset_id: "a1",
					linked_at: daysAgo(1),
				},
			],
			preview: { kind: "image", url: "/api/discover/candidates/x/thumbnail" },
		});
		const entries = shelf({ saved: [older, newer] });
		const { downloads: _downloads, ...kept } = newer;
		expect(entries).toEqual([
			{
				id: REEL_ID,
				url: REEL,
				platform: "instagram",
				title: "a made-up reel",
				creator: "someone",
				added_at: daysAgo(1),
				candidate: kept,
				preview: newer.preview,
				made: [],
			},
			{
				id: SHORT_ID,
				url: SHORT,
				platform: "youtube",
				// a link nobody gave a title for has none
				title: null,
				creator: null,
				added_at: daysAgo(40),
				candidate: older,
				made: [],
			},
		]);
		expect(JSON.stringify(entries)).not.toContain("/secret/folder");
	});

	test("a candidate whose video is gone stays with its notes and joins nothing", () => {
		const gone = saved(SHORT, {
			id: "youtube:removed-1",
			url: "",
			title: "gone",
		});
		const entries = shelf({
			saved: [gone],
			projects: [project("a", [{ url: SHORT }])],
		});
		expect(entries.map((e) => [e.id, e.url, e.made.length])).toEqual([
			[SHORT_ID, SHORT, 1],
			["youtube:removed-1", "", 0],
		]);
	});

	test("references under other paths of a saved reel are one entry with the candidate's address", () => {
		const entries = shelf({
			saved: [saved(REEL)],
			projects: [
				project("a", [
					{ url: "https://www.instagram.com/p/Bbbbbbbbbbb/?igsh=x" },
				]),
				project("b", [
					{
						url: "https://www.instagram.com/example.account/reel/Bbbbbbbbbbb/",
					},
				]),
			],
		});
		expect(entries.map((e) => [e.id, e.url, e.made.length])).toEqual([
			[REEL_ID, REEL, 2],
		]);
	});

	test("the references of projects alone: one entry a link, dated by the first project that holds it", () => {
		const entries = shelf({
			projects: [
				project("late", [{ url: TWEET, title: "second words" }], {
					made_at: daysAgo(3),
				}),
				project(
					"early",
					[
						{
							url: "https://twitter.com/example/status/1000000000000000001?s=20",
							title: " first\u202e words\nhere ",
							channel: "a\tname",
						},
						{ url: "not a link" },
					],
					{ made_at: daysAgo(9) },
				),
			],
		});
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			url: TWEET,
			platform: "x",
			title: "first words here",
			creator: "a name",
			added_at: daysAgo(9),
		});
		expect(entries[0]?.candidate).toBeUndefined();
		expect(entries[0]?.made.map((m) => [m.key, m.posted])).toEqual([
			["k-early", false],
			["k-late", false],
		]);
	});

	test("a saved candidate and a project's reference of the same video are one entry", () => {
		const candidate = saved(SHORT, { user_notes: "keep" });
		const entries = shelf({
			saved: [candidate],
			projects: [
				project("a", [
					{
						url: "https://youtube.com/shorts/aaaaaaaaaaa?feature=share",
						title: "the reference's title",
						channel: "the reference's channel",
						preview: { kind: "video", url: "/api/projects/id-a/media/r1" },
					},
				]),
			],
		});
		expect(entries).toEqual([
			{
				id: SHORT_ID,
				url: SHORT,
				platform: "youtube",
				// the candidate has no words of its own, so the reference's stand
				title: "the reference's title",
				creator: "the reference's channel",
				added_at: daysAgo(40),
				candidate,
				preview: { kind: "video", url: "/api/projects/id-a/media/r1" },
				made: [
					{
						key: "k-a",
						project_id: "id-a",
						title: "project a",
						posted: false,
					},
				],
			},
		]);
	});

	test("added: the earlier of the save and the first project's folder, last when neither is known", () => {
		const entries = shelf({
			saved: [saved(SHORT, { saved_at: daysAgo(1) })],
			projects: [
				project("late", [{ url: SHORT }], { made_at: daysAgo(3) }),
				project("early", [{ url: SHORT }], { made_at: daysAgo(8) }),
				project("unknown", [{ url: TWEET }, { url: REEL }], {
					made_at: null,
				}),
				project("known", [{ url: REEL }], { made_at: daysAgo(90) }),
			],
		});
		expect(entries.map((e) => [e.url, e.added_at])).toEqual([
			[SHORT, daysAgo(8)],
			[REEL, daysAgo(90)],
			[TWEET, null],
		]);
	});

	test("the candidate's picture comes before a project's, and the newest changed project's otherwise", () => {
		const picture = (id: string) => ({
			url: SHORT,
			preview: { kind: "video" as const, url: `/api/projects/${id}/media/r` },
		});
		const projects = [
			project("a", [picture("id-a")], { changed_at: NOW - 5 * DAY }),
			project("b", [picture("id-b")], { changed_at: NOW - DAY }),
		];
		expect(shelf({ projects })[0]?.preview?.url).toBe(
			"/api/projects/id-b/media/r",
		);
		// a candidate without a picture of its own takes the same one
		expect(shelf({ projects, saved: [saved(SHORT)] })[0]?.preview?.url).toBe(
			"/api/projects/id-b/media/r",
		);
		const own = { kind: "image" as const, url: "/api/discover/x" };
		expect(
			shelf({ projects, saved: [saved(SHORT, { preview: own })] })[0]?.preview,
		).toEqual(own);
	});
});

describe("shelfEntries: what was made from a reference", () => {
	const ref = [{ url: SHORT }];

	test("several videos of one reference: most viewed first, then unread, then not posted", () => {
		const [entry] = shelf({
			projects: [
				project("few", ref),
				project("none", ref),
				project("unread", ref),
				project("many", ref),
			],
			posts: [
				{ id: "1", key: "k-few", views: 10 },
				{ id: "2", key: "k-unread" },
				{ id: "3", key: "k-many", views: 900, title: "the big one" },
			],
		});
		expect(entry?.made.map((m) => [m.key, m.posted, m.views])).toEqual([
			["k-many", true, 900],
			["k-few", true, 10],
			["k-unread", true, undefined],
			["k-none", false, undefined],
		]);
		expect(entry?.made[0]).toEqual({
			key: "k-many",
			post: "instagram:p-3",
			project_id: "id-many",
			title: "the big one",
			posted: true,
			views: 900,
			tone: "no-usual",
			published_at: daysAgo(10),
		});
		expect(entry?.made[2]).toEqual({
			key: "k-unread",
			post: "instagram:p-2",
			project_id: "id-unread",
			title: "post 2",
			posted: true,
			tone: "unread",
			published_at: daysAgo(10),
		});
		// a video the metrics do not count has no post to pick there
		expect(entry?.made[3]).not.toHaveProperty("tone");
		expect(entry?.made[3]).not.toHaveProperty("post");
	});

	test("with four settled videos the multiple and the tone are the metrics screen's", () => {
		const keys = ["a", "b", "c", "d"];
		const [entry] = shelf({
			projects: keys.map((k) => project(k, ref)),
			posts: keys.map((k, i) => ({
				id: k,
				key: `k-${k}`,
				views: [100, 100, 100, 400][i],
			})),
		});
		expect(entry?.made[0]).toMatchObject({
			key: "k-d",
			multiple: 4,
			tone: "high",
		});
	});

	test("a new edition and its original are one video, with the newest changed open project", () => {
		const [entry] = shelf({
			projects: [
				project("original", ref, {
					key: "k-line",
					changed_at: NOW - 9 * DAY,
				}),
				// the edition dropped the reference: it is still the same video
				project("edition", [], { key: "k-line", changed_at: NOW - DAY }),
			],
			posts: [
				{ id: "1", key: "k-line", views: 10, title: "first" },
				{ id: "2", key: "k-line", views: 30, title: "again" },
			],
		});
		expect(entry?.made).toHaveLength(1);
		expect(entry?.made[0]).toMatchObject({
			key: "k-line",
			post: "instagram:p-1",
			project_id: "id-edition",
			title: "again",
			views: 40,
		});
	});

	test("language versions are videos of their own", () => {
		const [entry] = shelf({
			projects: [project("ko", ref), project("en", ref)],
			posts: [
				{ id: "1", key: "k-ko", views: 5, title: "지어낸 제목" },
				{ id: "2", key: "k-en", views: 7, title: "a made-up title" },
			],
		});
		expect(entry?.made.map((m) => m.key)).toEqual(["k-en", "k-ko"]);
	});

	test("one title over two projects is one video, named by the project that holds the reference", () => {
		const entries = shelf({
			projects: [project("a", [{ url: SHORT }]), project("b", [{ url: REEL }])],
			posts: [
				{ id: "1", key: "k-a", views: 50, title: "same words" },
				{ id: "2", key: "k-b", views: 5, title: "same words" },
			],
		});
		expect(
			Object.fromEntries(
				entries.map((e) => [e.id, e.made.map((m) => [m.key, m.views])]),
			),
		).toEqual({ [SHORT_ID]: [["k-a", 55]], [REEL_ID]: [["k-b", 55]] });
	});

	test("a post a person took apart is a video of its own, under the same key", () => {
		const [entry] = shelf({
			projects: [project("a", ref)],
			posts: [
				{ id: "1", key: "k-a", views: 50, title: "whole" },
				{ id: "2", key: "k-a", views: 5, title: "other" },
			],
			groups: { apart: ["instagram:p-2"], joined: [] },
		});
		expect(entry?.made.map((m) => [m.key, m.post, m.title, m.views])).toEqual([
			["k-a", "instagram:p-1", "whole", 50],
			["k-a", "instagram:p-2", "other", 5],
		]);
	});

	test("a video with only private or unlisted posts is posted and has no numbers", () => {
		const [entry] = shelf({
			projects: [project("a", ref)],
			posts: [
				{ id: "1", key: "k-a", views: 3, privacy: "private", title: "hidden" },
			],
			// even if no record says so, a post in the metrics does
			published: [],
		});
		expect(entry?.made).toEqual([
			{ key: "k-a", project_id: "id-a", title: "hidden", posted: true },
		]);
	});

	test("a video only on a channel whose numbers are withheld is posted and shows nothing of the service", () => {
		const [entry] = shelf({
			projects: [project("a", ref)],
			posts: [
				{ id: "1", key: "k-a", views: 3, channel: "yt-off", title: "withheld" },
			],
		});
		expect(entry?.made).toEqual([
			{ key: "k-a", project_id: "id-a", title: "project a", posted: true },
		]);
	});

	test("a video that was not posted carries the project's name and no id when the project is closed", () => {
		const [entry] = shelf({
			projects: [project("a", ref, { id: undefined, name: "draft\nname" })],
		});
		expect(entry?.made).toEqual([
			{ key: "k-a", title: "draft name", posted: false },
		]);
	});
});

describe("filterShelf", () => {
	const entries = shelf({
		projects: [
			project("low", [{ url: SHORT }], { made_at: daysAgo(1) }),
			project("high", [{ url: REEL }], { made_at: daysAgo(5) }),
			project("open", [{ url: TWEET }], { made_at: daysAgo(3) }),
			// one posted and one not: the reference counts as posted
			project("also", [{ url: REEL }], { made_at: daysAgo(4) }),
		],
		posts: [
			{ id: "1", key: "k-low", views: 1 },
			{ id: "2", key: "k-high", views: 100 },
		],
	});
	const unused = shelf({ saved: [saved("https://youtu.be/ccccccccccc")] });
	const all = [...entries, ...unused];
	const ids = (list: readonly { url: string }[]) => list.map((e) => e.url);

	test("state: unused, made but not posted, posted", () => {
		expect(all.map((e) => [e.platform, shelfStateOf(e)])).toEqual([
			["youtube", "posted"],
			["x", "unposted"],
			["instagram", "posted"],
			["youtube", "unused"],
		]);
		expect(ids(filterShelf(all, { state: "unposted" }))).toEqual([TWEET]);
		expect(ids(filterShelf(all, { state: "posted" }))).toEqual([SHORT, REEL]);
		expect(filterShelf(all, { state: "unused" })).toEqual(unused);
	});

	test("sort by views takes the largest of the videos, those without views last in their order", () => {
		expect(ids(filterShelf(all, { sort: "views" }))).toEqual([
			REEL,
			SHORT,
			TWEET,
			"https://www.youtube.com/watch?v=ccccccccccc",
		]);
		expect(ids(filterShelf(all, { sort: "added" }))).toEqual(ids(all));
	});

	test("platform", () => {
		expect(ids(filterShelf(all, { platform: "x" }))).toEqual([TWEET]);
		expect(filterShelf(all, { platform: "tiktok" })).toEqual([]);
	});
});
