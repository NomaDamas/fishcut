// Project font folders and online fonts (glossary 온라인 글꼴). The fixtures in fixtures/fonts/ are one subset of Gowun
// Dodum (OFL-1.1 without a reserved name, OFL.txt next to them), made with fontTools 4.x `pyftsubset
// --text="안녕 Hello 반가워요" --layout-features='*'` as TTF and as `--flavor=woff` / `--flavor=woff2` (glyf/loca
// transformed): the same font in the three containers a catalogue serves.
import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { loadHarfBuzzFont } from "@fishcut/core/planner/harfbuzz";
import {
	cssFontUrl,
	googleCssUrl,
	importFont,
} from "../src/export/font-import.ts";
import { pickFont, scanFonts } from "../src/export/fonts.ts";
import { fontLayouter } from "../src/export/render.ts";
import { toSfnt, weightClass, woffToSfnt } from "../src/export/sfnt.ts";

const FIXTURES = join(import.meta.dir, "fixtures/fonts");
export const fontFixture = (ext: "ttf" | "woff" | "woff2") =>
	new Uint8Array(readFileSync(join(FIXTURES, `GowunDodumSubset.${ext}`)));

const temps: string[] = [];
const originalFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = originalFetch;
	for (const dir of temps.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-fonts."));
	temps.push(dir);
	return dir;
}
function fontDir(...files: string[]): string {
	const dir = temp();
	for (const file of files) writeFileSync(join(dir, file), "font fixture");
	return dir;
}

/** Answers each request from `routes` (by URL prefix) and records the URLs asked. */
function fakeFetch(routes: Record<string, () => Response>): {
	asked: string[];
} {
	const asked: string[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = String(input);
		asked.push(url);
		const hit = Object.keys(routes).find((prefix) => url.startsWith(prefix));
		if (!hit) throw new Error(`unexpected fetch ${url}`);
		return (routes[hit] as () => Response)();
	}) as unknown as typeof fetch;
	return { asked };
}

const css = (weight: number, url: string) =>
	new Response(
		`@font-face {\n  font-family: 'X';\n  font-style: normal;\n  font-weight: ${weight};\n  src: url(${url}) format('truetype');\n}\n`,
		{ headers: { "content-type": "text/css; charset=utf-8" } },
	);
const font = (bytes: Uint8Array) =>
	new Response(bytes as Uint8Array<ArrayBuffer>, {
		headers: { "content-type": "font/ttf" },
	});

describe("project font folders", () => {
	test("scanFonts keeps the first directory's family and weight and reads only TTF and OTF", () => {
		const project = fontDir(
			"Demo-Regular.otf",
			"Demo-Bold.ttf",
			"Web-Bold.woff2",
			"Web-Bold.woff",
		);
		const library = fontDir(
			"Demo-Regular.ttf",
			"Demo-Black.otf",
			"Other-Medium.otf",
		);
		expect(scanFonts([project, library])).toEqual([
			{ family: "Demo", weight: 700, file: join(project, "Demo-Bold.ttf") },
			{ family: "Demo", weight: 400, file: join(project, "Demo-Regular.otf") },
			{ family: "Demo", weight: 900, file: join(library, "Demo-Black.otf") },
			{ family: "Other", weight: 500, file: join(library, "Other-Medium.otf") },
		]);
	});

	test("pickFont selects the nearest weight and prefers heavier ties", () => {
		const dir = fontDir(
			"Demo-Regular.otf",
			"Demo-Semibold.otf",
			"Demo-Bold.otf",
		);
		const fonts = scanFonts([dir]);
		expect(pickFont(fonts, "Demo", 600)?.file).toBe(
			join(dir, "Demo-Semibold.otf"),
		);
		expect(pickFont(fonts, "Demo", 650)?.file).toBe(join(dir, "Demo-Bold.otf"));
		expect(pickFont(fonts, "Missing", 400)).toBeUndefined();
	});
});

describe("WOFF and WOFF2 unpack to the sfnt HarfBuzz reads", () => {
	test("HarfBuzz cannot read WOFF2 itself: zero ascent and wrong widths (review of #1226)", () => {
		const raw = loadHarfBuzzFont(fontFixture("woff2"));
		const ttf = loadHarfBuzzFont(fontFixture("ttf"));
		expect(raw.metrics(100).ascent).toBe(0);
		expect(raw.measure(100)("안녕 Hello")).not.toBeCloseTo(
			ttf.measure(100)("안녕 Hello"),
			1,
		);
	});

	test("the unpacked WOFF and WOFF2 lay out like the TTF through fontLayouter: same widths, glyph x and baseline", async () => {
		const request = {
			text: "안녕 Hello 반가워요",
			family: "Gowun Dodum",
			weight: 400,
			size: 100,
			lineHeight: 120,
			letterSpacing: 0,
			maxWidth: 2000,
		};
		const blocks = [];
		for (const ext of ["ttf", "woff", "woff2"] as const) {
			const { data, extension } = await toSfnt(fontFixture(ext));
			expect(extension).toBe("ttf");
			const dir = temp();
			writeFileSync(join(dir, "Gowun Dodum-Regular.ttf"), data);
			blocks.push(fontLayouter(scanFonts([dir])).layouter(request));
		}
		const [ttf, woff, woff2] = blocks;
		expect(ttf?.widths[0]).toBeGreaterThan(500);
		expect(woff).toEqual(ttf);
		expect(woff2).toEqual(ttf);
		const ascent = loadHarfBuzzFont(
			(await toSfnt(fontFixture("woff2"))).data,
		).metrics(100).ascent;
		expect(ascent).toBeGreaterThan(50);
		expect(ascent).toBe(
			loadHarfBuzzFont(fontFixture("ttf")).metrics(100).ascent,
		);
	});

	test("woffToSfnt gives back every table of the TTF byte for byte", () => {
		const tables = (sfnt: Uint8Array) => {
			const v = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
			const out: Record<string, Uint8Array> = {};
			for (let i = 0; i < v.getUint16(4); i++) {
				const at = 12 + i * 16;
				const tag = new TextDecoder().decode(sfnt.subarray(at, at + 4));
				const offset = v.getUint32(at + 8);
				out[tag] = sfnt.subarray(offset, offset + v.getUint32(at + 12));
			}
			return out;
		};
		const ttf = tables(fontFixture("ttf"));
		expect(Object.keys(ttf).length).toBeGreaterThan(8);
		expect(tables(woffToSfnt(fontFixture("woff")))).toEqual(ttf);
	});

	test("woffToSfnt stops unpacking a table at its stated length (a small file cannot unpack to a huge one)", () => {
		// one table whose 1 MB of zeros deflate to about 1 KB, stated as 4 KB unpacked
		const packed = new Uint8Array(deflateSync(new Uint8Array(1024 * 1024)));
		const woff = new Uint8Array(64 + packed.length);
		const v = new DataView(woff.buffer);
		woff.set(new TextEncoder().encode("wOFF"), 0);
		v.setUint32(4, 0x00010000);
		v.setUint32(8, woff.length);
		v.setUint16(12, 1);
		woff.set(new TextEncoder().encode("head"), 44);
		v.setUint32(48, 64);
		v.setUint32(52, packed.length);
		v.setUint32(56, 4096);
		woff.set(packed, 64);
		// zlib stops at the cap (RangeError) instead of unpacking the whole megabyte and failing the length check after
		expect(() => woffToSfnt(woff)).toThrow(RangeError);
	});

	test("weightClass reads OS/2; toSfnt refuses what is not a font", async () => {
		expect(weightClass(fontFixture("ttf"))).toBe(400);
		await expect(
			toSfnt(new TextEncoder().encode("<html></html>")),
		).rejects.toThrow("not a supported font");
	});
});

describe("importFont (POST fonts/import)", () => {
	test("a Google Fonts weight: the css2 answer's file is unpacked to <Family>-<Style>.ttf; the second request downloads nothing", async () => {
		const project = temp();
		const file = "https://fonts.gstatic.com/s/gowundodum/v1/regular.woff2";
		const { asked } = fakeFetch({
			"https://fonts.googleapis.com/": () => css(400, file),
			[file]: () => font(fontFixture("woff2")),
		});
		const first = await importFont(project, "google-gowun-dodum", 400);
		expect(asked).toEqual([googleCssUrl("Gowun Dodum", 400), file]);
		expect(asked[0]).toBe(
			"https://fonts.googleapis.com/css2?family=Gowun+Dodum:wght@400",
		);
		expect(first).toEqual({
			source_id: "google-gowun-dodum",
			family: "Gowun Dodum",
			weight: 400,
			file: join(project, "fonts/Gowun Dodum-Regular.ttf"),
			downloaded: true,
		});
		const stored = new Uint8Array(readFileSync(first.file));
		expect(weightClass(stored)).toBe(400);
		expect(loadHarfBuzzFont(stored).metrics(100)).toEqual(
			loadHarfBuzzFont(fontFixture("ttf")).metrics(100),
		);
		const again = await importFont(project, "google-gowun-dodum", 400);
		expect(again.downloaded).toBe(false);
		expect(asked).toHaveLength(2);
	});

	test("the cache matches the exact weight only: a Bold request next to a Regular file downloads Bold", async () => {
		const project = temp();
		mkdirSync(join(project, "fonts"));
		writeFileSync(
			join(project, "fonts/Noto Sans KR-Regular.ttf"),
			fontFixture("ttf"),
		);
		const { asked } = fakeFetch({
			"https://fonts.googleapis.com/": () =>
				css(700, "https://fonts.gstatic.com/s/x/bold.ttf"),
			"https://fonts.gstatic.com/": () => font(fontFixture("ttf")),
		});
		const bold = await importFont(project, "google-noto-sans-kr", 700);
		expect(bold.downloaded).toBe(true);
		expect(bold.file).toBe(join(project, "fonts/Noto Sans KR-Bold.ttf"));
		expect(asked[0]).toEndWith(":wght@700");
	});

	test("a 눈누 font is its one file at the catalogue weight, WOFF unpacked", async () => {
		const project = temp();
		fakeFetch({
			"https://cdn.jsdelivr.net/gh/projectnoonnu/": () =>
				font(fontFixture("woff")),
		});
		const imported = await importFont(project, "noonnu-gmarket-sans", 500);
		expect(imported.file).toBe(join(project, "fonts/Gmarket Sans-Medium.ttf"));
		expect(scanFonts([join(project, "fonts")])).toEqual([
			{ family: "Gmarket Sans", weight: 500, file: imported.file },
		]);
		await expect(
			importFont(project, "noonnu-gmarket-sans", 700),
		).rejects.toThrow("has weights 500, not 700");
	});

	test("refused before any download: unknown id, a weight the font lacks, a library family", async () => {
		const project = temp();
		const { asked } = fakeFetch({});
		await expect(importFont(project, "nope", 400)).rejects.toThrow(
			'no online font "nope"',
		);
		await expect(
			importFont(project, "google-black-han-sans", 700),
		).rejects.toThrow("has weights 400, not 700");
		await expect(
			importFont(project, "google-noto-sans-kr", 450),
		).rejects.toThrow("not 450");
		await expect(importFont(project, "noonnu-pretendard", 400)).rejects.toThrow(
			"Pretendard is a library font",
		);
		expect(asked).toEqual([]);
	});

	test("redirects are followed by hand and each hop must stay on the provider's hosts", async () => {
		const project = temp();
		const first = fakeFetch({
			"https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_2001": () =>
				new Response(null, {
					status: 302,
					headers: { location: "https://evil.example/font.woff" },
				}),
		});
		await expect(
			importFont(project, "noonnu-gmarket-sans", 500),
		).rejects.toThrow("outside the provider's hosts");
		expect(first.asked).toHaveLength(1);
		fakeFetch({
			"https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_2001": () =>
				new Response(null, {
					status: 301,
					headers: {
						location: "/gh/projectnoonnu/moved/GmarketSansMedium.woff",
					},
				}),
			"https://cdn.jsdelivr.net/gh/projectnoonnu/moved/": () =>
				font(fontFixture("woff")),
		});
		expect(
			(await importFont(project, "noonnu-gmarket-sans", 500)).downloaded,
		).toBe(true);
	});

	test("the css2 answer must have exactly one block of the weight", () => {
		expect(() =>
			cssFontUrl(
				"@font-face { font-weight: 400; src: url(https://a/b.ttf); }",
				700,
			),
		).toThrow("no font for weight 700");
		const split =
			"@font-face { font-weight: 400; src: url(https://a/1.woff2); unicode-range: U+0-FF; }\n" +
			"@font-face { font-weight: 400; src: url(https://a/2.woff2); unicode-range: U+AC00-D7A3; }";
		expect(() => cssFontUrl(split, 400)).toThrow("into 2 parts");
		expect(
			cssFontUrl(
				"@font-face { font-weight: 700; src: url(https://fonts.gstatic.com/x.ttf) format('truetype'); }",
				700,
			),
		).toBe("https://fonts.gstatic.com/x.ttf");
	});
});
