// `publish join | apart | regroup` (#2686) through the real daemon and CLI, on invented posts. What each does to the
// count is packages/core/publishing/test/video-groups.test.ts and apps/server/test/publishing-videos.test.ts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	type Platform,
	PublishingStore,
} from "../../../packages/core/publishing/index.ts";
import {
	cleanup,
	type RunningDaemon,
	cli as runCli,
	startDaemon,
	tempDir,
} from "./helpers.ts";

const AT = new Date(Date.now() - 2 * 86_400_000).toISOString();
const REEL = "https://www.instagram.com/reel/AAAAAAAAAAA/";
const FIRST = "instagram:1000000000000000001";
const SECOND = "tiktok:1000000000000000002";
const THIRD = "instagram:1000000000000000003";

let root: string;
let daemon: RunningDaemon;

// the daemon is the test's own; the CLI never starts or replaces one
const cli = (args: string[]) => runCli(daemon.dataDir, ["--no-start", ...args]);
const ok = async (args: string[]) => {
	const got = await cli([...args, "--json"]);
	expect(got.code, `${args.join(" ")}: ${got.stderr || got.stdout}`).toBe(0);
	return got.json;
};
const posts = (answer: { posts: { id: string }[] }) =>
	answer.posts.map((p) => p.id).sort();

beforeAll(async () => {
	root = tempDir("fc-videos.");
	daemon = await startDaemon(root);
	const store = new PublishingStore(join(daemon.dataDir, "publishing"));
	const seed = (
		platform: Platform,
		id: string,
		title: string,
		url?: string,
	) => {
		store.saveChannel({
			id: platform,
			platform,
			name: `${platform} channel`,
			createdAt: AT,
		});
		store.saveRecord({
			id: `record-${id}`,
			project: "",
			channelId: platform,
			platform,
			filename: "x.mp4",
			sha256: id,
			bytes: 1,
			title,
			privacy: "public",
			postId: id,
			...(url ? { url } : {}),
			status: "complete",
			approval: "a",
			createdAt: AT,
		});
	};
	seed("instagram", "1000000000000000001", "같은 제목", REEL);
	seed("tiktok", "1000000000000000002", "같은 제목");
	seed("instagram", "1000000000000000003", "다른 제목");
}, 30_000);

afterAll(async () => {
	await daemon.stop();
	cleanup(root);
});

describe("publish join, apart and regroup", () => {
	test("each changes the video a post is in, by its id or its address", async () => {
		const joined = await ok(["publish", "join", REEL, THIRD]);
		expect(joined.already).toBe(false);
		expect(posts(joined)).toEqual([FIRST, THIRD, SECOND]);

		expect(posts(await ok(["publish", "apart", REEL]))).toEqual([FIRST]);
		expect(posts(await ok(["publish", "regroup", FIRST]))).toEqual([
			FIRST,
			SECOND,
		]);

		const human = await cli(["publish", "join", FIRST, SECOND]);
		expect(human.code).toBe(0);
		expect(human.stdout).toContain("one video already");
		expect(human.stdout).toContain(`${SECOND}  tiktok channel  같은 제목`);
	}, 30_000);

	test("a post that is not in the metrics is named in the refusal, and a wrong count is a usage error", async () => {
		const gone = await cli(["publish", "apart", "youtube:AAAAAAAAAAA"]);
		expect(gone.code).not.toBe(0);
		expect(gone.stderr + gone.stdout).toContain("youtube:AAAAAAAAAAA");
		const one = await cli(["publish", "join", FIRST]);
		expect(one.code).not.toBe(0);
		expect(one.stderr + one.stdout).toContain("publish join <post> <post>");
	}, 30_000);
});
