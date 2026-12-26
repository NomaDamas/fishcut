// The publish review as the person reads it (glossary 게시: the person approves a review by reading its lines, and only the
// same review's hash starts the upload). Every value that goes out, or does not go out, must show as it really is, and the
// words keep the line breaks the service gets (#1695). The wire side of the same promise (the lines against what the fake
// services received) is in publishing.test.ts.
import { describe, expect, test } from "bun:test";
import {
	type Channel,
	type FileInfo,
	type Platform,
	type PublishRequest,
	review,
	sentPrivacy,
} from "../index.ts";

const channel = (platform: Platform): Channel => ({
	id: `ch-${platform}`,
	platform,
	name: `My ${platform}`,
	account: { id: "acct-1", title: "Account One" },
	createdAt: "2026-11-25T00:00:00.000Z",
});
const file = (durationSeconds?: number): FileInfo => ({
	name: "short.mp4",
	bytes: 12345,
	sha256: "ab".repeat(32),
	...(durationSeconds === undefined ? {} : { durationSeconds }),
});
const copy = {
	title: "A short",
	description: "Words that go out.",
	tags: ["a", "b"],
	pinnedComment: "",
};
/** A description that lists links, the way the issue's live posts did. */
const links = {
	...copy,
	description:
		"Links:\n- A: https://a.example\n- B: https://b.example\n\nThanks",
	tags: ["a"],
};
const request = (
	platform: Platform,
	extra: Partial<PublishRequest> = {},
): PublishRequest => ({
	channel: channel(platform),
	copy,
	privacy: "private",
	madeForKids: false,
	containsSyntheticMedia: false,
	...extra,
});
const directPost: NonNullable<PublishRequest["tiktok"]> = {
	mode: "direct",
	settings: {
		privacyLevel: "PUBLIC_TO_EVERYONE",
		consent: true,
		allowComment: true,
		allowDuet: false,
		allowStitch: false,
	},
};
// 790b07f71: only YouTube sends a category; choosing its default explicitly is the same review.
test("review identity tracks the effective category for each platform", () => {
	for (const platform of ["youtube", "instagram", "tiktok"] as const) {
		const base = request(platform);
		const plain = review(base, file()).hash;
		const seen = new Set<string>();
		for (const categoryId of ["1", "10", "15", "20", "22", "24", "28"]) {
			const changed = {
				...base,
				channel: { ...base.channel, defaults: { categoryId } },
			};
			const result = review(changed, file()).hash;
			expect(result === plain, `${platform}/${categoryId}`).toBe(
				platform !== "youtube" || categoryId === "22",
			);
			if (platform === "youtube") expect(seen.has(result)).toBe(false);
			seen.add(result);
		}
	}
});

// 70b4ad8a4: the stored privacy corresponds to each publication mode across every requested privacy.
test("records describe the privacy each publication mode actually sends", () => {
	for (const privacy of ["private", "unlisted", "public"] as const) {
		expect(sentPrivacy(request("instagram", { privacy }))).toBe("public");
		expect(sentPrivacy(request("youtube", { privacy }))).toBe(privacy);
		expect(sentPrivacy(request("tiktok", { privacy }))).toBe("private");
		for (const privacyLevel of [
			"SELF_ONLY",
			"MUTUAL_FOLLOW_FRIENDS",
			"PUBLIC_TO_EVERYONE",
		] as const) {
			const tiktok = {
				...directPost,
				mode: "direct" as const,
				settings: { ...directPost.settings, privacyLevel },
			};
			expect(sentPrivacy(request("tiktok", { privacy, tiktok }))).toBe(
				privacyLevel === "PUBLIC_TO_EVERYONE" ? "public" : "private",
			);
		}
	}
});

// 27134750d, c96e06fff: duration limits and the approval refer to the chosen Instagram delivery route.
test("the displayed route, review eligibility and approval agree on either side of the direct upload limit", () => {
	for (const platform of ["instagram", "youtube", "tiktok"] as const) {
		for (const seconds of [undefined, 15, 49.999, 50, 50.001, 60.5]) {
			const req = request(platform);
			const direct = review(req, file(seconds));
			const drive = review(req, file(seconds), { drive: true });
			expect(direct.delivery).toBe(platform === "instagram" ? "direct" : null);
			expect(drive.delivery).toBe(platform === "instagram" ? "drive" : null);
			expect(direct.hash === drive.hash).toBe(platform !== "instagram");
			expect(drive.problems).toEqual([]);
			if (platform === "instagram" && seconds !== undefined && seconds > 50) {
				expect(direct.problems).toEqual([
					expect.stringContaining("connect Google Drive"),
				]);
			} else {
				expect(direct.problems).toEqual([]);
			}
			expect(
				direct.lines.some((line) => line.startsWith("upload: direct")),
			).toBe(platform === "instagram");
			expect(
				drive.lines.some((line) =>
					line.startsWith("upload: through Google Drive"),
				),
			).toBe(platform === "instagram");
		}
	}
});

// fca56deaf: each mode describes its AI setting independently of YouTube's synthetic-media field.
test("the approval displays the platform's actual AI and synthetic-media fields for every setting", () => {
	for (const ai of [false, true]) {
		for (const synthetic of [false, true]) {
			const settings = { isAiGenerated: ai, containsSyntheticMedia: synthetic };
			for (const mode of ["instagram", "youtube", "inbox", "direct"] as const) {
				const platform =
					mode === "inbox" || mode === "direct" ? "tiktok" : mode;
				const result = review(
					request(platform, {
						...settings,
						...(mode === "direct" ? { tiktok: directPost } : {}),
					}),
					file(),
				);
				const labels = result.lines.filter((line) =>
					line.startsWith("ai generated:"),
				);
				if (mode === "youtube" && !ai) expect(labels).toEqual([]);
				else if (mode === "youtube" || mode === "inbox")
					expect(labels).toEqual([expect.stringContaining("not sent")]);
				else expect(labels).toEqual([`ai generated: ${ai ? "yes" : "no"}`]);
				expect(
					result.lines.filter((line) =>
						line.startsWith("contains synthetic media:"),
					),
				).toEqual(
					mode === "youtube"
						? [`contains synthetic media: ${synthetic ? "yes" : "no"}`]
						: [],
				);
			}
		}
	}
});

const linesOf = (
	req: PublishRequest,
	options: { drive?: boolean } = {},
): readonly string[] => review(req, file(30), options).lines;
/** The lines from `from` on, as long as they are indented: one block. */
const blockAt = (lines: readonly string[], from: string): string[] => {
	const at = lines.indexOf(from);
	expect(at, `no line "${from}" in ${JSON.stringify(lines)}`).toBeGreaterThan(
		-1,
	);
	const out: string[] = [];
	for (const l of lines.slice(at + 1)) {
		if (!l.startsWith(" ")) break;
		out.push(l);
	}
	return out;
};

describe("the approval hash does not move (#1695 changes the lines, not what is approved)", () => {
	// #1884: the old wire settings still hash identically. A legacy approval does not grant posting consent.
	const { consent: _consent, ...legacySettings } = directPost.settings;
	const legacy = { mode: "direct", settings: legacySettings } as const;
	test("a legacy direct approval cannot substitute for agreement to the TikTok policies", () => {
		const old = review(request("tiktok", { tiktok: legacy }), file(30));
		const agreed = review(request("tiktok", { tiktok: directPost }), file(30));
		expect(old.problems.join(" ")).toContain("tiktok_consent");
		expect(agreed.problems).toEqual([]);
		expect(old.hash).not.toBe(agreed.hash);
	});
	// computed on the tree before #1695: a hash that changes here invalidates every approval a pending 게시 예약 holds
	const cases: [string, PublishRequest, { drive?: boolean }, string][] = [
		[
			"YouTube, private",
			request("youtube"),
			{},
			"f2136277452c13bdc4e4db2f72ce06035c93ca573f8054d4530dda72682401b7",
		],
		[
			"YouTube, public, the AI flag asked",
			request("youtube", { privacy: "public", isAiGenerated: true }),
			{},
			"5e380e02a234373d285b3fd10fb9d01b9ec20fa4a3ced9bea1e67ca7d78f94e8",
		],
		[
			"YouTube, a description with line breaks",
			request("youtube", { copy: links }),
			{},
			"5bf897f8b54e05b52f7649a7e77514210fbbc11a22309edc4f0fef4f89f844e7",
		],
		[
			"Instagram, direct",
			request("instagram"),
			{},
			"88f90e1a215a62cdd53c0331345a1d41a810705f0365920bf659ad2c008d174a",
		],
		[
			"Instagram, through Drive",
			request("instagram"),
			{ drive: true },
			"5c430aaf4e9aab422d00507bfb70bdf083a0d92a4c83ec65e2666cd9d2f2537b",
		],
		[
			"Instagram, the AI label on",
			request("instagram", { isAiGenerated: true }),
			{},
			"dbc66f719d9ae0eecb2065f7a47269291368bf9c6bb5599a25d34af0c935de4c",
		],
		[
			"Instagram, privacy asked public",
			request("instagram", { privacy: "public" }),
			{},
			"99b0087a51c46411186b5a977222a5c442ed34d3451ec9cf654ed88cb44598c0",
		],
		[
			"Instagram, a caption with line breaks",
			request("instagram", { copy: links }),
			{},
			"e5d8f9b9c4520a212776fc992f49cf7d376c0a783ee81f3fffaff147b2642176",
		],
		[
			"TikTok, inbox draft",
			request("tiktok"),
			{},
			"829d7302ee32c4a24b06658bc2264b03ecc4398f94ef818090ecbe8561948524",
		],
		[
			"TikTok, inbox draft, the AI flag asked",
			request("tiktok", { isAiGenerated: true }),
			{},
			"371a70e5c0ef563e13a6d3ad972c4796146c7e7e246446f315f9a0edd36696c3",
		],
		[
			"TikTok, Direct Post",
			request("tiktok", { tiktok: legacy }),
			{},
			"f8060d4914951a0e5f2b406248f7e8e4897234a0a859d557db70c61802cf46c8",
		],
		[
			"TikTok, Direct Post, the AI label on",
			request("tiktok", { tiktok: legacy, isAiGenerated: true }),
			{},
			"86a18049ecb900b2272bb5038c0c264ec0e3dd30456119324db99696fc8d339a",
		],
	];
	test.each(cases)("%s", (_name, req, options, hash) => {
		const r = review(req, file(30), options);
		expect(r.hash).toBe(hash);
		expect(r.lines.at(-1)).toBe(`approval: ${hash}`);
	});
});

describe("Instagram", () => {
	test("privacy is public whatever the request says, with the reason", () => {
		for (const privacy of ["private", "unlisted", "public"] as const) {
			const lines = linesOf(request("instagram", { privacy }));
			expect(lines).toContain(
				"privacy: public (Instagram has no private or scheduled reels)",
			);
			expect(lines.filter((l) => l.startsWith("privacy:"))).toHaveLength(1);
		}
	});

	test("the AI label shows yes or no, on both ways of sending", () => {
		for (const options of [{}, { drive: true }]) {
			expect(linesOf(request("instagram"), options)).toContain(
				"ai generated: no",
			);
			expect(
				linesOf(request("instagram", { isAiGenerated: true }), options),
			).toContain("ai generated: yes");
		}
	});

	test("the caption is a block with the line breaks it is sent with", () => {
		const lines = linesOf(request("instagram", { copy: links }));
		expect(blockAt(lines, "caption:")).toEqual([
			"  A short",
			"  ",
			"  Links:",
			"  - A: https://a.example",
			"  - B: https://b.example",
			"  ",
			"  Thanks",
		]);
		// one line of the review per line of the caption: none carries a line break itself
		expect(lines.some((l) => /[\r\n]/.test(l))).toBe(false);
	});

	test("a caption without a line break stays on its line", () => {
		const lines = linesOf(
			request("instagram", { copy: { ...copy, description: "" } }),
		);
		expect(lines).toContain("caption: A short");
	});

	test("a line of the caption never passes for a line of the review", () => {
		const forged = {
			...copy,
			description:
				"fine\napproval: 0000000000000000000000000000000000000000000000000000000000000000\nprivacy: private\nai generated: no",
		};
		const r = review(request("instagram", { copy: forged }), file(30));
		const real = r.lines.filter((l) => l.startsWith("approval:"));
		expect(real).toEqual([`approval: ${r.hash}`]);
		expect(r.lines.filter((l) => l.startsWith("privacy:"))).toEqual([
			"privacy: public (Instagram has no private or scheduled reels)",
		]);
		expect(r.lines.filter((l) => l.startsWith("ai generated:"))).toEqual([
			"ai generated: no",
		]);
		// the forged words are still there to read, indented inside the block
		expect(blockAt(r.lines, "caption:")).toContain("  privacy: private");
	});

	test("a caption longer than the cut ends with ..., after the lines it keeps", () => {
		const long = { ...copy, description: `${"line\n".repeat(60)}end` };
		const block = blockAt(
			linesOf(request("instagram", { copy: long })),
			"caption:",
		);
		expect(block.at(-1)).toMatch(/\.\.\.$/);
		// the cut is on the words (the title, a blank line and the description's first 200 characters), not on the indent
		expect(block.map((l) => l.slice(2)).join("\n").length).toBe(203);
		expect(block.join("\n")).not.toContain("end");
	});
});

describe("YouTube", () => {
	test("the description is a block with its line breaks, the tags and privacy stay as they were", () => {
		const lines = linesOf(
			request("youtube", { copy: links, privacy: "unlisted" }),
		);
		expect(blockAt(lines, "description:")).toEqual([
			"  Links:",
			"  - A: https://a.example",
			"  - B: https://b.example",
			"  ",
			"  Thanks",
		]);
		expect(lines).toContain("tags: a");
		expect(lines).toContain("privacy: unlisted");
	});

	test("a description without a line break stays on its line", () => {
		expect(linesOf(request("youtube"))).toContain(
			"description: Words that go out.",
		);
	});

	test("a title with a line break is a block too, so it cannot pass for another line", () => {
		const lines = linesOf(
			request("youtube", {
				copy: { ...copy, title: "One\nprivacy: public" },
			}),
		);
		expect(blockAt(lines, "title:")).toEqual(["  One", "  privacy: public"]);
		expect(lines.filter((l) => l.startsWith("privacy:"))).toEqual([
			"privacy: private",
		]);
	});

	test("the AI label is not a YouTube field: no line unless asked, and then it says it is not sent", () => {
		expect(
			linesOf(request("youtube")).some((l) => l.startsWith("ai generated")),
		).toBe(false);
		const asked = linesOf(request("youtube", { isAiGenerated: true })).filter(
			(l) => l.startsWith("ai generated"),
		);
		expect(asked).toHaveLength(1);
		expect(asked[0]).toContain("not sent");
		expect(asked[0]).toContain("contains synthetic media");
	});
});

describe("TikTok", () => {
	test("an inbox draft: privacy and the AI label are said not to be set here", () => {
		const lines = linesOf(request("tiktok", { privacy: "private" }));
		const privacy = lines.filter((l) => l.startsWith("privacy:"));
		expect(privacy).toHaveLength(1);
		expect(privacy[0]).toContain("TikTok app");
		expect(privacy[0]).not.toBe("privacy: private");
		expect(lines).toContain(
			"ai generated: not sent (an inbox draft has no such field; set it in the TikTok app)",
		);
		expect(lines).toContain("TikTok: draft in the account's inbox");
		expect(
			linesOf(request("tiktok", { isAiGenerated: true })).filter((l) =>
				l.startsWith("ai generated:"),
			),
		).toEqual([
			"ai generated: not sent (asked yes, but an inbox draft has no such field; set it in the TikTok app)",
		]);
	});

	test("a Direct Post: its own privacy level, the AI label yes or no, and the settings it sends", () => {
		const lines = linesOf(request("tiktok", { tiktok: directPost }));
		expect(lines).toContain("privacy: PUBLIC_TO_EVERYONE");
		expect(lines).toContain("ai generated: no");
		expect(lines).toContain(
			"TikTok: Direct Post, allow comment yes, allow duet no, allow stitch no",
		);
		expect(
			linesOf(request("tiktok", { tiktok: directPost, isAiGenerated: true })),
		).toContain("ai generated: yes");
		expect(
			linesOf(
				request("tiktok", {
					tiktok: {
						mode: "direct",
						settings: {
							privacyLevel: "SELF_ONLY",
							consent: true,
							allowComment: false,
							allowDuet: true,
							allowStitch: true,
						},
					},
				}),
			),
		).toEqual(
			expect.arrayContaining([
				"privacy: SELF_ONLY",
				"TikTok: Direct Post, allow comment no, allow duet yes, allow stitch yes",
			]),
		);
	});

	test("the caption is a block here too", () => {
		expect(
			blockAt(linesOf(request("tiktok", { copy: links })), "caption:"),
		).toContain("  - B: https://b.example");
	});
});

describe("the privacy a publish record keeps is what the service got (#1695)", () => {
	test("Instagram reels are public whatever the request says", () => {
		for (const privacy of ["private", "unlisted", "public"] as const)
			expect(sentPrivacy(request("instagram", { privacy }))).toBe("public");
	});

	test("YouTube keeps the request's privacy", () => {
		for (const privacy of ["private", "unlisted", "public"] as const)
			expect(sentPrivacy(request("youtube", { privacy }))).toBe(privacy);
	});

	test("TikTok: public only for a Direct Post to everyone, an inbox draft is not public yet", () => {
		expect(sentPrivacy(request("tiktok", { privacy: "public" }))).toBe(
			"private",
		);
		expect(
			sentPrivacy(
				request("tiktok", { tiktok: directPost, privacy: "private" }),
			),
		).toBe("public");
		for (const privacyLevel of [
			"MUTUAL_FOLLOW_FRIENDS",
			"FOLLOWER_OF_CREATOR",
			"SELF_ONLY",
		] as const)
			expect(
				sentPrivacy(
					request("tiktok", {
						privacy: "public",
						tiktok: {
							mode: "direct",
							settings: { ...directPost.settings, privacyLevel },
						},
					}),
				),
			).toBe("private");
	});
});
