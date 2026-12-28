// The font facts reader on the repository's own OFL fonts (packages/core/library/fonts).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIBRARY_FONTS } from "../library/index.ts";
import {
	projectFontFamily,
	projectFontName,
	readFontFacts,
	styleWordOf,
} from "./font-file.ts";

const font = (name: string) => readFileSync(join(LIBRARY_FONTS, name));

describe("readFontFacts", () => {
	test("family, weight, metrics and the file name the project keeps it under", () => {
		const f = readFontFacts(font("Pretendard-ExtraBold.otf"));
		expect(f).toBeDefined();
		if (!f) return;
		expect(f.family).toBe("Pretendard");
		expect(f.weight).toBe(800);
		expect(f.extension).toBe("otf");
		expect(f.ascent + f.descent).toBeGreaterThan(1);
		expect(f.ascent + f.descent).toBeLessThan(1.5);
		expect(projectFontFamily(f)).toBe("Pretendard");
		expect(projectFontName(f)).toBe("Pretendard-ExtraBold.otf");
	});

	test("covers reads the cmap: Latin and Hangul yes, Thai no, space always", () => {
		const f = readFontFacts(font("Pretendard-Regular.otf"));
		expect(f?.covers("A".codePointAt(0) as number)).toBe(true);
		expect(f?.covers("가".codePointAt(0) as number)).toBe(true);
		expect(f?.covers(0x0e01)).toBe(false);
		expect(f?.covers(0x20)).toBe(true);
	});

	test("bytes that are not a plain font give undefined", () => {
		expect(
			readFontFacts(new TextEncoder().encode("not a font at all, just text")),
		).toBeUndefined();
		expect(readFontFacts(new Uint8Array(4))).toBeUndefined();
		// a truncated font
		expect(
			readFontFacts(font("Pretendard-Regular.otf").subarray(0, 100)),
		).toBeUndefined();
	});

	test("styleWordOf names the weights the export reads", () => {
		expect([100, 400, 700, 900].map(styleWordOf)).toEqual([
			"Thin",
			"Regular",
			"Bold",
			"Black",
		]);
	});
});
