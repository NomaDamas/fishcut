import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	ChannelAnalysisState,
	ChannelSyncAnalysisState,
} from "../analysis.ts";
import { PublishingStore } from "../store.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const state = (): ChannelAnalysisState => ({
	version: 1,
	channels: [
		{
			channelId: "channel-1",
			sync: {
				attemptedAt: "2026-12-22T00:00:00.000Z",
				syncedAt: "2026-12-22T00:00:00.000Z",
				listed: 3,
				added: 1,
			},
			videos: [],
			stats: [
				{ fetchedAt: "2026-12-20T00:00:00.000Z", followers: 10 },
				{ fetchedAt: "2026-12-22T00:00:00.000Z", followers: 12 },
			],
			errors: [],
		},
	],
	unmapped: [],
});

describe("channel sync sidecar", () => {
	test("keeps only the latest stat and sync fields in the polling read model", () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-channel-sync-sidecar-"));
		dirs.push(dir);
		const store = new PublishingStore(dir);

		store.saveChannelAnalysis(state());

		const sidecarPath = join(dir, "channel-sync-status.json");
		expect(existsSync(sidecarPath)).toBe(true);
		const sidecar = JSON.parse(
			readFileSync(sidecarPath, "utf8"),
		) as ChannelSyncAnalysisState;
		expect(sidecar.channels[0]?.stats).toEqual([
			{ fetchedAt: "2026-12-22T00:00:00.000Z", followers: 12 },
		]);
		expect(
			(sidecar.channels[0] as unknown as Record<string, unknown>).videos,
		).toBeUndefined();
		expect(store.channelSyncAnalysis()).toEqual(sidecar);
	});

	test("backfills a missing sidecar once, then serves it without parsing the full file", () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-channel-sync-sidecar-"));
		dirs.push(dir);
		const store = new PublishingStore(dir);
		store.saveChannelAnalysis(state());
		unlinkSync(join(dir, "channel-sync-status.json"));

		expect(store.channelSyncAnalysis()).toBeNull();
		const backfilled = store.ensureChannelSyncAnalysis();
		expect(backfilled?.channels[0]?.stats).toEqual([
			{ fetchedAt: "2026-12-22T00:00:00.000Z", followers: 12 },
		]);
		expect(store.channelSyncAnalysis()).toEqual(backfilled);
	});

	test("ignores a damaged sidecar and preserves the canonical analysis", () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-channel-sync-sidecar-"));
		dirs.push(dir);
		const store = new PublishingStore(dir);
		store.saveChannelAnalysis(state());
		const sidecarPath = join(dir, "channel-sync-status.json");
		const canonical = store.channelAnalysis();
		writeFileSync(sidecarPath, "{not json");

		expect(store.channelSyncAnalysis()).toBeNull();
		expect(store.ensureChannelSyncAnalysis()).toEqual({
			version: 1,
			channels: [
				{
					channelId: "channel-1",
					sync: canonical?.channels[0]?.sync,
					errors: [],
					stats: [{ fetchedAt: "2026-12-22T00:00:00.000Z", followers: 12 }],
				},
			],
		});
		expect(store.channelAnalysis()).toEqual(canonical);
	});
});
