import { describe, expect, test } from "bun:test";
import {
	checkedThumbnailAddress,
	classifyImageStatus,
	classifyToolFailure,
	isThumbnailPlatform,
	THUMBNAIL_REASONS,
	thumbnailArgs,
	thumbnailFromOutput,
} from "./thumbnail-fetch.ts";

describe("the picture hosts a card picture may come from", () => {
	test("https on a name under the platform's own picture hosts is fine, and nothing else", () => {
		const good: [Parameters<typeof checkedThumbnailAddress>[0], string][] = [
			["tiktok", "https://p16-common-sign.tiktokcdn.com/obj/a.jpg?x=1"],
			["tiktok", "https://p19.tiktokcdn-us.com/a.jpeg"],
			["instagram", "https://scontent-lax3-1.cdninstagram.com/v/t51/a.jpg"],
			["instagram", "https://scontent.xx.fbcdn.net/v/a.jpg"],
		];
		for (const [platform, address] of good)
			expect(checkedThumbnailAddress(platform, address)?.href).toBe(address);
		const bad: [Parameters<typeof checkedThumbnailAddress>[0], unknown][] = [
			// not https
			["tiktok", "http://p16.tiktokcdn.com/a.jpg"],
			// the bare suffix is not a name under it, and a suffix of a longer name is not the suffix
			["tiktok", "https://tiktokcdn.com/a.jpg"],
			["tiktok", "https://nottiktokcdn.com/a.jpg"],
			["tiktok", "https://p16.tiktokcdn.com.evil.example/a.jpg"],
			["tiktok", "https://evil.example/p16.tiktokcdn.com/a.jpg"],
			["tiktok", "https://evil.example/?u=https://p16.tiktokcdn.com/a.jpg"],
			// the other platform's hosts, and the platform's own page
			["tiktok", "https://scontent.cdninstagram.com/a.jpg"],
			["instagram", "https://p16.tiktokcdn.com/a.jpg"],
			["instagram", "https://www.instagram.com/reel/abc/"],
			["tiktok", "https://www.tiktok.com/@a/video/1"],
			// a port, white space, a control character, not an address, not a text
			["tiktok", "https://p16.tiktokcdn.com:8443/a.jpg"],
			["tiktok", "https://p16.tiktokcdn.com/a b.jpg"],
			["tiktok", "https://p16.tiktokcdn.com/a\u0007.jpg"],
			["tiktok", "not an address"],
			["tiktok", ""],
			["tiktok", undefined],
			["tiktok", 7],
			["tiktok", `https://p16.tiktokcdn.com/${"a".repeat(4001)}`],
		];
		for (const [platform, address] of bad)
			expect(checkedThumbnailAddress(platform, address)).toBeNull();
	});

	test("an address with a user name is refused, however the host looks", () => {
		const url = new URL("https://p16.tiktokcdn.com/a.jpg");
		url.username = "someone";
		url.password = "secret";
		expect(checkedThumbnailAddress("tiktok", url.href)).toBeNull();
		url.password = "";
		expect(checkedThumbnailAddress("tiktok", url.href)).toBeNull();
	});

	test("only TikTok and Instagram have a picture to fetch", () => {
		expect(isThumbnailPlatform("tiktok")).toBe(true);
		expect(isThumbnailPlatform("instagram")).toBe(true);
		expect(isThumbnailPlatform("youtube")).toBe(false);
		expect(isThumbnailPlatform(undefined)).toBe(false);
	});
});

describe("what yt-dlp is asked and what it printed", () => {
	test("one link, last, after `--`: no cookies, no login, no video, no playlist, no config", () => {
		const link = "https://www.tiktok.com/@a/video/1";
		const args = thumbnailArgs(link);
		expect(args).toEqual([
			"--ignore-config",
			"--no-playlist",
			"--skip-download",
			"--print",
			"thumbnail",
			"--",
			link,
		]);
		expect(args.at(-1)).toBe(link);
		expect(args.at(-2)).toBe("--");
		for (const word of ["cookies", "username", "password", "netrc", "-o", "-f"])
			expect(args.join(" ")).not.toContain(`--${word}`);
		// a link that looks like an option stays the last word, after `--`
		expect(thumbnailArgs("--exec=x").slice(-2)).toEqual(["--", "--exec=x"]);
	});

	test("the first non-empty line is the address; NA, nothing and a host that is not allowed are not", () => {
		const good = "https://p16.tiktokcdn.com/a.jpg?sig=1";
		expect(thumbnailFromOutput("tiktok", `${good}\n`)?.href).toBe(good);
		expect(
			thumbnailFromOutput("tiktok", `\n  ${good}  \nignored\n`)?.href,
		).toBe(good);
		expect(thumbnailFromOutput("tiktok", "NA\n")).toBeNull();
		expect(thumbnailFromOutput("tiktok", "")).toBeNull();
		expect(thumbnailFromOutput("tiktok", "\n\n")).toBeNull();
		expect(
			thumbnailFromOutput("tiktok", "https://evil.example/a.jpg\n"),
		).toBeNull();
		// only the first line counts: an allowed address on a later line does not rescue an unfit first one
		expect(thumbnailFromOutput("tiktok", `NA\n${good}\n`)).toBeNull();
		expect(thumbnailFromOutput("instagram", `${good}\n`)).toBeNull();
	});
});

describe("what a refusal is called", () => {
	test("429, rate limit, login, cookies, 403 and a check are a refusal by yt-dlp's words (not yet a pause); a link's own failure is not", () => {
		const pause = (text: string) => classifyToolFailure(text);
		expect(pause("ERROR: HTTP Error 429: Too Many Requests")).toEqual({
			kind: "refusal",
			reason: "rate_limited",
		});
		// Instagram's own words for it
		expect(
			pause(
				"ERROR: [Instagram] x: Requested content is not available, rate-limit reached or login required. Use --cookies-from-browser or --cookies for the authentication.",
			),
		).toEqual({ kind: "refusal", reason: "rate_limited" });
		expect(pause("ERROR: [Instagram] x: login required")).toEqual({
			kind: "refusal",
			reason: "login_required",
		});
		expect(pause("ERROR: this video requires you to sign in")).toEqual({
			kind: "refusal",
			reason: "login_required",
		});
		expect(pause("Use --cookies-from-browser")).toEqual({
			kind: "refusal",
			reason: "login_required",
		});
		expect(
			pause("ERROR: Unable to download webpage: HTTP Error 403: Forbidden"),
		).toEqual({
			kind: "refusal",
			reason: "blocked",
		});
		expect(pause("the site asked for a CAPTCHA challenge")).toEqual({
			kind: "refusal",
			reason: "blocked",
		});
		for (const own of [
			"ERROR: [TikTok] 1: Video not available",
			"ERROR: This video is private",
			"ERROR: Unsupported URL: https://example.com",
			"",
		])
			expect(pause(own)).toEqual({ kind: "item", reason: "tool_failed" });
	});

	test("a picture server's 429 and 403 pause the platform, any other status is the picture's own", () => {
		expect(classifyImageStatus(429)).toEqual({
			kind: "pause",
			reason: "rate_limited",
		});
		expect(classifyImageStatus(403)).toEqual({
			kind: "pause",
			reason: "blocked",
		});
		for (const status of [404, 410, 500, 502])
			expect(classifyImageStatus(status)).toEqual({
				kind: "item",
				reason: "fetch_failed",
			});
	});

	test("every reason has a sentence, and none of them carries an address or a tool's words", () => {
		for (const [code, sentence] of Object.entries(THUMBNAIL_REASONS)) {
			expect(sentence.length).toBeGreaterThan(5);
			expect(sentence).not.toContain("http");
			expect(code).toMatch(/^[a-z_]+$/);
		}
	});
});
