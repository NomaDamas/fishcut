import { expect, test } from "bun:test";
import {
	DISCOVERY_THUMBNAIL_ORIGINS,
	sanitizeDiscoveryThumbnail,
} from "./index.ts";

test("thumbnail metadata accepts only exact trusted HTTPS image origin", () => {
	expect(DISCOVERY_THUMBNAIL_ORIGINS).toEqual(["https://i.ytimg.com"]);
	expect(
		sanitizeDiscoveryThumbnail(
			"https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
		),
	).toBe("https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg");
	for (const url of [
		"https://i.ytimg.com.evil.test/a.jpg",
		Object.assign(new URL("https://i.ytimg.com/a.jpg"), { username: "fixture" })
			.href,
		"https://i.ytimg.com:444/a.jpg",
		"http://i.ytimg.com/a.jpg",
		"https://127.0.0.1/a.jpg",
		"https://example.com/a.jpg",
		"data:image/png,foo",
		"javascript:alert(1)",
		null,
	])
		expect(sanitizeDiscoveryThumbnail(url)).toBeNull();
});
