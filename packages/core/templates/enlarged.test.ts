// 크게 보이기 (#1672) as template data: the frames whose enlarged region covers the title lines (letterbox) or does not
// (post-app), and the style check's enlarged_title / enlarged_cut. segment.set_enlarged and the title rule are tested
// in ../commands/enlarged.test.ts.
import { describe, expect, test } from "bun:test";
import { createDocument, type VideoDocument } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import {
	enlarge,
	pieces,
	scene,
	screenAdd,
	US,
	voice,
} from "../test/fixtures/enlarged-scene.ts";
import { apply, SCRIPT, seg } from "../test/fixtures/letterbox-document.ts";
import {
	checkStyle,
	enlargedCoversTitle,
	FRAMES,
	findFrame,
	findStyle,
	regionTransform,
	STYLES,
} from "./index.ts";

const frame = findFrame("letterbox");
const style = findStyle("dev-demo");
if (!frame || !style) throw new Error("templates missing");

describe("frames whose enlarged region leaves the title visible", () => {
	test("the data: letterbox covers its title lines; post-app and the frames without title lines do not", () => {
		expect(enlargedCoversTitle(frame)).toBe(true);
		for (const f of FRAMES.filter((x) => x.id !== "letterbox"))
			expect([f.id, enlargedCoversTitle(f)]).toEqual([f.id, false]);
	});

	test("post-app: the segment is enlarged, the post title stays whole", () => {
		let doc = apply(createDocument({ name: "post" }), [
			{ type: "frame.apply", params: { frame: "post-app" } },
			{ type: "script.set", params: { lines: SCRIPT } },
		]);
		doc = apply(doc, [
			voice(10 * US),
			{
				type: "frame.set_title",
				params: { frame: "post-app", lines: ["게시글 제목"] },
			},
			screenAdd("seg_p", 0, 6 * US, 1080, 900),
		]);
		const before = pieces(doc, "trk_title_1");
		const enlarged = apply(doc, enlarge("seg_p"));
		const post = findFrame("post-app");
		if (!post) throw new Error("post-app missing");
		expect(seg(enlarged, "seg_p").props).toMatchObject({
			...regionTransform(post, post.regions.enlarged, {
				width: 1080,
				height: 900,
			}),
			enlarged: true,
		});
		expect(pieces(enlarged, "trk_title_1")).toEqual(before);
	});
});

describe("style check: enlarged_title and enlarged_cut", () => {
	const by = (doc: VideoDocument, id: string) =>
		checkStyle(doc, style, frame).checks.find((c) => c.id === id);

	test("nothing is judged without an enlarged segment", () => {
		const ids = checkStyle(scene(), style, frame).checks.map((c) => c.id);
		expect(ids).not.toContain("enlarged_title");
		expect(ids).not.toContain("enlarged_cut");
	});

	test("an enlarged segment: the title is empty and the neighbours are cuts", () => {
		const doc = apply(scene(), enlarge("seg_b"));
		expect(by(doc, "enlarged_title")).toMatchObject({
			ok: true,
			level: "error",
		});
		expect(by(doc, "enlarged_cut")).toMatchObject({ ok: true, level: "error" });
	});

	test("a transition on the segment before the cut, or on the enlarged one, fails enlarged_cut", () => {
		const doc = apply(scene(), enlarge("seg_b"));
		const entry = {
			list: "transitions",
			value: {
				id: "t1",
				type: "transition",
				resource_id: "r",
				duration: 500_000,
				is_overlap: true,
			},
		};
		const withTransition = (id: string): VideoDocument => ({
			...doc,
			tracks: doc.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) =>
					s.id === id
						? { ...s, capcut: { owned_entries: [entry as unknown as Json] } }
						: s,
				),
			})),
		});
		for (const id of ["seg_a", "seg_b"]) {
			const bad = by(withTransition(id), "enlarged_cut");
			expect(bad?.ok).toBe(false);
			expect(String(bad?.value)).toContain(id);
		}
		// the last picture has no neighbour after it, and it is not next to the enlarged one's other side
		expect(by(withTransition("seg_c"), "enlarged_cut")?.ok).toBe(true);
		// two enlarged pictures in a row may keep a transition between them
		const row = apply(scene(), [enlarge("seg_b"), enlarge("seg_c")]);
		const between: VideoDocument = {
			...row,
			tracks: row.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) =>
					s.id === "seg_b"
						? { ...s, capcut: { owned_entries: [entry as unknown as Json] } }
						: s,
				),
			})),
		};
		expect(by(between, "enlarged_cut")?.ok).toBe(true);
	});

	test('enlarged_cut follows the style\'s own word: only a style with enlarged_scene "cut" has it', () => {
		const doc = apply(scene(), enlarge("seg_b"));
		const others = STYLES.filter(
			(s) => s.frame === "letterbox" && s.transitions.enlarged_scene !== "cut",
		);
		for (const other of others)
			expect(
				checkStyle(doc, other, frame).checks.map((c) => c.id),
			).not.toContain("enlarged_cut");
		expect(style.transitions.enlarged_scene).toBe("cut");
	});

	test("a frame whose title stays visible is not judged on the title", () => {
		const post = findFrame("post-app");
		const tips = findStyle("tips");
		if (!post || !tips) throw new Error("post-app or tips missing");
		let doc = apply(createDocument({ name: "post" }), [
			{ type: "frame.apply", params: { frame: "post-app", style: "tips" } },
			{ type: "script.set", params: { lines: SCRIPT } },
		]);
		doc = apply(doc, [
			voice(10 * US),
			screenAdd("seg_p", 0, 6 * US, 1080, 900),
			enlarge("seg_p"),
		]);
		expect(checkStyle(doc, tips, post).checks.map((c) => c.id)).not.toContain(
			"enlarged_title",
		);
	});
});
