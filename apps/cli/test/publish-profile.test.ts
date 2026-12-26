// What `publish channels` prints of a channel's own description (glossary 채널 설명, #1548): the service's words with
// control characters removed, the reason when there are none, and a long text cut in the listing (JSON keeps it all).
import { describe, expect, test } from "bun:test";
import { channelBlock } from "../src/publish.ts";

const row = (profile?: {
	description: string | null;
	fetchedAt: string;
	unavailable?: string;
	verified?: boolean;
	link?: string;
}) => ({
	id: "ch_1",
	platform: "youtube",
	name: "Global",
	connected: true,
	...(profile ? { profile } : {}),
});
const AT = "2026-11-19T10:00:00.000Z";

describe("channelBlock", () => {
	test("shows the description under the channel line", () => {
		const text = channelBlock(
			row({ description: "Global channel for developers", fetchedAt: AT }),
		);
		const [line, desc] = text.split("\n");
		expect(line).toContain("Global");
		expect(desc).toContain("Global channel for developers");
		expect(desc).toContain(AT);
	});

	test("control characters from the service never reach the terminal", () => {
		const text = channelBlock(
			row({
				description: "hello\u001b[31m red\u0007 bell\r\nnext\u009b line",
				fetchedAt: AT,
			}),
		);
		const stray = [...text].filter((ch) => {
			const c = ch.codePointAt(0) ?? 0;
			return (c < 32 && c !== 10) || (c >= 127 && c <= 159);
		});
		expect(stray).toEqual([]);
		expect(text).toContain("hello");
		expect(text.split("\n")).toHaveLength(2);
	});

	test("says why there is none: not read yet, none set, or a scope the connection lacks", () => {
		expect(channelBlock(row())).toContain("publish profile");
		expect(channelBlock(row({ description: null, fetchedAt: AT }))).toContain(
			"the service has none",
		);
		expect(
			channelBlock(
				row({
					description: null,
					fetchedAt: AT,
					unavailable: "needs user.info.profile",
				}),
			),
		).toContain("needs user.info.profile");
	});

	test("a long description is cut in the listing", () => {
		const text = channelBlock(
			row({ description: "word ".repeat(300), fetchedAt: AT }),
		);
		expect(text).toContain("--json has all of it");
		expect(text.length).toBeLessThan(700);
	});

	test("TikTok's verified mark and profile link print under the description (#1871), controls removed", () => {
		const text = channelBlock({
			...row({
				description: "숏폼 채널",
				fetchedAt: AT,
				verified: true,
				link: "https://www.tiktok.com/@fake\u001b[31m",
			}),
			platform: "tiktok",
		});
		const lines = text.split("\n");
		expect(lines).toHaveLength(4);
		expect(lines[1]).toContain("숏폼 채널");
		expect(lines[2]).toBe("    verified: yes");
		expect(lines[3]).toContain("profile: https://www.tiktok.com/@fake");
		expect(text).not.toContain("\u001b");
		// no bio but a mark and a link: both still print, and an unverified account says no
		const bare = channelBlock(
			row({
				description: null,
				fetchedAt: AT,
				verified: false,
				link: "https://www.tiktok.com/@x",
			}),
		);
		expect(bare).toContain("the service has none");
		expect(bare).toContain("verified: no");
		expect(bare).toContain("profile: https://www.tiktok.com/@x");
		// a service that gives neither prints neither
		expect(
			channelBlock(row({ description: "x", fetchedAt: AT })),
		).not.toContain("verified");
	});
});
