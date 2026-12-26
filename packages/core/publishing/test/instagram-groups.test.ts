// The Instagram insight groups as data (instagram-groups.ts) and what is made from them: every request count is derived from
// the group lists, every group has a scope of its own, and the bound is the sum of its parts. Pure: no server, no file.
import { describe, expect, test } from "bun:test";
import {
	APPENDED_BLOCKS,
	CORE_INSIGHT_GROUPS,
	INSIGHT_BLOCKS,
	INSTAGRAM_ACCOUNT_GROUPS,
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_BACKFILL_MEDIA_PER_SYNC,
	INSTAGRAM_EXTRA_GROUPS,
	INSTAGRAM_INSIGHT_SCOPES,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_POST,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
	INSTAGRAM_SYNC_COMMENTS_MAX,
	INSTAGRAM_SYNC_FALLBACK_REQUESTS,
	INSTAGRAM_SYNC_INSIGHTS_MAX,
	INSTAGRAM_SYNC_REQUESTS_MAX,
	insightGroupScope,
} from "../index.ts";

describe("the request counts are made from the group lists", () => {
	test("a reel is every core group and every extended group of a reel; a post that is not a reel has no reel-only group", () => {
		expect(INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL).toBe(
			CORE_INSIGHT_GROUPS.length + INSTAGRAM_EXTRA_GROUPS.REELS.length,
		);
		expect(INSTAGRAM_INSIGHTS_REQUESTS_PER_POST).toBe(
			CORE_INSIGHT_GROUPS.filter((g) => !g.reelsOnly).length +
				INSTAGRAM_EXTRA_GROUPS.FEED.length,
		);
		expect(INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS).toBe(
			INSTAGRAM_ACCOUNT_GROUPS.length,
		);
	});

	test("the bound is the sum of its parts", () => {
		expect(INSTAGRAM_SYNC_REQUESTS_MAX).toBe(
			2 +
				INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL * INSTAGRAM_SYNC_INSIGHTS_MAX +
				INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL *
					INSTAGRAM_BACKFILL_MEDIA_PER_SYNC +
				INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS +
				INSTAGRAM_SYNC_FALLBACK_REQUESTS +
				// the comment text of #1771
				INSTAGRAM_SYNC_COMMENTS_MAX,
		);
	});
});

describe("the groups' scopes", () => {
	test("each account group has a table and a scope of its own, so one that fails never ends another", () => {
		const scopes = INSTAGRAM_ACCOUNT_GROUPS.map((g) => g.scope);
		const ids = INSTAGRAM_ACCOUNT_GROUPS.map((g) => g.id);
		expect(new Set(scopes).size).toBe(scopes.length);
		expect(new Set(ids).size).toBe(ids.length);
		for (const breakdown of ["age", "city", "country", "gender"])
			expect(scopes).toContain(`account_demographics_${breakdown}`);
		expect(scopes).not.toContain("account_demographics");
	});

	test("every scope of the groups is in the list the screen has words for", () => {
		const all = new Set(Object.values(INSTAGRAM_INSIGHT_SCOPES));
		for (const g of INSTAGRAM_ACCOUNT_GROUPS)
			expect(all.has(g.scope)).toBe(true);
		for (const g of [
			...INSTAGRAM_EXTRA_GROUPS.REELS,
			...INSTAGRAM_EXTRA_GROUPS.FEED,
		])
			expect(all.has(insightGroupScope(g.id))).toBe(true);
	});

	test("the windows are the tables that are added up", () => {
		for (const g of INSTAGRAM_ACCOUNT_GROUPS)
			expect(APPENDED_BLOCKS.has(g.id)).toBe(g.kind === "window");
		expect(INSIGHT_BLOCKS.followerDemographics).toBeDefined();
	});
});
