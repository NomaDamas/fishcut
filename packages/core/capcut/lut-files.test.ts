// Finding a colour lookup file in the local CapCut files (lut-files.ts), on a made-up "User Data" tree.
import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveLutFile } from "./lut-files.ts";

const temp = mkdtempSync(join(tmpdir(), "lut-files-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const root = join(temp, "User Data");
const outside = join(temp, "outside");
const put = (rel: string, base = root) => {
	const f = join(base, rel);
	mkdirSync(join(f, ".."), { recursive: true });
	writeFileSync(f, "x");
	return f;
};
const cube = put("Resources/Lut/a/a.cube");
const filterPng = put("Cache/effect/1/h/filter/filter.png");
const vf = put("Cache/effect/2/h/AmazingFeature/texture/filter.cube.vf");
const lumi = put(
	"Cache/effect/3/h/AmazingFeature/effects/LumiLvFilter/image/filter.png",
);
const lumiLook = put(
	"Cache/effect/3/h/AmazingFeature/resource/images/lut21.png",
);
const secret = put("secret.png", outside);
put("Projects/com.lveditor.draft/d/draft_cover.png");
put("Projects/com.lveditor.draft/d/Resources/pic.png");
put("Cache/other/x.png");
mkdirSync(join(root, "Cache/effect/9"), { recursive: true });
symlinkSync(join(root, "Projects"), join(root, "Cache/effect/9/h"));
symlinkSync(outside, join(root, "link"));
put("Resources/Lut/notes.txt");
const roots = [root];

// #1307 (5edcc5f48): use only ordinary synthetic colour-table resources in this directory policy.
test("only designated colour-table folders supply a lookup, independent of the generated table name", () => {
	const folders = [
		{ parent: "Resources/Lut", draws: true },
		{ parent: "Cache/effect", draws: true },
		{ parent: "Resources/Brushes", draws: false },
		{ parent: "Cache/thumbnails", draws: false },
	];
	for (let i = 0; i < 8; i++) {
		for (const { parent, draws } of folders) {
			const relative = `${parent}/palette-${i}/colour-${i}.cube`;
			const file = put(relative);
			expect(resolveLutFile(relative, roots)).toBe(draws ? file : undefined);
		}
	}
});

describe("resolveLutFile", () => {
	test("a file path and the folders of the three bundle forms resolve to the table file", () => {
		expect(resolveLutFile("Resources/Lut/a/a.cube", roots)).toBe(cube);
		expect(resolveLutFile("Cache/effect/1/h", roots)).toBe(filterPng);
		expect(resolveLutFile("Cache/effect/2/h", roots)).toBe(vf);
		// a Lumi graph's own look picture comes before the filter pass's identity picture
		expect(resolveLutFile("Cache/effect/3/h", roots)).toBe(lumiLook);
		expect(lumi).toContain("LumiLvFilter");
	});

	test("a path that is missing, climbs out, is absolute, leaves through a link or is not a table gives undefined", () => {
		expect(resolveLutFile("Resources/Lut/none.cube", roots)).toBeUndefined();
		expect(resolveLutFile("../outside/secret.png", roots)).toBeUndefined();
		expect(resolveLutFile(secret, roots)).toBeUndefined();
		expect(resolveLutFile("link/secret.png", roots)).toBeUndefined();
		expect(resolveLutFile("Resources/Lut/notes.txt", roots)).toBeUndefined();
		expect(resolveLutFile("", roots)).toBeUndefined();
		// the user's own drafts and anything outside the lookup folders are never served, even as a .png under User Data
		expect(
			resolveLutFile("Projects/com.lveditor.draft/d/draft_cover.png", roots),
		).toBeUndefined();
		expect(
			resolveLutFile("Projects/com.lveditor.draft/d/Resources/pic.png", roots),
		).toBeUndefined();
		expect(resolveLutFile("Cache/other/x.png", roots)).toBeUndefined();
		// a link inside the lookup folders that leads into Projects/ is refused too
		expect(
			resolveLutFile(
				"Cache/effect/9/h/com.lveditor.draft/d/draft_cover.png",
				roots,
			),
		).toBeUndefined();
		expect(resolveLutFile("Cache", roots)).toBeUndefined();
	});
});
