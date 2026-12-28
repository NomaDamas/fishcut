// POST /api/publishing/videos (#2686): a person puts posts into one video or takes one apart, on a publisher with saved
// state and invented posts. No service is called. The rules themselves are packages/core/publishing/test/video-groups.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	MemoryVault,
	metricsReport,
	type Privacy,
	Publisher,
	type PublishingMetricsRead,
	tokenAccount,
} from "@fishcut/core/publishing";
import { ApiError } from "../src/errors.ts";
import { publishingRoute } from "../src/publishing/publishing.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const AT = new Date(Date.now() - 2 * 86_400_000).toISOString();

type Post = {
	on: "yt" | "ig";
	id: string;
	title: string;
	privacy?: Privacy;
	url?: string;
};
const POSTS: Post[] = [
	{ on: "yt", id: "AAAAAAAAAAA", title: "one title" },
	{
		on: "ig",
		id: "1000000000000000001",
		title: "one title",
		url: "https://www.instagram.com/reel/BBBBBBBBBBB/",
	},
	{ on: "ig", id: "1000000000000000002", title: "other words" },
	{
		on: "yt",
		id: "CCCCCCCCCCC",
		title: "kept to myself",
		privacy: "private",
	},
];
const [YT, REEL, OTHER, HIDDEN] = [
	"youtube:AAAAAAAAAAA",
	"instagram:1000000000000000001",
	"instagram:1000000000000000002",
	"youtube:CCCCCCCCCCC",
];

function world(posts: readonly Post[] = POSTS) {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-videos-route-"));
	dirs.push(dir);
	const vault = new MemoryVault();
	const publisher = new Publisher({ dir: join(dir, "publishing"), vault });
	for (const [id, platform] of [
		["yt", "youtube"],
		["ig", "instagram"],
	] as const)
		publisher.store.saveChannel({
			id,
			platform,
			name: `channel ${id}`,
			createdAt: AT,
		});
	vault.set(
		tokenAccount("yt"),
		JSON.stringify({ platform: "youtube", channelId: "yt", refreshToken: "x" }),
	);
	for (const post of posts)
		publisher.store.saveRecord({
			id: `record-${post.id}`,
			project: "",
			channelId: post.on,
			platform: post.on === "yt" ? "youtube" : "instagram",
			filename: "x.mp4",
			sha256: post.id,
			bytes: 1,
			title: post.title,
			privacy: post.privacy ?? "public",
			postId: post.id,
			...(post.url ? { url: post.url } : {}),
			status: "complete",
			approval: "a",
			createdAt: AT,
		});
	const call = (method: string, path: string, body: object = {}) =>
		// the port, as the window on this computer uses it
		publishingRoute(
			method,
			path.split("/").filter(Boolean),
			async () => body as never,
			publisher,
			false,
		);
	const change = async (action: string, ...named: string[]) =>
		(await call("POST", "/api/publishing/videos", {
			action,
			posts: named,
		})) as {
			ok: true;
			posts: { id: string; channel: string; title: string }[];
			already?: boolean;
			not_counted?: string[];
		};
	const read = async () =>
		(await call(
			"GET",
			"/api/publishing/metrics",
		)) as unknown as PublishingMetricsRead;
	/** The post ids of each video the 지표 page counts. */
	const videos = async () =>
		metricsReport(await read(), { now: Date.now() })
			.videos.map((v) =>
				v.posts
					.map((p) => p.id)
					.sort()
					.join(" "),
			)
			.sort();
	return { dir, publisher, call, change, read, videos };
}

const ids = (answer: { posts: { id: string }[] }) =>
	answer.posts.map((p) => p.id).sort();

async function refusal(call: Promise<unknown>): Promise<string> {
	try {
		await call;
	} catch (error) {
		if (error instanceof ApiError)
			return `${error.status} ${error.body.code}: ${error.body.message}`;
		throw error;
	}
	throw new Error("expected a refusal");
}

describe("POST /api/publishing/videos", () => {
	test("join, apart and regroup, each answering the video the post is in afterwards", async () => {
		const w = world();
		expect(await w.videos()).toEqual([`${REEL} ${YT}`, OTHER]);

		const joined = await w.change("join", YT, OTHER);
		expect(joined.already).toBe(false);
		expect(ids(joined)).toEqual([REEL, OTHER, YT]);
		expect(joined.posts.find((p) => p.id === OTHER)).toEqual({
			id: OTHER,
			channel_id: "ig",
			channel: "channel ig",
			title: "other words",
		} as never);
		expect(await w.videos()).toEqual([`${REEL} ${OTHER} ${YT}`]);
		expect((await w.read()).video_groups).toEqual({
			joined: [[YT, OTHER]],
			apart: [],
		});

		const apart = await w.change("apart", YT);
		expect(ids(apart)).toEqual([YT]);
		expect("already" in apart).toBe(false);
		expect(await w.videos()).toEqual([REEL, OTHER, YT]);

		const back = await w.change("regroup", YT);
		expect(ids(back)).toEqual([REEL, YT]);
		expect(await w.videos()).toEqual([`${REEL} ${YT}`, OTHER]);
		expect("video_groups" in (await w.read())).toBe(false);
		expect(w.publisher.store.state().videoGroups).toBeUndefined();
	});

	test("two posts that are one video already are joined all the same, and said so", async () => {
		const w = world();
		const joined = await w.change("join", YT, REEL);
		expect(joined.already).toBe(true);
		expect(w.publisher.store.state().videoGroups?.joined).toEqual([[YT, REEL]]);
		// their titles differ from now on: the link still holds
		const record = w.publisher.store
			.records()
			.find((r) => r.postId === "1000000000000000001");
		if (!record) throw new Error("no record");
		w.publisher.store.saveRecord({ ...record, title: "a new title" });
		expect(await w.videos()).toEqual([`${REEL} ${YT}`, OTHER]);
	});

	test("a post is named by its address too", async () => {
		const w = world();
		const apart = await w.change(
			"apart",
			"https://www.instagram.com/p/BBBBBBBBBBB/?igsh=abcdefghijk",
		);
		expect(ids(apart)).toEqual([REEL]);
		const joined = await w.change(
			"join",
			"https://youtu.be/AAAAAAAAAAA",
			"https://www.instagram.com/reel/BBBBBBBBBBB/",
		);
		expect(ids(joined)).toEqual([REEL, YT]);
	});

	test("a private post is linked and said not to be counted", async () => {
		const w = world();
		const joined = await w.change("join", OTHER, HIDDEN);
		expect(joined.not_counted).toEqual([HIDDEN]);
		expect(ids(joined)).toEqual([OTHER]);
		expect((await w.change("join", YT, REEL)).not_counted).toBeUndefined();
	});

	test("what is not in the metrics is refused by name, and nothing is written", async () => {
		const w = world();
		const before = readFileSync(join(w.dir, "publishing/state.json"), "utf8");
		for (const [action, ...named] of [
			["join", YT, "youtube:DDDDDDDDDDD"],
			["apart", "https://youtu.be/DDDDDDDDDDD"],
			["regroup", "youtube:DDDDDDDDDDD"],
		] as const) {
			const said = await refusal(w.change(action, ...named));
			expect(said).toStartWith("404 no_post: ");
			expect(said).toContain(named.at(-1) ?? "");
		}
		for (const body of [
			{},
			{ action: "merge", posts: [YT] },
			{ action: "join", posts: [YT] },
			{ action: "apart", posts: [YT, REEL] },
			{ action: "apart", posts: [7] },
			{ action: "apart", posts: YT },
			{ action: "join", posts: [YT, "https://youtu.be/AAAAAAAAAAA"] },
		])
			expect(
				await refusal(w.call("POST", "/api/publishing/videos", body)),
			).toStartWith("400 bad_params: ");
		expect(readFileSync(join(w.dir, "publishing/state.json"), "utf8")).toBe(
			before,
		);
	});

	test("the links of a post that is gone stay, raise no error, and can be taken back", async () => {
		const w = world();
		await w.change("join", YT, OTHER);
		await w.change("apart", REEL);
		// as after the post or its channel is gone from the service
		const gone = world(POSTS.filter((p) => p.on === "yt"));
		writeFileSync(
			join(gone.dir, "publishing/state.json"),
			JSON.stringify({
				...gone.publisher.store.state(),
				videoGroups: w.publisher.store.state().videoGroups,
			}),
		);
		expect("video_groups" in (await gone.read())).toBe(false);
		expect(await gone.videos()).toEqual([YT]);
		expect((await gone.change("regroup", OTHER)).posts).toEqual([]);
		expect((await gone.change("regroup", REEL)).posts).toEqual([]);
		expect(gone.publisher.store.state().videoGroups).toBeUndefined();
	});

	// the daemon answers a PublishError with its code (routes.ts): 503 for this one
	test("a damaged cell is reported as unreadable data and left as it is", async () => {
		const w = world();
		const file = join(w.dir, "publishing/state.json");
		const damaged = JSON.stringify({
			...w.publisher.store.state(),
			videoGroups: { joined: [YT], apart: [] },
		});
		writeFileSync(file, damaged);
		const unreadable = { code: "storage_unavailable" };
		await expect(w.read()).rejects.toMatchObject(unreadable);
		await expect(w.change("join", YT, OTHER)).rejects.toMatchObject(unreadable);
		expect(readFileSync(file, "utf8")).toBe(damaged);
	});
});
