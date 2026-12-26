// The list of where to get free sounds (#1224): every entry is complete and its links are https, so the sound panel and
// the settings section can draw it without checks, and every key a search source needs is a key the key service knows.
import { describe, expect, test } from "bun:test";
import apiKeys from "../providers/api-keys.json" with { type: "json" };
import {
	AUDIO_SOURCES,
	audioSourcesOf,
	visualSourcesOf,
} from "./audio-sources.ts";

describe("audio sources", () => {
	test("ids are unique and each entry has a name, an https link and a one-line condition", () => {
		expect(new Set(AUDIO_SOURCES.map((s) => s.id)).size).toBe(
			AUDIO_SOURCES.length,
		);
		for (const s of AUDIO_SOURCES) {
			expect(s.name).not.toBe("");
			expect(s.url).toMatch(/^https:\/\//);
			expect(s.condition).not.toBe("");
			expect(s.condition).not.toContain("\n");
			expect(["manual", "api"]).toContain(s.kind);
			expect(s.media.length).toBeGreaterThan(0);
			for (const m of s.media) expect(["audio", "image", "video"]).toContain(m);
		}
	});

	test("the first manual sources are the ones the user asked for", () => {
		expect(audioSourcesOf("manual").map((s) => s.id)).toEqual([
			"youtube-audio-library",
			"mixkit",
			"pixabay-music",
			"incompetech",
		]);
	});

	test("search sources name their provider; a needed key has a signup page and a known key name", () => {
		const api = audioSourcesOf("api");
		// 6312d0982 (#1224): Openverse audio points to the registration operation, while its keyless image panel has no key link.
		for (const s of [...api, ...visualSourcesOf("api")]) {
			if (s.provider === "openverse")
				expect(new URL(s.key_signup_url ?? "").hash).toBe(
					"#tag/auth/operation/register",
				);
			if (s.provider === "openverse-images")
				expect(s.key_signup_url).toBeUndefined();
		}
		// Coverr music (#1270): the same key as the Coverr videos, non-commercial
		expect(api.map((s) => s.provider)).toEqual([
			"openverse",
			"freesound",
			"coverr-audio",
		]);
		for (const s of api) {
			expect(typeof s.key_required).toBe("boolean");
			expect(s.key_signup_url).toMatch(/^https:\/\//);
			if (s.key_required) {
				expect(Object.keys(apiKeys)).toContain(s.key_name ?? "");
			}
		}
		for (const s of audioSourcesOf("manual")) {
			expect(s.provider).toBeUndefined();
			expect(s.key_signup_url).toBeUndefined();
		}
	});

	test("picture and video sources (#1258): the search sources the user named, each key a key the key service knows", () => {
		expect(visualSourcesOf("api").map((s) => [s.provider, s.media])).toEqual([
			["openverse-images", ["image"]],
			["wikimedia-commons", ["image", "video"]],
			["pexels", ["image", "video"]],
			["pixabay", ["image", "video"]],
			// NASA Images (keyless, NASA media guidelines: credit NASA, no endorsement)
			["nasa-images", ["image", "video"]],
			// the Coverr API (decided 2026-11-16): off until the person's key, non-commercial
			["coverr", ["video"]],
		]);
		// 1aa98c769 (#1258): every keyless visual provider omits both key fields.
		for (const s of visualSourcesOf("api")) {
			if (s.key_required) {
				expect(s.key_signup_url).toMatch(/^https:\/\//);
				expect(Object.keys(apiKeys)).toContain(s.key_name ?? "");
			} else {
				// a source with no key at all names no key and no key page
				expect(s.key_name).toBeUndefined();
				expect(s.key_signup_url).toBeUndefined();
			}
		}
		// no sound list shows a picture source, and the other way round
		for (const s of audioSourcesOf("api")) expect(s.media).toContain("audio");
		// the Coverr site stays a manual source too (lead 2026-11-16): its downloads are commercial-use, unlike the API's
		expect(visualSourcesOf("manual").map((s) => s.id)).toEqual([
			"mixkit-video",
			"coverr-site",
		]);
	});
});

// 10d4f7ac6, 718d1a929 and ac7e73bde: the original manual website entry survives alongside the opt-in API entries.
test("each Coverr source exposes the usage condition for its actual download route", () => {
	for (const [sources, kind, expectedIds] of [
		[visualSourcesOf("manual"), "manual", ["coverr-site"]],
		[visualSourcesOf("api"), "api", ["coverr"]],
		[audioSourcesOf("api"), "api", ["coverr-audio"]],
		[audioSourcesOf("manual"), "manual", []],
	] as const) {
		const rows = sources.filter((s) => new URL(s.url).hostname === "coverr.co");
		expect(rows.map((s) => s.id)).toEqual([...expectedIds]);
		for (const s of rows) {
			if (kind === "api") {
				expect(s.key_required).toBe(true);
				expect(s.key_name).toBe("COVERR_API_KEY");
				expect(s.condition).toContain("비상업");
			} else {
				expect(s.key_name).toBeUndefined();
				expect(s.condition).toContain("상업 이용 가능");
			}
		}
	}
});
