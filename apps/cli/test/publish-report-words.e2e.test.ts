// `publish report --video` through a real daemon and CLI gives the words on the picture of the project a post was
// published from (#2876). The channel, the post and the project are invented; no token is stored and no service is called.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
} from "../../../packages/core/document/index.ts";
import { createDefaultKinds } from "../../../packages/core/kinds/index.ts";
import { PublishingStore } from "../../../packages/core/publishing/index.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let root: string;
let daemon: RunningDaemon;

beforeAll(async () => {
	root = tempDir("fc-words.");
	const data = join(root, "data");
	const dir = join(root, "videos", "sample");
	mkdirSync(dir, { recursive: true });
	const kinds = createDefaultKinds();
	writeFileSync(
		join(dir, "document.json"),
		serializeDocument({
			...createDocument({ name: "sample" }),
			tracks: [
				createTrack({
					id: "t",
					type: "visual",
					layer: 1,
					segments: [
						createSegment(kinds, {
							id: "s",
							kind: "text",
							asset_id: "a",
							at_us: 0,
							duration_us: 1_000_000,
						}),
					],
				}),
			],
			assets: [
				createAsset(kinds, {
					id: "a",
					kind: "text",
					props: { text: "would you open it?" },
				}),
			],
		}),
	);
	const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
	const store = new PublishingStore(join(data, "publishing"));
	store.saveChannel({
		id: "ig",
		platform: "instagram",
		name: "Small Harbor",
		createdAt: at,
	});
	store.saveRecord({
		id: "record-1",
		project: dir,
		channelId: "ig",
		platform: "instagram",
		filename: "x.mp4",
		sha256: "1",
		bytes: 1,
		title: "sample video",
		privacy: "public",
		postId: "v1",
		status: "complete",
		approval: "a",
		createdAt: at,
	});
	daemon = await startDaemon(root, {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_CHANNEL_SYNC: "off",
		FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
	});
});

afterAll(async () => {
	await daemon?.stop();
	cleanup(root);
});

const run = (...args: string[]) =>
	cli(daemon.dataDir, ["publish", "report", ...args, "--no-start"]);

test("one video's posts carry the words on the picture, and no folder", async () => {
	const got = await run("--video", "instagram:v1", "--json");
	expect(got.code, got.stderr).toBe(0);
	expect(got.json.video.posts[0].picture_words).toEqual({
		lines: [{ start_seconds: 0, text: "would you open it?" }],
	});
	expect(got.json.video.picture_words_note).toContain(
		"may have changed after publishing",
	);
	expect(got.stdout).not.toContain(root);

	const text = await run("--video", "instagram:v1");
	expect(text.stdout).toContain("0s  would you open it?");
	expect(text.stdout).not.toContain(root);
});

test("the list answer says nothing of them", async () => {
	const got = await run("--json");
	expect(got.code, got.stderr).toBe(0);
	expect(got.stdout).not.toContain("picture_words");
	expect(got.stdout).not.toContain("would you open it?");
});
