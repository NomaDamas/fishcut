import { describe, expect, test } from "bun:test";
import { FRAMES, findFrame, frameSteps } from "./index.ts";

const ids = (frame: string) => {
	const f = findFrame(frame);
	if (!f) throw new Error(`no frame ${frame}`);
	return frameSteps(f).map((s) => s.id);
};

describe("the 만들기 steps of a frame (glossary 만들기 단계, #947 row 53)", () => {
	test("letterbox keeps its six steps: script, title and card, screen files, narration, subtitles, music", () => {
		expect(ids("letterbox")).toEqual([
			"script",
			"title",
			"screen",
			"narration",
			"subtitles",
			"bgm",
		]);
		const f = findFrame("letterbox");
		if (!f) throw new Error("no letterbox");
		expect(frameSteps(f).find((s) => s.id === "title")?.label).toBe(
			"제목과 제목 카드",
		);
	});

	test("manim-dark has no title step and draws its Manim diagram after the narration", () => {
		expect(ids("manim-dark")).toEqual([
			"script",
			"narration",
			"manim",
			"subtitles",
			"bgm",
		]);
		const f = findFrame("manim-dark");
		expect(f?.manim).toEqual({ dir: "manim" });
		expect(
			frameSteps(f as NonNullable<typeof f>).find((s) => s.id === "manim")
				?.sends,
		).toEqual(["manim.render"]);
	});

	test("the HyperFrames frames show their composition step instead of screen files; fullscreen (no composition) takes files", () => {
		expect(ids("canvas")).toEqual([
			"script",
			"composition",
			"narration",
			"subtitles",
			"bgm",
		]);
		// product-stage has no subtitle track
		expect(ids("product-stage")).toEqual([
			"script",
			"composition",
			"narration",
			"bgm",
		]);
		expect(ids("fullscreen")).toEqual([
			"script",
			"screen",
			"narration",
			"subtitles",
			"bgm",
		]);
	});

	test("list-card builds its composition from the project's inputs after the narration", () => {
		expect(ids("list-card")).toEqual([
			"script",
			"narration",
			"composition",
			"bgm",
		]);
		const f = findFrame("list-card");
		expect(
			frameSteps(f as NonNullable<typeof f>).find((s) => s.id === "composition")
				?.sends,
		).toEqual([
			"composition.build",
			"composition.render",
			"composition.rerender",
		]);
	});

	test("post-app has a title step without a card", () => {
		expect(ids("post-app")).toEqual([
			"script",
			"title",
			"screen",
			"narration",
			"subtitles",
			"bgm",
		]);
	});

	test("every frame starts with the script and lists each step once", () => {
		for (const f of FRAMES) {
			const list = frameSteps(f).map((s) => s.id);
			expect(list[0]).toBe("script");
			expect(new Set(list).size).toBe(list.length);
		}
	});
});
