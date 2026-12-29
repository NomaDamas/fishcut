// What a choice of 둘러보기 asks the daemon for (#2660), checked against the daemon's own reading of it.
import { expect, test } from "bun:test";
import { importedCandidate } from "@fishcut/core/discovery";
import {
	type BrowseInput,
	browsePage,
	browseQuery,
} from "@fishcut/core/discovery/browse";
import type { FollowedAccountView } from "@fishcut/core/discovery/follow";
import {
	browseFilter,
	choiceOfAccount,
} from "../src/pages/references/lib/choice.ts";
import { browseParams } from "../src/pages/references/lib/requests.ts";

const NOW = "2026-12-24T00:00:00.000Z";
/** An Instagram account and a TikTok account of one username: two makers. */
const input: BrowseInput = {
	candidates: [
		"https://www.instagram.com/reel/abcdefghijk/",
		"https://www.tiktok.com/@fixture_cook/video/7000000000000000001",
	].map((url) => ({
		candidate: {
			...importedCandidate(url),
			creator: "fixture_cook",
			published_at: NOW,
		},
		gathered: true,
		follow: true,
		queries: [],
	})),
	datasets: [],
	words: [],
	references: new Set(),
	hash: (text) => text,
	now: Date.parse(NOW),
};
const answer = (filter: ReturnType<typeof browseFilter>) =>
	browsePage(
		input,
		browseQuery(new URLSearchParams(browseParams(filter, 0, 24)), []),
	).rows.map((row) => row.platform);
const account = choiceOfAccount({
	id: "instagram:fixture_cook",
	platform: "instagram",
	account_id: "fixture_cook",
	name: null,
} as FollowedAccountView);
const rest = { choice: account, days: undefined, sort: "newest" } as const;

test("a picked maker asks for that maker's service", () => {
	expect(answer(browseFilter({ ...rest, service: undefined }))).toEqual([
		"instagram",
	]);
	// whatever service was picked before the maker
	expect(answer(browseFilter({ ...rest, service: "tiktok" }))).toEqual([
		"instagram",
	]);
});

test("a searched word leaves the maker, and takes the picked service", () => {
	expect(browseFilter({ ...rest, q: "fixture", service: "facebook" })).toEqual({
		group: "all",
		q: "fixture",
		platform: undefined,
		days: undefined,
		sort: "newest",
	});
});
