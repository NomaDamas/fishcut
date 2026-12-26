// The followed accounts' own screen rules: what each account's button says and can do, and whose numbers a card shows.
// The page in a real window is follow-accounts.e2e.test.ts.
import { expect, test } from "bun:test";
import { importedCandidate } from "@fishcut/core/discovery";
import {
	INSTAGRAM_FOLLOW_PROVIDER,
	YOUTUBE_FEED_PROVIDER,
} from "@fishcut/core/discovery/follow";
import {
	type AccountView,
	accountReadLine,
	numbersFrom,
	refreshButton,
	sourceLabel,
} from "../src/pages/projects/ui/FollowedAccounts.tsx";

const account = (patch: Partial<AccountView>): AccountView => ({
	id: "youtube:UCFixtureChannel00000001",
	platform: "youtube",
	account_id: "UCFixtureChannel00000001",
	name: null,
	profile_url: "https://www.youtube.com/channel/UCFixtureChannel00000001",
	created_at: "2026-11-24T00:00:00.000Z",
	checked_at: null,
	attempted_at: null,
	added: 0,
	error: null,
	mode: "feed",
	ready: true,
	candidates: 0,
	next_auto_at: null,
	...patch,
});

test("each platform's button says what it does; Instagram is off without a connection and says it is one call", () => {
	expect(refreshButton(account({}))).toMatchObject({
		label: "새로 고침",
		disabled: false,
	});
	const ig = account({ platform: "instagram", mode: "business_discovery" });
	expect(refreshButton(ig).label).toContain("Instagram 1회 호출");
	expect(refreshButton(ig).disabled).toBe(false);
	const off = refreshButton({ ...ig, ready: false });
	expect(off.disabled).toBe(true);
	expect(off.hint).toContain("연결");
	const tt = refreshButton(account({ platform: "tiktok", mode: "manual" }));
	expect(tt.label).toBe("확인함으로 표시");
	expect(tt.disabled).toBe(false);
	expect(tt.hint).toContain("읽을 수 없습니다");
});

test("the read line tells never read, read, and a TikTok account's hand check apart", () => {
	expect(accountReadLine(account({}))).toBe("아직 읽지 않음");
	expect(
		accountReadLine(
			account({ checked_at: "2026-11-24T09:00:00.000Z", added: 3 }),
		),
	).toContain("새 영상 3개");
	const tt = account({ platform: "tiktok", mode: "manual" });
	expect(accountReadLine(tt)).toBe("아직 확인하지 않음");
	expect(
		accountReadLine({ ...tt, checked_at: "2026-11-24T09:00:00.000Z" }),
	).toContain("직접 확인함");
});

test("the feed's and Instagram's numbers carry their own names, never 외부 관측", () => {
	const c = importedCandidate("https://www.youtube.com/shorts/abcdefghijk");
	expect(numbersFrom(c)).toBe("외부 관측");
	expect(sourceLabel(c)).toBe("가져온 링크");
	c.evidence.source = YOUTUBE_FEED_PROVIDER;
	expect(numbersFrom(c)).toBe("YouTube 피드");
	expect(sourceLabel(c)).toBe("YouTube 채널 피드");
	c.api_data = {
		provider: INSTAGRAM_FOLLOW_PROVIDER,
		fetched_at: "2026-11-24T00:00:00.000Z",
		fields: ["metrics"],
	};
	expect(numbersFrom(c)).toBe("Instagram");
	expect(sourceLabel(c)).toBe("Instagram 비즈니스 디스커버리");
	c.api_data = {
		provider: "youtube-data-api",
		fetched_at: "2026-11-24T00:00:00.000Z",
		fields: ["metrics"],
	};
	expect(numbersFrom(c)).toBe("YouTube");
	expect(sourceLabel(c)).toBe("YouTube Data API");
	c.api_data = {
		provider: "instagram-hashtag",
		fetched_at: "2026-11-24T00:00:00.000Z",
		fields: ["metrics"],
	};
	expect(numbersFrom(c)).toBe("Instagram");
	// an API that filled only the title gave no number: the numbers are whoever the evidence names
	c.api_data = {
		provider: "tiktok-oembed",
		fetched_at: "2026-11-24T00:00:00.000Z",
		fields: ["title"],
	};
	c.evidence.source = "a made-up research";
	expect(numbersFrom(c)).toBe("외부 관측");
});
