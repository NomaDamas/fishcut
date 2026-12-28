import { expect, test } from "bun:test";
import {
	type ChannelInsights,
	cutComments,
	detailOf,
	type InsightBlock,
	mergeInsightFiles,
	preservable,
} from "../index.ts";

const day = (n: number) => new Date(Date.UTC(2026, 4, n, 12)).toISOString();
const block = (n: number, value: string): InsightBlock => ({
	readAt: day(n),
	columns: ["name"],
	rows: [[value]],
});

// 5bd72bd68 (#1794): a partially saved comments block must not suppress a well-formed sibling's data or survive the next retention sweep.
test("one incomplete comments table does not hide the neighboring post", () => {
	const good = {
		readAt: day(12),
		columns: ["id", "text", "timestamp"],
		rows: [["c", "fixture comment", day(12)]],
	};
	for (const missing of ["readAt", "columns", "rows"]) {
		const incomplete = Object.fromEntries(
			Object.entries(good).filter(([key]) => key !== missing),
		);
		for (const swapped of [false, true]) {
			const pair = [
				["full", { comments: good }],
				["partial", { comments: incomplete }],
			] as const;
			const videos = Object.fromEntries(swapped ? [...pair].reverse() : pair);
			const file = {
				version: 1,
				channelId: "fixture",
				platform: "instagram",
				channel: {},
				videos,
			} as unknown as ChannelInsights;
			expect(Object.keys(detailOf(file, "fixture")?.comments ?? {})).toEqual([
				"full",
			]);
			expect(Object.keys(cutComments(file, day(10))?.videos ?? {})).toEqual([
				"full",
			]);
		}
	}
});

// d6adebf5e, 8a3279e1d, 6bab216a6 (#1770, #1771): preserve independent tables across reconnect; comments follow their own expiry and never return from a preserved copy.
test("restoring the same account's tables keeps the newest measurements and never restores comment text", () => {
	for (const count of [1, 2, 4]) {
		for (const gap of [-1, 0, 1]) {
			const live: ChannelInsights = {
				version: 1,
				channelId: "new-channel",
				platform: "instagram",
				channel: {},
				videos: {},
			};
			const previous: ChannelInsights = {
				...live,
				channelId: "previous-channel",
				videos: {},
			};
			const currentVideos: Record<string, Record<string, InsightBlock>> = {},
				originalVideos: Record<string, Record<string, InsightBlock>> = {};
			for (let i = 0; i < count; i++) {
				currentVideos[String(i)] = {
					samples: block(10 + i, "current"),
					current_only: block(10 + i, "retained"),
				};
				originalVideos[String(i)] = {
					samples: block(10 + i + gap, "archived"),
					old_only: block(2, "restored"),
					comments: block(10 + i, "comment"),
				};
			}
			const saved = { ...previous, videos: originalVideos };
			const filtered = cutComments(saved, day(11));
			for (let i = 0; i < count; i++)
				expect(filtered?.videos[String(i)]?.comments !== undefined).toBe(
					i >= 1,
				);
			const archived = preservable(saved);
			if (!archived) throw new Error("independent tables were dropped");
			const merged = mergeInsightFiles(
				{ ...live, videos: currentVideos },
				archived,
				"new-channel",
				"instagram",
			);
			expect(merged.channelId).toBe("new-channel");
			for (let i = 0; i < count; i++) {
				expect(merged.videos[String(i)]).toEqual({
					samples:
						gap > 0
							? block(10 + i + gap, "archived")
							: block(10 + i, "current"),
					current_only: block(10 + i, "retained"),
					old_only: block(2, "restored"),
				});
			}
			expect(
				mergeInsightFiles(merged, archived, "new-channel", "instagram"),
			).toEqual(merged);
		}
	}
});
