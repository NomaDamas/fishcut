// Where the fonts of a draft's texts may come from and what a project keeps of them (#2712).
import { afterAll, beforeEach, expect, test } from "bun:test";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIBRARY_FONTS } from "../library/index.ts";
import { capcutFonts } from "./font-files.ts";

const root = mkdtempSync(join(tmpdir(), "fishcut-font-files-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const cache = join(root, "Fonts");
const project = join(root, "project");
const file = join(cache, "Fake.otf");
const kept = join(project, "fonts/Pretendard-SemiBold.otf");
const SOURCE = join(LIBRARY_FONTS, "Pretendard-SemiBold.otf");
beforeEach(() => {
	rmSync(project, { recursive: true, force: true });
	mkdirSync(cache, { recursive: true });
	copyFileSync(SOURCE, file);
});

const entry = (font_path: string, text = "fake 가짜") => ({
	font_path,
	content: JSON.stringify({ text, styles: [] }),
});
const NAMED = { family: "Pretendard", weight: 600 };

test("a font outside the roots and the system folders is not read, whatever the draft says", () => {
	const outside = join(root, "outside.otf");
	copyFileSync(SOURCE, outside);
	const fonts = capcutFonts([cache]);
	expect(fonts.lookup(entry(file))?.weight).toBe(600);
	expect(fonts.lookup(entry(outside))).toBeUndefined();
	expect(fonts.lookup(entry(`${cache}/../outside.otf`))).toBeUndefined();
});

test("a font gone from this Mac: the project's own copy answers, for the names it is kept under", () => {
	const fonts = capcutFonts([cache], project);
	fonts.lookup(entry(file));
	expect(fonts.copyInto(project)).toEqual(["Pretendard-SemiBold.otf"]);
	rmSync(file);
	const later = capcutFonts([cache], project);
	expect(later.lookup(entry(file), NAMED)?.weight).toBe(600);
	// a new reading has no names yet; words the copy has no glyph for; names nothing is kept under
	expect(later.lookup(entry(file))).toBeUndefined();
	expect(later.lookup(entry(file, "\u{1F34B}"), NAMED)).toBeUndefined();
	for (const family of ["Other", "../fonts/Pretendard", ""])
		expect(later.lookup(entry(file), { family, weight: 600 })).toBeUndefined();
	expect(capcutFonts([cache]).lookup(entry(file), NAMED)).toBeUndefined();
});

test("a file in the project stays, unless the caller says its fonts are all the draft's", () => {
	mkdirSync(join(project, "fonts"), { recursive: true });
	writeFileSync(kept, "an older font");
	const fonts = capcutFonts([cache]);
	fonts.lookup(entry(file));
	expect(fonts.copyInto(project)).toEqual([]);
	expect(readFileSync(kept, "utf8")).toBe("an older font");
	expect(fonts.copyInto(project, { replace: true })).toHaveLength(1);
	expect(readFileSync(kept).equals(readFileSync(SOURCE))).toBe(true);
	expect(fonts.copyInto(project, { replace: true })).toEqual([]);
	expect(existsSync(`${kept}.${process.pid}.part`)).toBe(false);
});

test("a font file that changed is read again", () => {
	expect(capcutFonts([cache]).lookup(entry(file))?.weight).toBe(600);
	copyFileSync(join(LIBRARY_FONTS, "Pretendard-ExtraBold.otf"), file);
	expect(capcutFonts([cache]).lookup(entry(file))?.weight).toBe(800);
});
