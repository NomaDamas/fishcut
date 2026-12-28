// The link yt-dlp leaves on a downloaded reference (`webpage_url`, kept as `source_url`) is what ties it to a saved
// candidate (glossary 받은 자리, #1655): `discoveryIdOfUrl` must read the pages yt-dlp names for the three platforms a
// candidate can come from. The info files here have the shape yt-dlp writes, with made-up ids.
import { expect, test } from "bun:test";
import { discoveryIdOfUrl } from "../../discovery/index.ts";
import { cleanFacts } from "./download.ts";
import { factsFromInfo } from "./yt-dlp.ts";

const idOf = (webpage_url: string, asked = "https://example.com/asked") =>
	discoveryIdOfUrl(
		cleanFacts(factsFromInfo({ webpage_url, title: "t" }, asked), asked)
			.source_url,
	);

test("the page yt-dlp names for a YouTube, Instagram or TikTok video is that video's candidate id", () => {
	expect(idOf("https://www.youtube.com/watch?v=abcdefghijk")).toBe(
		"youtube:abcdefghijk",
	);
	expect(idOf("https://www.instagram.com/reel/ABC_123/")).toBe(
		"instagram:ABC_123",
	);
	expect(
		idOf("https://www.tiktok.com/@someone/video/7312345678901234567"),
	).toBe("tiktok:7312345678901234567");
});

test("without a page link in the info file the link that was asked for is used, in any spelling", () => {
	const asked = "https://youtu.be/abcdefghijk?feature=share";
	expect(
		discoveryIdOfUrl(
			cleanFacts(factsFromInfo({ title: "t" }, asked), asked).source_url,
		),
	).toBe("youtube:abcdefghijk");
});

test("a page that is no candidate's link (a post, not a reel) is not tied to one", () => {
	expect(idOf("https://www.instagram.com/p/ABC_123/")).toBeUndefined();
});
