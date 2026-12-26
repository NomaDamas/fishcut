import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	IMAGE_PROMPT_MAX,
	IMAGE_STYLE_TEXT_RULE,
	ImageStyleError,
	imageStylePreviewFile,
	imageStylePrompt,
} from "./image-style.ts";
import { findImageStyle, IMAGE_STYLES } from "./index.ts";
import { IMAGE_STYLE_FRAGMENT_MAX, readRegistry } from "./registry.ts";

function withStyles(
	files: Record<string, unknown>,
	run: (root: string) => void,
) {
	const root = mkdtempSync(join(tmpdir(), "fishcut-image-styles-"));
	try {
		mkdirSync(join(root, "image-styles"));
		for (const [name, value] of Object.entries(files))
			writeFileSync(
				join(root, "image-styles", `${name}.json`),
				JSON.stringify(value),
			);
		run(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

const valid = {
	schema: "fishcut.image-style",
	id: "ok",
	label: "좋음",
	label_en: "Ok",
	prompt: "a look.",
};

describe("image style files", () => {
	test("the four presets are listed in order with their ids", () => {
		expect(IMAGE_STYLES.map((s) => s.id)).toEqual([
			"hand-drawn",
			"cartoon",
			"clay",
			"editorial-flat",
		]);
		expect(findImageStyle("clay")?.label).toBe("클레이");
		expect(findImageStyle("nope")).toBeUndefined();
	});

	test("every preset fits the limit with a scene of the maximum size left over", () => {
		for (const s of IMAGE_STYLES) {
			expect(s.prompt.length).toBeLessThanOrEqual(IMAGE_STYLE_FRAGMENT_MAX);
			const overhead = imageStylePrompt(s.id, "x").length;
			expect(overhead).toBeLessThan(IMAGE_PROMPT_MAX / 2);
		}
	});

	test("a valid file is read; wrong schema, id, text fields and an over-long fragment are refused", () => {
		withStyles({ ok: valid }, (root) =>
			expect(readRegistry(root).imageStyles).toHaveLength(1),
		);
		withStyles({ ok: { ...valid, schema: "fishcut.frame" } }, (root) =>
			expect(() => readRegistry(root)).toThrow(
				'schema must be "fishcut.image-style"',
			),
		);
		withStyles({ ok: { ...valid, id: "other" } }, (root) =>
			expect(() => readRegistry(root)).toThrow("id must equal the file name"),
		);
		withStyles({ Bad_Id: { ...valid, id: "Bad_Id" } }, (root) =>
			expect(() => readRegistry(root)).toThrow("kebab-case"),
		);
		withStyles({ ok: { ...valid, prompt: "" } }, (root) =>
			expect(() => readRegistry(root)).toThrow("prompt must be a text"),
		);
		withStyles({ ok: { ...valid, label_en: undefined } }, (root) =>
			expect(() => readRegistry(root)).toThrow("label_en must be a text"),
		);
		withStyles({ ok: { ...valid, palette: 3 } }, (root) =>
			expect(() => readRegistry(root)).toThrow("palette must be a text"),
		);
		withStyles(
			{ ok: { ...valid, prompt: "x".repeat(IMAGE_STYLE_FRAGMENT_MAX + 1) } },
			(root) => expect(() => readRegistry(root)).toThrow("at most"),
		);
	});

	test("a preview is <id>.webp and the file has to be next to the preset (#1616)", () => {
		withStyles({ ok: { ...valid, preview: "ok.webp" } }, (root) => {
			expect(() => readRegistry(root)).toThrow("preview file");
			writeFileSync(join(root, "image-styles", "ok.webp"), "x");
			expect(readRegistry(root).imageStyles).toHaveLength(1);
		});
		withStyles({ ok: { ...valid, preview: "other.webp" } }, (root) =>
			expect(() => readRegistry(root)).toThrow('preview must be "ok.webp"'),
		);
		for (const s of IMAGE_STYLES) {
			expect(s.preview).toBe(`${s.id}.webp`);
			expect(imageStylePreviewFile(s.id)).toBeDefined();
		}
		expect(imageStylePreviewFile("nope")).toBeUndefined();
	});

	test("swatches are 1..6 hex colors; every preset has them for the picker (#1616)", () => {
		withStyles({ ok: { ...valid, swatches: ["#aabbcc", "#00FF00"] } }, (root) =>
			expect(readRegistry(root).imageStyles).toHaveLength(1),
		);
		for (const swatches of [
			[],
			"#aabbcc",
			["red"],
			["#abc"],
			Array(7).fill("#aabbcc"),
		])
			withStyles({ ok: { ...valid, swatches } }, (root) =>
				expect(() => readRegistry(root)).toThrow("swatches must be 1..6 hex"),
			);
		for (const s of IMAGE_STYLES) expect(s.swatches?.length).toBeGreaterThan(0);
	});
});

describe("imageStylePrompt", () => {
	test("puts Style first, the scene in the middle and the avoid list and text rule last", () => {
		const prompt = imageStylePrompt("hand-drawn", "  a lighthouse at dusk  ");
		const lines = prompt.split("\n");
		expect(lines).toHaveLength(3);
		expect(lines[0]).toStartWith("Style: loose hand-drawn ink pen sketch");
		expect(lines[1]).toBe("Scene: a lighthouse at dusk");
		expect(lines[2]).toStartWith("Avoid: photorealism");
		expect(lines[2]).toEndWith(IMAGE_STYLE_TEXT_RULE);
	});

	test("a palette is part of the Style line, and only for the preset that has one", () => {
		expect(imageStylePrompt("editorial-flat", "s")).toContain(
			"limited palette. Palette: deep navy, warm orange and cream.",
		);
		expect(imageStylePrompt("cartoon", "s")).not.toContain("Palette:");
	});

	test("an unknown id throws with the known ids", () => {
		try {
			imageStylePrompt("watercolor", "s");
			throw new Error("should have thrown");
		} catch (error) {
			expect(error).toBeInstanceOf(ImageStyleError);
			expect((error as ImageStyleError).code).toBe("unknown_image_style");
			expect((error as Error).message).toContain("hand-drawn, cartoon, clay");
		}
	});

	test("a scene that would push the prompt over the limit throws", () => {
		const fits = "x".repeat(IMAGE_PROMPT_MAX - 400);
		expect(imageStylePrompt("clay", fits).length).toBeLessThanOrEqual(
			IMAGE_PROMPT_MAX,
		);
		expect(() =>
			imageStylePrompt("clay", "x".repeat(IMAGE_PROMPT_MAX)),
		).toThrow(ImageStyleError);
	});
});
