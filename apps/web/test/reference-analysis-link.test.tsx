// What the 레퍼런스 panel opens in 영상 분석, and when it shows the source of the video's template (#2543): pure, read from
// the document alone.
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	REFERENCE_KIND,
	type VideoDocument,
} from "@fishcut/core/document";
import { renderToStaticMarkup } from "react-dom/server";
import { ANALYSIS_NOT_HERE } from "../src/shared/lib/index.ts";
import {
	analysisLink,
	missingSource,
	NO_LINK,
	OTHER_SITE,
} from "../src/widgets/reference/lib/analysis-link.ts";
import { OpenAnalysis } from "../src/widgets/reference/ui/OpenAnalysis.tsx";

const REEL = "https://www.instagram.com/reel/SYNTHETIC01/";
const SHA = "a".repeat(64);

describe("the link 영상 분석 takes for a reference", () => {
	test("a video page of the three sites, without its tracking values", () => {
		expect(analysisLink(`${REEL}?igsh=tracking`)).toEqual({ url: REEL });
		expect(analysisLink("https://youtu.be/AAAAAAAAAAA?si=tracking")).toEqual({
			url: "https://www.youtube.com/watch?v=AAAAAAAAAAA",
		});
		expect(
			analysisLink("https://www.tiktok.com/@example_channel/video/1234567890"),
		).toEqual({
			url: "https://www.tiktok.com/@example_channel/video/1234567890",
		});
	});
	test("no link and another site's link are refused, each for its own reason", () => {
		for (const none of [undefined, null, "", "  ", 7])
			expect(analysisLink(none)).toEqual({ refused: NO_LINK });
		for (const other of [
			"https://example.com/watch?v=abc",
			"https://www.youtube.com/@example_channel",
			"javascript:alert(1)",
			"파일 이름.mp4",
		])
			expect(analysisLink(other)).toEqual({ refused: OTHER_SITE });
	});
});

describe("「영상 분석에서 열기」", () => {
	const shown = (link: unknown, onOpen?: () => Promise<void>) => {
		const html = renderToStaticMarkup(
			<OpenAnalysis link={link} onOpen={onOpen} />,
		);
		return {
			off: /<button[^>]*(?: disabled=""|aria-disabled="true")/.test(html),
			why: /data-testid="reference-analyse-off"[^>]*>([^<]*)</.exec(html)?.[1],
		};
	};
	const open = async () => {};
	test("is on for a video link, and off with its one reason otherwise", () => {
		expect(shown(REEL, open)).toEqual({ off: false, why: undefined });
		expect(shown(undefined, open)).toEqual({ off: true, why: NO_LINK });
		expect(shown("https://example.com/a", open)).toEqual({
			off: true,
			why: OTHER_SITE,
		});
	});
	test("is off on the remote address, which makes no analysis", () => {
		expect(shown(REEL)).toEqual({ off: true, why: ANALYSIS_NOT_HERE });
		// a reference it could not open anywhere says that instead
		expect(shown(undefined)).toEqual({ off: true, why: NO_LINK });
	});
});

describe("the source of the template while its video is not here", () => {
	const started = (
		source_video: unknown,
		reference?: { source_url?: string; sha256?: string },
	) =>
		({
			...createDocument({ id: "doc", name: "시험" }),
			template_snapshot: { style: { label: "질문 뒤 반전", source_video } },
			assets: reference
				? [
						{
							id: "ref",
							kind: REFERENCE_KIND,
							props: { source_url: reference.source_url },
							source: { sha256: reference.sha256 },
						},
					]
				: [],
		}) as unknown as VideoDocument;
	const video = {
		sha256: SHA,
		url: `${REEL}?igsh=tracking`,
		title: "예시 릴스",
		channel: "@example_channel",
	};

	test("its name, title, channel and link as plain text", () => {
		expect(missingSource(started(video))).toEqual({
			name: "질문 뒤 반전",
			title: "예시 릴스",
			channel: "@example_channel",
			url: REEL,
		});
		// a stranger wrote it: characters that show as nothing or turn the line around are gone, a bad link too
		expect(
			missingSource(
				started({ ...video, title: "a\u202Eb\nc", url: "javascript:alert(1)" }),
			),
		).toMatchObject({ title: "ab c", url: undefined });
	});
	test("nothing once a reference is that video, by its link or by its file", () => {
		const here = [
			{ source_url: "https://www.instagram.com/reel/SYNTHETIC01/?x=1" },
			{ sha256: SHA },
		];
		for (const reference of here)
			expect(missingSource(started(video, reference))).toBeUndefined();
		expect(
			missingSource(
				started(video, {
					source_url: "https://youtu.be/AAAAAAAAAAA",
					sha256: "b".repeat(64),
				}),
			),
		).toBeDefined();
	});
	test("nothing for a template that was made from no video, or says nothing about it", () => {
		for (const none of [undefined, "x", { sha256: "short" }, { sha256: SHA }])
			expect(missingSource(started(none))).toBeUndefined();
	});
});
