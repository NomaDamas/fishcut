// The reference discovery page's own rules: when the download action shows, when an external observation gets a card
// line, which search is the latest, what the 임시 후보 tab lists, which picture a card draws (#2150) and which reference of
// a project is already a candidate's video (#2196). The page in a real window is reference-discovery.e2e.test.ts.
import { expect, test } from "bun:test";
import {
	DISCOVERY_IMPORT_PROVIDER,
	type DiscoveryCandidateView,
	type DiscoverySearch,
	importedCandidate,
} from "@fishcut/core/discovery";
import type { Asset } from "@fishcut/core/document";
import {
	cardPicture,
	latestSearch,
	referenceOfCandidate,
	temporaryCandidates,
} from "../src/pages/projects/lib/discovery-views.ts";
import {
	downloadable,
	externalNumbers,
} from "../src/pages/projects/ui/DiscoveryPage.tsx";

test("a candidate whose video is gone (no link) offers no download", () => {
	// 247f6a2e5 (#1211): a download is offered only for a video with a usable address, regardless of its remaining metadata.
	for (const platformUrl of [
		"https://www.youtube.com/watch?v=abcdefghijk",
		"https://www.instagram.com/reel/Fixture/",
		"https://www.tiktok.com/@fixture/video/7000000000000000001",
	]) {
		const candidate = importedCandidate(platformUrl);
		for (const title of ["", "saved reference", "점검 영상"]) {
			for (const value of ["", " ", "\t", "pending clip", platformUrl]) {
				const row = { ...candidate, title, url: value };
				expect(downloadable(row)).toBe(value === platformUrl);
			}
		}
	}
	const c = importedCandidate("https://www.youtube.com/watch?v=abcdefghijk");
	expect(downloadable(c)).toBe(true);
	expect(downloadable({ url: "" })).toBe(false);
	expect(downloadable({ url: "javascript:alert(1)" })).toBe(false);
});

test("an external observation with only labelled fields gets no card line", () => {
	const c = importedCandidate("https://www.youtube.com/watch?v=abcdefghijk");
	expect(externalNumbers(c)).toBe(false);
	c.external = {
		metrics: c.metrics,
		evidence: c.evidence,
		details: { title: "Agent title" },
	};
	expect(externalNumbers(c)).toBe(false);
	c.external = {
		metrics: { ...c.metrics, views: 777, observed_at: "2026-11-14T00:00:00Z" },
		evidence: c.evidence,
	};
	expect(externalNumbers(c)).toBe(true);
});

// #2150: what the page makes of the daemon's answers.
const search = (id: string, provider: string): DiscoverySearch => ({
	id,
	query: provider === DISCOVERY_IMPORT_PROVIDER ? "외부 후보 가져오기" : id,
	platform: "youtube",
	period: "all",
	provider,
	status: "completed",
	candidate_ids: [],
	error: null,
	created_at: "2026-12-08T00:00:00.000Z",
	completed_at: "2026-12-08T00:00:00.000Z",
});

test("a link import is not the latest search: the last real search keeps the search box and the status line", () => {
	const searches = [
		search("import-2", DISCOVERY_IMPORT_PROVIDER),
		search("import-1", DISCOVERY_IMPORT_PROVIDER),
		search("real", "youtube-data-api"),
	];
	expect(latestSearch(searches)?.id).toBe("real");
	expect(latestSearch(searches.slice(0, 2))).toBeUndefined();
	expect(latestSearch([])).toBeUndefined();
});

test("임시 후보 holds every unsaved candidate, newest first, so a later import hides none of the earlier ones", () => {
	const row = (id: string, updated_at: string): DiscoveryCandidateView => ({
		...importedCandidate(`https://www.instagram.com/reel/${id}/`),
		updated_at,
	});
	// the daemon answers in the order it holds them; the page puts the newest first
	const pool = [
		row("old", "2026-12-02T00:00:00.000Z"),
		row("newest", "2026-12-08T00:00:00.000Z"),
		row("middle", "2026-12-07T00:00:00.000Z"),
	];
	const listed = temporaryCandidates(pool);
	expect(listed.map((c) => c.source_id)).toEqual(["newest", "middle", "old"]);
	// the answer is not changed in place
	expect(pool.map((c) => c.source_id)).toEqual(["old", "newest", "middle"]);
	// an import that comes after: all four are there
	expect(
		temporaryCandidates([
			...pool,
			row("later", "2026-12-09T00:00:00.000Z"),
		]).map((c) => c.source_id),
	).toEqual(["later", "newest", "middle", "old"]);
});

test("a card's picture: the YouTube address, else the daemon's own preview, never a CDN address of another platform", () => {
	const ig = importedCandidate("https://www.instagram.com/reel/Fixture/");
	expect(cardPicture(ig)).toBeNull();
	expect(
		cardPicture({
			thumbnail_url: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
			preview: { kind: "video", url: "/api/projects/p/media/a" },
		}),
	).toEqual({
		kind: "image",
		src: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
	});
	expect(
		cardPicture({
			thumbnail_url: null,
			preview: {
				kind: "image",
				url: "/api/discover/candidates/x/thumbnail?f=a.png",
			},
		}),
	).toEqual({
		kind: "image",
		src: "/api/discover/candidates/x/thumbnail?f=a.png",
	});
	expect(
		cardPicture({
			thumbnail_url: null,
			preview: { kind: "video", url: "/api/projects/p/media/a" },
		}),
	).toEqual({ kind: "video", src: "/api/projects/p/media/a" });
	// a preview that is not on the page's own origin is not used, and neither is a script address
	for (const url of [
		"https://scontent.cdninstagram.com/a.jpg",
		"//evil.test/a.jpg",
		"javascript:alert(1)",
	])
		expect(
			cardPicture({ thumbnail_url: null, preview: { kind: "image", url } }),
		).toBeNull();
	expect(
		cardPicture({ thumbnail_url: "javascript:alert(1)", preview: undefined }),
	).toBeNull();
});

test("가져가 분석 finds the project's reference of the same video by platform and video id, from the document's assets", () => {
	// #2199 review: pressing 가져가 분석 again must not download the same video into the same project a second time
	const candidate = importedCandidate(
		"https://www.youtube.com/shorts/abcdefghijk",
	);
	const reference = (
		id: string,
		source_url?: string,
		kind = "reference",
	): Asset => ({
		id,
		kind,
		props: source_url === undefined ? {} : { source_url },
	});
	// the site's own link form differs from the candidate's: the same video still
	expect(
		referenceOfCandidate(
			{
				assets: [
					reference(
						"asset_other",
						"https://www.youtube.com/watch?v=zzzzzzzzzzz",
					),
					reference(
						"asset_same",
						"https://www.youtube.com/watch?v=abcdefghijk",
					),
				],
			},
			candidate,
		)?.id,
	).toBe("asset_same");
	// none: another video, a reference put in from a file (no source_url), a video clip of the same link (not a reference)
	expect(
		referenceOfCandidate(
			{
				assets: [
					reference(
						"asset_other",
						"https://www.youtube.com/watch?v=zzzzzzzzzzz",
					),
					reference("asset_file"),
					reference(
						"asset_clip",
						"https://www.youtube.com/watch?v=abcdefghijk",
						"video",
					),
				],
			},
			candidate,
		),
	).toBeUndefined();
	// a reference deleted from the document is gone, whatever the candidate's 받은 자리 still says
	expect(
		referenceOfCandidate({ assets: [] }, {
			...candidate,
			downloads: [{ project_dir: "/p", asset_id: "asset_same" }],
		} as typeof candidate),
	).toBeUndefined();
});
