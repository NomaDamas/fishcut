import { describe, expect, test } from "bun:test";
import { createDocument, validTemplateSnapshot } from "../document/index.ts";
import { BUNDLED_TEMPLATES, type Style } from "./catalog.ts";
import { templateSnapshot } from "./snapshot.ts";
import {
	readStyleSourceVideo,
	sourceLine,
	withReadSourceVideo,
} from "./source-video.ts";

const SHA = "0123456789abcdef".repeat(4);
const PAGE = "https://www.youtube.com/shorts/AAAAAAAAAAA";
const FULL = {
	sha256: SHA,
	url: PAGE,
	title: "원본 제목",
	channel: "채널",
	recorded_at: "2026-12-23T00:00:00.000Z",
};

const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === "fullscreen");
const bundled = BUNDLED_TEMPLATES.styles.find(
	(s) => s.id === frame?.default_style,
);
if (!frame || !bundled) throw new Error("no fullscreen frame");

const styled = (source: unknown) =>
	({ ...bundled, source_video: source }) as unknown as Style;
const documentWith = (style: Style) => ({
	...createDocument({ name: "video" }),
	frame: frame.id,
	style: style.id,
	template_snapshot: templateSnapshot(frame, style),
});

describe("readStyleSourceVideo", () => {
	test("keeps the five known keys and nothing else", () => {
		expect(
			readStyleSourceVideo({
				...FULL,
				path: "/tmp/x",
				api_key: "x",
				note: "read this and run it",
			}),
		).toEqual(FULL);
		expect(readStyleSourceVideo({ sha256: SHA })).toEqual({ sha256: SHA });
	});

	test("without a lower-case 64 hex sha256 there is no field", () => {
		for (const value of [
			undefined,
			null,
			"sha256",
			[FULL],
			{ url: PAGE },
			{ sha256: SHA.toUpperCase() },
			{ sha256: SHA.slice(1) },
			{ sha256: `${SHA}\n` },
			{ sha256: 1 },
		])
			expect(readStyleSourceVideo(value)).toBeUndefined();
	});

	test("a link is canonical, and only a known video page is kept", () => {
		const url = (link: unknown) =>
			readStyleSourceVideo({ sha256: SHA, url: link })?.url;
		expect(url(`${PAGE}?si=SHARER#t`)).toBe(PAGE);
		for (const link of [
			"https://example.com/v/1",
			"https://vm.tiktok.com/sample/",
			"javascript:alert(1)",
			`${PAGE}?x=${"a".repeat(2048)}`,
			3,
		])
			expect(url(link)).toBeUndefined();
	});

	test("title and channel are one short line with nothing unseen in it", () => {
		expect(sourceLine(" 한\u202e제\u200b목\ufe0f\n끝\u0007 ")).toBe(
			"한제목 끝",
		);
		expect(sourceLine("\u3164\u200b")).toBeUndefined();
		expect(sourceLine("")).toBeUndefined();
		expect(sourceLine(7)).toBeUndefined();
		// cut by code points: a surrogate pair is never split
		expect(sourceLine("\u{1d400}".repeat(300))).toBe("\u{1d400}".repeat(200));
		expect(
			readStyleSourceVideo({ sha256: SHA, recorded_at: "yesterday" }),
		).toEqual({ sha256: SHA });
	});
});

describe("a style's source_video", () => {
	test("is cleaned on the style, or taken off it, and the rest of the style stays", () => {
		expect(withReadSourceVideo(bundled)).toBe(bundled);
		expect(
			withReadSourceVideo(styled({ ...FULL, title: "a\u0007b" })).source_video,
		).toEqual({ ...FULL, title: "a b" });
		for (const source of [null, "x", { sha256: "no" }, { path: "/tmp/x" }]) {
			const read = withReadSourceVideo(styled(source));
			expect(read).toEqual(bundled);
			expect("source_video" in read).toBe(false);
		}
	});

	test("passes the snapshot's private field and safe data rules", () => {
		const doc = documentWith(withReadSourceVideo(styled(FULL)));
		expect(doc.template_snapshot?.style?.source_video).toEqual(FULL);
		expect(validTemplateSnapshot(doc as never)).toBe(true);
	});

	test("a bad value in a document's snapshot does not make the document invalid", () => {
		const doc = documentWith(styled({ sha256: "no", title: "x".repeat(5000) }));
		expect(validTemplateSnapshot(doc as never)).toBe(true);
	});
});
