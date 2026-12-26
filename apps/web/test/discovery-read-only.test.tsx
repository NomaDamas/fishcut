// The 레퍼런스 찾기 page on the remote address (#2150): it only looks. A static render shows the first state of the page
// (the real page in a window is remote-allowlist.e2e.test.ts): the notice is there and no control that writes is.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CandidateThumb } from "../src/pages/projects/ui/CandidateThumb.tsx";
import {
	DiscoveryPage,
	READ_ONLY_NOTICE,
} from "../src/pages/projects/ui/DiscoveryPage.tsx";
import {
	type AccountView,
	FollowedAccounts,
} from "../src/pages/projects/ui/FollowedAccounts.tsx";

const page = (readOnly: boolean) =>
	renderToStaticMarkup(
		<DiscoveryPage projects={[]} onOpen={() => {}} readOnly={readOnly} />,
	);

test("the page says it is read-only and shows no search, no link import and no key button", () => {
	const html = page(true);
	expect(html).toContain('data-testid="discovery-read-only"');
	expect(html).toContain(READ_ONLY_NOTICE);
	for (const writes of [
		"레퍼런스 검색어",
		"가져올 영상 링크",
		"다른 곳에서 찾은 링크",
	])
		expect(html).not.toContain(writes);
	expect(html).not.toContain('type="submit"');
	// the three tabs are there to read (#2196)
	for (const id of ["found", "saved", "accounts"])
		expect(html).toContain(`data-testid="discovery-tab-${id}"`);
});

test("on the Mac the same page has the search and the link import and no such notice", () => {
	const html = page(false);
	expect(html).not.toContain("discovery-read-only");
	expect(html).toContain("레퍼런스 검색어");
	expect(html).toContain("다른 곳에서 찾은 링크 가져오기");
});

test("the tabs say no number before the lists are read", () => {
	const html = page(false);
	expect(
		["found", "saved", "accounts"].map((id) =>
			new RegExp(`data-testid="discovery-tab-${id}"[^>]*>(.*?)</button>`)
				.exec(html)?.[1]
				?.replace(/<[^>]*>/g, ""),
		),
	).toEqual(["찾은 후보", "저장한 후보", "팔로우 계정"]);
});

const account: AccountView = {
	id: "youtube:UCFixtureChannel00000001",
	platform: "youtube",
	account_id: "UCFixtureChannel00000001",
	name: "fixture",
	profile_url: "https://www.youtube.com/channel/UCFixtureChannel00000001",
	created_at: "2026-11-24T00:00:00.000Z",
	checked_at: "2026-12-08T00:00:00.000Z",
	attempted_at: null,
	added: 2,
	error: null,
	mode: "feed",
	ready: true,
	candidates: 2,
	next_auto_at: null,
};
const accounts = (readOnly: boolean) =>
	renderToStaticMarkup(
		<FollowedAccounts
			readOnly={readOnly}
			accounts={[account]}
			selected={null}
			busy={false}
			onSelect={() => {}}
			onFollow={async () => true}
			onRefresh={() => {}}
			onUnfollow={() => {}}
			notice=""
		/>,
	);

test("followed accounts in read-only: the list and the profile link, no form, no refresh, no unfollow", () => {
	const html = accounts(true);
	expect(html).toContain(`data-testid="follow-account-${account.id}"`);
	expect(html).toContain(`data-testid="follow-open-${account.id}"`);
	for (const writes of [
		"follow-link",
		"follow-add",
		"follow-refresh-",
		"follow-remove-",
	])
		expect(html).not.toContain(writes);
	const mac = accounts(false);
	for (const writes of [
		"follow-link",
		"follow-add",
		"follow-refresh-",
		"follow-remove-",
	])
		expect(mac).toContain(writes);
});

test("a card without a picture says so; with one it draws an image or the clip's first frame", () => {
	const none = renderToStaticMarkup(
		<CandidateThumb candidate={{ thumbnail_url: null }} />,
	);
	expect(none).toContain("미리보기 없음");
	const image = renderToStaticMarkup(
		<CandidateThumb
			candidate={{
				thumbnail_url: null,
				preview: {
					kind: "image",
					url: "/api/discover/candidates/x/thumbnail?f=a.png",
				},
			}}
		/>,
	);
	expect(image).toContain('data-picture="image"');
	expect(image).toContain('src="/api/discover/candidates/x/thumbnail?f=a.png"');
	const video = renderToStaticMarkup(
		<CandidateThumb
			candidate={{
				thumbnail_url: null,
				preview: { kind: "video", url: "/api/projects/p/media/a" },
			}}
		/>,
	);
	expect(video).toContain('data-picture="video"');
	expect(video).toContain('src="/api/projects/p/media/a#t=0.1"');
	expect(video).toContain('preload="metadata"');
});
