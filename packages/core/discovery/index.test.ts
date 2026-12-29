import { expect, test } from "bun:test";
import {
	clearApiData,
	DISCOVERY_DETAIL_FIELDS,
	discoveryIdOfUrl,
	discoveryPlatformOfHost,
	importedCandidate,
	isShareLink,
} from "./index.ts";

// The id a downloaded reference's link is matched to a candidate by (glossary 받은 자리): the same platform and video id
// whatever the spelling of the link, and never an error for a link that is not a candidate's.
test("discoveryIdOfUrl is the candidate id of a public video link, whatever its spelling", () => {
	const id = "youtube:abcdefghijk";
	for (const url of [
		"https://www.youtube.com/shorts/abcdefghijk",
		"https://youtu.be/abcdefghijk?feature=share",
		"https://www.youtube.com/watch?v=abcdefghijk&t=3",
		"https://m.youtube.com/watch?v=abcdefghijk",
	])
		expect(discoveryIdOfUrl(url)).toBe(id);
	expect(importedCandidate("https://youtu.be/abcdefghijk").id).toBe(id);
	expect(discoveryIdOfUrl("https://www.instagram.com/reels/ABC_123/?x=1")).toBe(
		"instagram:ABC_123",
	);
	expect(
		discoveryIdOfUrl("https://www.tiktok.com/@someone/video/123456?x=1"),
	).toBe("tiktok:123456");
});

// people copy a reel's address from a profile, with the account before `reel`
test("an Instagram reel under its account is the same video; a photo post and a share link stay refused", () => {
	for (const url of [
		"https://www.instagram.com/fixture.account/reel/ABC_123/",
		"https://instagram.com/fixture_account/reels/ABC_123?igsh=x",
	]) {
		expect(discoveryIdOfUrl(url), url).toBe("instagram:ABC_123");
		expect(importedCandidate(url).url, url).toBe(
			"https://www.instagram.com/reel/ABC_123/",
		);
	}
	for (const url of [
		"https://www.instagram.com/fixture_account/p/ABC_123/",
		"https://www.instagram.com/p/ABC_123/",
		"https://www.instagram.com/tv/ABC_123/",
		"https://www.instagram.com/fixture_account/reel/ABC_123/comments/",
		"https://www.instagram.com/a/b/reel/ABC_123/",
		"https://www.instagram.com/share/reel/BAabc",
		"https://www.instagram.com/s/reel/BAabc",
		"https://www.instagram.com/reels/audio/123456/",
	])
		expect(discoveryIdOfUrl(url), url).toBeUndefined();
});

test("discoveryIdOfUrl never throws on a link that is no candidate's", () => {
	for (const bad of [
		undefined,
		null,
		42,
		"",
		"not a link",
		"https://example.com/watch?v=abc",
		"https://youtube.com.evil.test/shorts/abcdefghijk",
		"file:///etc/passwd",
		Object.assign(new URL("https://www.youtube.com/watch?v=abcdefghijk"), {
			username: "fixture",
		}).href,
	])
		expect(discoveryIdOfUrl(bad)).toBeUndefined();
});

test("every accepted long Instagram or TikTok link normalizes to a reusable URL", () => {
	for (const [short, canonical] of [
		["http://instagram.com/reel/", "https://www.instagram.com/reel/"],
		["http://tiktok.com/@a/video/", "https://www.tiktok.com/@a/video/"],
	] as const) {
		const suffix = canonical.includes("instagram") ? "/" : "";
		const id = "1".repeat(2000 - canonical.length - suffix.length);
		const candidate = importedCandidate(short + id);
		expect(candidate.url.length).toBe(2000);
		expect(discoveryIdOfUrl(candidate.url)).toBe(candidate.id);
		expect(() => importedCandidate(`${short}${id}1`)).toThrow(/too long/);
	}
});

// 247f6a2e5 (#1211): when an API observation expires, only the fields owned by that source are replaced.
test("expiring any subset of API detail fields restores the matching external values exactly once", () => {
	const api = {
		title: "API",
		creator: "Channel A",
		duration_s: 12,
		published_at: "2026-01-01",
		thumbnail_url: "https://example.com/api.jpg",
	};
	const imported = {
		title: "External",
		creator: "Channel B",
		duration_s: 20,
		published_at: "2025-12-30",
		thumbnail_url: "https://example.com/other.jpg",
	};
	for (let mask = 0; mask < 1 << DISCOVERY_DETAIL_FIELDS.length; mask++) {
		const fields = DISCOVERY_DETAIL_FIELDS.filter((_, i) => mask & (1 << i));
		const candidate = importedCandidate("https://youtu.be/abcdefghijk");
		Object.assign(candidate, api);
		candidate.api_data = {
			provider: "youtube-data-api",
			fetched_at: "2026-02-01T00:00:00Z",
			fields,
		};
		candidate.external = {
			metrics: candidate.metrics,
			evidence: candidate.evidence,
			details: imported,
		};
		clearApiData(candidate, "expired");
		for (const field of DISCOVERY_DETAIL_FIELDS) {
			expect(candidate[field], JSON.stringify({ fields, field })).toBe(
				fields.includes(field) ? imported[field] : api[field],
			);
		}
		expect(candidate.external).toBeUndefined();
		const expired = structuredClone(candidate);
		clearApiData(candidate, "expired again");
		expect(candidate).toEqual(expired);
	}
});

test("a short share link is told from a video page", () => {
	for (const url of [
		"https://vm.tiktok.com/fake123/",
		"https://vt.tiktok.com/fake123/",
		"https://www.tiktok.com/t/fake123/",
		"https://www.instagram.com/share/reel/BAabc",
		"https://instagram.com/s/aGlnaA",
	]) {
		expect(isShareLink(url), url).toBe(true);
		expect(discoveryIdOfUrl(url), url).toBeUndefined();
	}
	for (const url of [
		"https://www.tiktok.com/@someone/video/123456",
		"https://www.instagram.com/reel/ABC_123/",
		"https://youtu.be/abcdefghijk",
		"https://example.com/share/1",
		"not a link",
		undefined,
	])
		expect(isShareLink(url), String(url)).toBe(false);
});

test("discoveryPlatformOfHost knows the hosts video pages are read from, and no other", () => {
	expect(discoveryPlatformOfHost("WWW.YouTube.com")).toBe("youtube");
	expect(discoveryPlatformOfHost("m.tiktok.com")).toBe("tiktok");
	expect(discoveryPlatformOfHost("www.instagram.com")).toBe("instagram");
	for (const host of ["music.youtube.com", "vm.tiktok.com", "facebook.com"])
		expect(discoveryPlatformOfHost(host), host).toBeUndefined();
});
