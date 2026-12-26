import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	createDocument,
	type VideoDocument,
	validTemplateSnapshot,
} from "../document/index.ts";
import { BUNDLED_TEMPLATES } from "../templates/index.ts";
import { templateSnapshot } from "../templates/snapshot.ts";
import { projectSources, referenceIdOfVideo, videoPage } from "./sources.ts";

const SHA = "a".repeat(64);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const sources = (doc: VideoDocument) => projectSources(doc, hash);
const SHORTS = "https://www.youtube.com/shorts/AAAAAAAAAAA";

const reference = (id: string, props: Record<string, unknown>) => ({
	id,
	kind: "reference",
	name: "ref.mp4",
	source: { root: "project", path: `media/${id}.mp4`, sha256: SHA },
	props: { duration_us: 1, width: 1, height: 1, has_audio: true, ...props },
});

/** A document with a made-up skill's template applied, its style holding `source`. */
function templated(source?: unknown, references: object[] = []) {
	const frame = BUNDLED_TEMPLATES.frames.find((f) => f.id === "fullscreen");
	const style = BUNDLED_TEMPLATES.styles.find(
		(s) => s.id === frame?.default_style,
	);
	if (!frame || !style) throw new Error("no fullscreen frame");
	const own = {
		...style,
		...(source === undefined ? {} : { source_video: source }),
	} as typeof style;
	return {
		...createDocument({ name: "video" }),
		frame: frame.id,
		style: style.id,
		template_snapshot: templateSnapshot(frame, own),
		assets: references,
	} as VideoDocument;
}

describe("projectSources", () => {
	test("a reference's link is canonical, its words are cleaned, one entry per video", () => {
		const doc = {
			...createDocument({ name: "old project" }),
			assets: [
				reference("by_hand", {}),
				reference("elsewhere", { source_url: "https://example.com/v/1" }),
				reference("first", {
					source_url: `https://youtu.be/AAAAAAAAAAA?si=SHARER#t`,
					title: "한\u202e제목\u0007 끝",
					uploader: "올린 사람",
				}),
				reference("again", {
					source_url:
						"https://www.youtube.com/watch?v=AAAAAAAAAAA&utm_source=x",
					title: "second copy",
				}),
				reference("reel", {
					source_url: "https://www.instagram.com/reels/SynthReel1/?igsh=SHARER",
					channel: "채널",
					uploader: "other",
				}),
			],
		} as unknown as VideoDocument;
		expect(sources(doc)).toEqual([
			{
				video_id: `link:${hash("https://example.com/v/1").slice(0, 16)}`,
				url: "https://example.com/v/1",
				title: null,
				channel: null,
				role: "reference",
				recorded_at: null,
			},
			{
				video_id: "youtube:AAAAAAAAAAA",
				url: "https://www.youtube.com/watch?v=AAAAAAAAAAA",
				title: "한제목 끝",
				channel: "올린 사람",
				role: "reference",
				recorded_at: null,
			},
			{
				video_id: "instagram:SynthReel1",
				url: "https://www.instagram.com/reel/SynthReel1/",
				title: null,
				channel: "채널",
				role: "reference",
				recorded_at: null,
			},
		]);
		expect(referenceIdOfVideo(doc, "youtube:AAAAAAAAAAA")).toBe("first");
		expect(referenceIdOfVideo(doc, "youtube:BBBBBBBBBBB")).toBeNull();
	});

	test("a link of another service is listed once per page, without what tells who shared it", () => {
		const doc = {
			...createDocument({ name: "links" }),
			assets: [
				reference("page", {
					source_url:
						"https://www.example.com/watch?v=abc&utm_source=x&igsh=SHARER",
					title: "다른 곳의 영상",
				}),
				reference("same", {
					source_url: "https://www.example.com/watch?v=abc",
				}),
				reference("another", {
					source_url: "https://www.example.com/watch?v=def",
				}),
				reference("post", {
					source_url:
						"https://example.org/post?id=7&fbclid=SHARER&utm_campaign=x#top",
				}),
				reference("share", {
					source_url: "https://vm.tiktok.com/sample/",
				}),
				reference("login", {
					source_url: "https://user:pass@example.com/v/2",
				}),
				reference("script", { source_url: "javascript:alert(1)" }),
				reference("words", { source_url: "not a link" }),
			],
		} as unknown as VideoDocument;
		const listed = sources(doc);
		expect(listed.map((s) => s.url)).toEqual([
			"https://www.example.com/watch?v=abc",
			"https://www.example.com/watch?v=def",
			"https://example.org/post?id=7#top",
		]);
		expect(listed[0]).toMatchObject({ title: "다른 곳의 영상" });
		for (const s of listed) expect(s.video_id).toMatch(/^link:[0-9a-f]{16}$/);
		expect(new Set(listed.map((s) => s.video_id)).size).toBe(3);
		expect(JSON.stringify(listed)).not.toContain("SHARER");
		// a post address an analysis does not take still names its post, as in the 보관함
		const post = "https://www.instagram.com/p/AAAAAAAAAAA/";
		expect(
			sources({
				...doc,
				assets: [reference("p", { source_url: post })],
			} as unknown as VideoDocument),
		).toMatchObject([{ video_id: "instagram:AAAAAAAAAAA", url: post }]);
		expect(videoPage(post)).toBeUndefined();
		// only a video page has an analysis, and a video id that one can be found by
		expect(videoPage("https://www.example.com/watch?v=abc")).toBeUndefined();
	});

	test("the template's source comes first, beside the same video as a reference", () => {
		const doc = templated(
			{
				sha256: SHA,
				url: `${SHORTS}?si=SHARER`,
				title: "원본",
				recorded_at: "not a time",
			},
			[reference("ref", { source_url: SHORTS })],
		);
		expect(validTemplateSnapshot(doc as never)).toBe(true);
		expect(sources(doc)).toMatchObject([
			{ role: "template", url: SHORTS, title: "원본", recorded_at: null },
			{ role: "reference", url: SHORTS, title: null, recorded_at: null },
		]);
	});

	test("no template source without a link of a video page", () => {
		for (const source of [
			undefined,
			{ sha256: SHA },
			{ sha256: SHA, url: "https://example.com/v/1" },
			{ sha256: SHA, url: "javascript:alert(1)" },
		])
			expect(sources(templated(source))).toEqual([]);
	});

	test("a template source of another shape is dropped and the document stays valid", () => {
		for (const source of [
			"https://www.youtube.com/shorts/AAAAAAAAAAA",
			{ url: SHORTS },
			{ sha256: "A".repeat(64), url: SHORTS },
		]) {
			const doc = templated(source);
			expect(validTemplateSnapshot(doc as never)).toBe(true);
			expect(sources(doc)).toEqual([]);
		}
		expect(
			sources(templated({ sha256: SHA, url: SHORTS, title: 3 })),
		).toMatchObject([{ role: "template", url: SHORTS, title: null }]);
	});
});
