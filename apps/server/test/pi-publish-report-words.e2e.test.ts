// The words on the picture as a chat gets them (#2876): `runWorkspaceCli`, the real CLI, a real daemon and the
// answer's own cleaning. The channel, the post and the project are invented; no service is called.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	serializeDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { PublishingStore } from "@fishcut/core/publishing";
import { cleanup, startDaemon, tempDir } from "../../cli/test/helpers.ts";
import { runWorkspaceCli } from "../src/pi-production-cli.ts";

test("the chat's publish report --video carries the words, cleaned, and no folder", async () => {
	const root = tempDir("fc-words-chat.");
	const dir = join(root, "videos", "sample");
	mkdirSync(dir, { recursive: true });
	const kinds = createDefaultKinds();
	const words = [
		"would you open it?",
		"see https://example.com/a-private-page now",
	];
	writeFileSync(
		join(dir, "document.json"),
		serializeDocument({
			...createDocument({ name: "sample" }),
			tracks: [
				createTrack({
					id: "t",
					type: "visual",
					layer: 1,
					segments: words.map((_, i) =>
						createSegment(kinds, {
							id: `s${i}`,
							kind: "text",
							asset_id: `a${i}`,
							at_us: i * 1_000_000,
							duration_us: 1_000_000,
						}),
					),
				}),
			],
			assets: words.map((text, i) =>
				createAsset(kinds, { id: `a${i}`, kind: "text", props: { text } }),
			),
		}),
	);
	const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
	const store = new PublishingStore(join(root, "data", "publishing"));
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
	const daemon = await startDaemon(root, {
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_CHANNEL_SYNC: "off",
		FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-uses-this",
	});
	// the CLI the chat starts takes the test's data folder, never the person's
	const before = process.env.FISHCUT_DATA_DIR;
	process.env.FISHCUT_DATA_DIR = daemon.dataDir;
	try {
		const got = await runWorkspaceCli(daemon.socket, [
			"publish",
			"report",
			"--video",
			"instagram:v1",
		]);
		expect(got).toMatchObject({
			ok: true,
			video: {
				posts: [
					{
						picture_words: {
							lines: [
								{ start_seconds: 0, text: "would you open it?" },
								{ start_seconds: 1, text: "see [link] now" },
							],
						},
					},
				],
			},
		});
		const said = JSON.stringify(got);
		expect(said).toContain("may have changed after publishing");
		expect(said).not.toContain(root);
		expect(said).not.toContain("a-private-page");
	} finally {
		if (before === undefined) delete process.env.FISHCUT_DATA_DIR;
		else process.env.FISHCUT_DATA_DIR = before;
		await daemon.stop();
		cleanup(root);
	}
}, 60_000);
