// What a person puts together or takes apart on the 지표 page (video-groups.ts, post-reference.ts, #2686), with invented
// channels, titles and addresses.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildPublishingMetricsRead,
	channelMetricsRead,
	type PublishingMetricsRead,
} from "../metrics-read.ts";
import { answerPosts, metricsReport, videoOfPost } from "../metrics-report.ts";
import { findPost } from "../post-reference.ts";
import { PublishingStore } from "../store.ts";
import type { Channel, Privacy, PublishRecord } from "../types.ts";
import {
	detachPost,
	joinPosts,
	NO_VIDEO_GROUPS,
	regroupPost,
	type VideoGroups,
	validVideoGroups,
} from "../video-groups.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

const PLATFORM = { ig: "instagram", yt: "youtube", tt: "tiktok" } as const;
type Post = {
	/** The post's own id; the report names it `<platform>:<id>`. */
	id: string;
	on: keyof typeof PLATFORM;
	title: string;
	age?: number;
	project?: string;
	privacy?: Privacy;
	url?: string;
};

const full = (post: Post) => `${PLATFORM[post.on]}:${post.id}`;

/** A metrics answer made of publish records. */
function answer(
	posts: readonly Post[],
	groups?: VideoGroups,
	connected: Partial<Record<Post["on"], boolean>> = {},
): PublishingMetricsRead {
	const channels = (["ig", "yt", "tt"] as const).map(
		(id): Channel & { connected: boolean } => ({
			id,
			platform: PLATFORM[id],
			name: id,
			createdAt: ago(400),
			connected: connected[id] ?? true,
		}),
	);
	const records = posts.map(
		(post, i): PublishRecord => ({
			id: `record-${post.id}`,
			project: post.project ?? "",
			channelId: post.on,
			platform: PLATFORM[post.on],
			filename: "x.mp4",
			sha256: post.id,
			bytes: 1,
			title: post.title,
			privacy: post.privacy ?? "public",
			postId: post.id,
			...(post.url ? { url: post.url } : {}),
			status: "complete",
			approval: "a",
			createdAt: ago(post.age ?? posts.length - i),
		}),
	);
	return buildPublishingMetricsRead(
		channels,
		records,
		{},
		null,
		(folder) => ({ key: folder }),
		groups,
	);
}

/** The posts of each video as `a+c`, the videos in the order of their names. */
const videos = (
	read: PublishingMetricsRead,
	query: { channelId?: string; days?: number } = {},
): string[] =>
	metricsReport(read, { now: NOW, ...query })
		.videos.map((video) =>
			video.posts
				.map((post) => post.videoId)
				.sort()
				.join("+"),
		)
		.sort();

/** The same groups whatever order they were written in. */
const sorted = (groups: VideoGroups) => ({
	joined: groups.joined.map((g) => [...g].sort()).sort(),
	apart: [...groups.apart].sort(),
});

const hand = (...links: [Post, Post][]): VideoGroups =>
	links.reduce(
		(groups, [a, b]) => joinPosts(groups, full(a), full(b)),
		NO_VIDEO_GROUPS,
	);

describe("the hand made cell", () => {
	test("joining posts of two groups makes them one group", () => {
		let groups = joinPosts(NO_VIDEO_GROUPS, "a", "b");
		groups = joinPosts(groups, "c", "d");
		expect(groups.joined).toHaveLength(2);
		groups = joinPosts(groups, "b", "c");
		expect(sorted(groups)).toEqual({
			joined: [["a", "b", "c", "d"]],
			apart: [],
		});
		// said again, nothing changes
		expect(sorted(joinPosts(groups, "a", "d"))).toEqual(sorted(groups));
	});
	test("a detached post leaves its group and the others stay together", () => {
		const groups = joinPosts(joinPosts(NO_VIDEO_GROUPS, "a", "b"), "b", "c");
		expect(sorted(detachPost(groups, "b"))).toEqual({
			joined: [["a", "c"]],
			apart: ["b"],
		});
		// a group of one joins nothing
		expect(detachPost(joinPosts(NO_VIDEO_GROUPS, "a", "b"), "a")).toEqual({
			joined: [],
			apart: ["a"],
		});
		// twice is once
		expect(detachPost(detachPost(NO_VIDEO_GROUPS, "a"), "a").apart).toEqual([
			"a",
		]);
	});
	test("joining a detached post keeps it detached", () => {
		expect(joinPosts(detachPost(NO_VIDEO_GROUPS, "a"), "a", "b")).toEqual({
			joined: [["a", "b"]],
			apart: ["a"],
		});
	});
	test("regroup takes back everything done to the post", () => {
		const groups = joinPosts(detachPost(NO_VIDEO_GROUPS, "a"), "a", "b");
		expect(regroupPost(groups, "a")).toEqual(NO_VIDEO_GROUPS);
		expect(sorted(regroupPost(joinPosts(groups, "b", "c"), "a"))).toEqual({
			joined: [["b", "c"]],
			apart: [],
		});
	});
	test("a saved cell is two lists of post ids, or absent", () => {
		for (const good of [undefined, NO_VIDEO_GROUPS, hand(), { ...hand() }])
			expect(validVideoGroups(good)).toBe(true);
		for (const bad of [
			null,
			"a",
			{},
			{ joined: [] },
			{ apart: [] },
			{ joined: "a", apart: [] },
			{ joined: [["a", 1]], apart: [] },
			{ joined: [], apart: [1] },
		])
			expect(validVideoGroups(bad)).toBe(false);
	});
});

describe("the report with hand made links", () => {
	const a: Post = { id: "a", on: "ig", title: "one cut" };
	const b: Post = { id: "b", on: "yt", title: "other words" };
	const c: Post = { id: "c", on: "tt", title: "One cut!" };

	test("a hand link adds to the project and title links", () => {
		expect(videos(answer([a, b, c]))).toEqual(["a+c", "b"]);
		expect(videos(answer([a, b, c], hand([a, b])))).toEqual(["a+b+c"]);
	});
	test("two posts of one title are taken apart, and joined again", () => {
		const posts: Post[] = [
			{ id: "a", on: "ig", title: "same", project: "one" },
			{ id: "b", on: "yt", title: "same", project: "one" },
			{ id: "c", on: "tt", title: "other" },
		];
		const [first, second, third] = posts as [Post, Post, Post];
		let groups = detachPost(NO_VIDEO_GROUPS, full(first));
		expect(videos(answer(posts, groups))).toEqual(["a", "b", "c"]);
		// only by hand from now on: not back to the post of its title and project
		groups = joinPosts(groups, full(first), full(third));
		expect(videos(answer(posts, groups))).toEqual(["a+c", "b"]);
		expect(videos(answer(posts, regroupPost(groups, full(first))))).toEqual([
			"a+b",
			"c",
		]);
		groups = joinPosts(groups, full(first), full(second));
		expect(videos(answer(posts, groups))).toEqual(["a+b+c"]);
		// the others of the group were said to be one video too, and stay so
		expect(videos(answer(posts, regroupPost(groups, full(first))))).toEqual([
			"a+b+c",
		]);
	});
	test("one channel or one period: a hand group holds without its other posts, a mixed chain does not", () => {
		const posts: Post[] = [
			{ id: "a", on: "ig", title: "first", age: 3 },
			{ id: "b", on: "yt", title: "second", age: 40 },
			{ id: "c", on: "ig", title: "third", age: 2 },
			// d is joined to e by hand; e and f share a title
			{ id: "d", on: "ig", title: "fourth", age: 5 },
			{ id: "e", on: "yt", title: "fifth", age: 41 },
			{ id: "f", on: "ig", title: "fifth", age: 4 },
		];
		const [pa, pb, pc, pd, pe] = posts as [Post, Post, Post, Post, Post, Post];
		const read = answer(posts, hand([pa, pb], [pb, pc], [pd, pe]));
		expect(videos(read)).toEqual(["a+b+c", "d+e+f"]);
		expect(videos(read, { channelId: "ig" })).toEqual(["a+c", "d", "f"]);
		expect(videos(read, { days: 28 })).toEqual(["a+c", "d", "f"]);
	});
	test("an answer names only the posts it shows, and has no cell without them", () => {
		const posts: Post[] = [
			{ id: "a", on: "ig", title: "first" },
			{ id: "b", on: "yt", title: "second" },
			{ id: "c", on: "ig", title: "third" },
		];
		const [pa, pb, pc] = posts as [Post, Post, Post];
		const groups = detachPost(hand([pa, pb], [pb, pc]), full(pb));
		const read = answer(posts, hand([pa, pb], [pb, pc]));
		expect(sorted(read.video_groups ?? NO_VIDEO_GROUPS)).toEqual({
			joined: [[full(pa), full(pc), full(pb)].sort()],
			apart: [],
		});
		// a YouTube channel without its token is withheld (#336): its post is not named, the others stay together
		const withheld = answer(posts, hand([pa, pb], [pb, pc]), { yt: false });
		expect(JSON.stringify(withheld)).not.toContain(full(pb));
		expect(videos(withheld)).toEqual(["a+c"]);
		expect(answer(posts, groups, { yt: false }).video_groups).toEqual({
			joined: [[full(pa), full(pc)]],
			apart: [],
		});
		// the one-channel read keeps what still joins or parts its own posts
		const one = channelMetricsRead(read, "ig");
		expect(one?.video_groups?.joined[0]?.toSorted()).toEqual(
			[full(pa), full(pc)].sort(),
		);
		expect(channelMetricsRead(read, "yt")?.video_groups).toBeUndefined();
		for (const none of [undefined, NO_VIDEO_GROUPS, hand([pa, pb])]) {
			const bare = answer([pa, pc], none);
			expect("video_groups" in bare).toBe(false);
		}
	});
	test("the video of one post, over all channels and all time", () => {
		const posts: Post[] = [
			{ id: "a", on: "ig", title: "same", age: 400 },
			{ id: "b", on: "yt", title: "same", age: 1 },
			{ id: "c", on: "tt", title: "same", privacy: "private" },
		];
		const [pa, , pc] = posts as [Post, Post, Post];
		const read = answer(posts);
		const of = (id: string) => videoOfPost(read, id).map((p) => p.videoId);
		expect(of(full(pa))).toEqual(["a", "b"]);
		// a private post is in no video
		expect(of(full(pc))).toEqual(["c"]);
		expect(of("youtube:nothing")).toEqual([]);
	});
});

describe("the post a person means", () => {
	const posts: Post[] = [
		{ id: "AAAAAAAAAAA", on: "yt", title: "a video" },
		{
			id: "1000000000000000001",
			on: "ig",
			title: "a reel",
			url: "https://www.instagram.com/reel/AAAAAAAAAAA/",
		},
		{ id: "1000000000000000002", on: "tt", title: "a clip" },
		{
			id: "1000000000000000003",
			on: "ig",
			title: "a feed video",
			url: "https://www.instagram.com/p/BBBBBBBBBBB/",
		},
	];
	const every = answerPosts(answer(posts));
	const found = (reference: string) => findPost(every, reference)?.videoId;

	test("by its id", () => {
		expect(found("youtube:AAAAAAAAAAA")).toBe("AAAAAAAAAAA");
		expect(found("instagram:1000000000000000001")).toBe("1000000000000000001");
	});
	test("by its address, in the spellings an app gives it", () => {
		for (const address of [
			"https://www.youtube.com/watch?v=AAAAAAAAAAA",
			"https://www.youtube.com/shorts/AAAAAAAAAAA",
			"https://youtube.com/shorts/AAAAAAAAAAA/?feature=share",
			"https://youtu.be/AAAAAAAAAAA?si=abcdefghijk",
		])
			expect(found(address)).toBe("AAAAAAAAAAA");
		for (const address of [
			"https://www.instagram.com/reel/AAAAAAAAAAA/",
			"https://instagram.com/p/AAAAAAAAAAA",
			"https://www.instagram.com/reels/AAAAAAAAAAA/?igsh=abcdefghijk",
			"https://www.instagram.com/example/reel/AAAAAAAAAAA/",
		])
			expect(found(address)).toBe("1000000000000000001");
		expect(found("https://www.instagram.com/reel/BBBBBBBBBBB/")).toBe(
			"1000000000000000003",
		);
		expect(
			found("https://www.tiktok.com/@example/video/1000000000000000002"),
		).toBe("1000000000000000002");
	});
	test("nothing else", () => {
		for (const reference of [
			"youtube:CCCCCCCCCCC",
			"AAAAAAAAAAA",
			"a video",
			"https://www.youtube.com/watch?v=CCCCCCCCCCC",
			"https://www.instagram.com/reel/CCCCCCCCCCC/",
			"https://vm.tiktok.com/AAAAAAAAAAA/",
			"",
		])
			expect(found(reference)).toBeUndefined();
	});
});

describe("the cell in state.json", () => {
	const dirs: string[] = [];
	afterAll(() => {
		for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
	});
	const folder = (state: object) => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-video-groups-"));
		dirs.push(dir);
		writeFileSync(join(dir, "state.json"), JSON.stringify(state));
		return dir;
	};
	// a state file from before the cell, with one this program does not know
	const older = {
		version: 1,
		channels: [],
		copies: {},
		copyHistory: {},
		selections: {},
		laterField: { kept: true },
	};
	const saved = (dir: string) =>
		JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));

	test("an older file is read as it is, and an emptied cell leaves no trace", () => {
		const dir = folder(older);
		const store = new PublishingStore(dir);
		const before = readFileSync(join(dir, "state.json"), "utf8");
		expect(store.state().videoGroups).toBeUndefined();
		expect(readFileSync(join(dir, "state.json"), "utf8")).toBe(before);

		store.changeVideoGroups((groups) => joinPosts(groups, "a", "b"));
		expect(saved(dir)).toEqual({
			...older,
			videoGroups: { joined: [["a", "b"]], apart: [] },
		});
		store.changeVideoGroups((groups) => regroupPost(groups, "a"));
		expect(saved(dir)).toEqual(older);
	});
	test("a damaged cell is a storage error and is not written over", () => {
		const dir = folder({ ...older, videoGroups: { joined: "a", apart: [] } });
		const store = new PublishingStore(dir);
		const before = readFileSync(join(dir, "state.json"), "utf8");
		expect(() => store.state()).toThrow(
			/publishing data could not be read safely/,
		);
		expect(() =>
			store.changeVideoGroups((groups) => joinPosts(groups, "a", "b")),
		).toThrow(/publishing data could not be read safely/);
		expect(readFileSync(join(dir, "state.json"), "utf8")).toBe(before);
	});
});
