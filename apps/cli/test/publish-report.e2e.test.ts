// `publish report` (#2685) through a real daemon and CLI: channels and readings that are invented
// (apps/web/test/metrics-fixture.ts) are put in the publishing folder, and the command reads them back from the daemon
// with no project and no service. No token is stored, so the YouTube channel is a withheld one (#336).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { PublishingStore } from "../../../packages/core/publishing/index.ts";
import { CHANNELS, metricsFixture } from "../../web/test/metrics-fixture.ts";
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
	root = tempDir("fc-report.");
	const data = join(root, "data");
	const fixture = metricsFixture(Date.now());
	const store = new PublishingStore(join(data, "publishing"));
	for (const channel of CHANNELS)
		store.saveChannel({ ...channel, createdAt: new Date().toISOString() });
	store.saveChannelAnalysis({
		version: 1,
		channels: (fixture.channel_analysis?.channels ?? []).map((c) => ({
			channelId: c.channelId,
			videos: c.videos,
			stats: c.stats,
			errors: [],
		})),
		unmapped: [],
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

test("the command tells the daemon's numbers, as text and as JSON", async () => {
	const got = await run("--json");
	expect(got.code, got.stderr).toBe(0);
	expect(got.json.ok).toBe(true);
	expect(got.json.period_days).toBe("all");
	expect(got.json.videos.shown).toBe(20);
	expect(got.json.videos.total).toBeGreaterThan(20);
	expect(got.json.hidden_channels.map((c: { note: string }) => c.note)).toEqual(
		["지표 숨김", "지표 숨김"],
	);
	// nothing of a withheld channel is told: not its name, its posts or a picture's address
	expect(got.stdout).not.toContain("Harbor Clips");
	expect(got.stdout).not.toContain("youtube:");
	expect(got.stdout).not.toContain("/api/publishing/pictures/");

	const text = await run("--channel", "Harbor Shorts", "--days", "90");
	expect(text.code, text.stderr).toBe(0);
	expect(text.stdout).toContain(
		"Metrics, Harbor Shorts (tiktok), last 90 days",
	);
	expect(text.stdout).toContain("tiktok:post-");

	const id = got.json.videos.list[1].posts[0].id as string;
	const video = await run("--video", id, "--json");
	expect(video.code, video.stderr).toBe(0);
	expect(video.json.video.posts.map((p: { id: string }) => p.id)).toContain(id);
	expect(video.json.video.posts[0].observations.length).toBeGreaterThan(0);
});

test("a wrong question is refused with what to change", async () => {
	const period = await run("--days", "14", "--json");
	expect(period.code).not.toBe(0);
	expect(period.json.error.code).toBe("usage");
	expect(period.json.error.message).toContain("7, 28 or 90");
	const video = await run("--video", "youtube:no-such", "--json");
	expect(video.code).not.toBe(0);
	expect(video.json.error.code).toBe("video_not_found");
	const extra = await run("Harbor Shorts", "--json");
	expect(extra.json.error.code).toBe("usage");
});
