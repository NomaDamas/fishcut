// `capcut import` / `capcut write` of texts, fonts and still stickers on a synthetic draft (all values plainly fake;
// the font is the repository's own OFL Pretendard, standing in for a CapCut bundle font).
import "./capcut-edit-env.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entriesOf } from "@fishcut/core/capcut/entries";
import { syntheticDrafts } from "@fishcut/core/capcut/synthetic-drafts";
import { LIBRARY_FONTS } from "@fishcut/core/library";
import { run } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-import-text-test-"));
const fontRoot = join(temp, "roots", "Fonts");
const FONT_PATH =
	"/fake-home/Library/Containers/com.lemon.lvoverseas/Data/Library/Fonts/Pretendard-Regular.otf";
const priorRoots = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
beforeAll(() => {
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = fontRoot;
});
afterAll(() => {
	if (priorRoots === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = priorRoots;
	rmSync(temp, { recursive: true, force: true });
});

mkdirSync(fontRoot, { recursive: true });
copyFileSync(
	join(LIBRARY_FONTS, "Pretendard-Regular.otf"),
	join(fontRoot, "Pretendard-Regular.otf"),
);
// a 4x3 PNG header is enough for the size rule; the content check wants a real signature and IHDR
const png = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAAFklEQVR4nGP8z8Dwn4EIwESMolGFgwMAAKZfAgkLPaM3AAAAAElFTkSuQmCC",
	"base64",
);
const stickerFile = join(temp, "fake-sticker.png");
writeFileSync(stickerFile, png);

const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(
		file,
		text.replaceAll("/synthetic-media", join(temp, "media")),
		"utf8",
	);
}
mkdirSync(join(temp, "media"));
const draft = join(src, "synthetic-basic");
function timelineFiles(dir: string): string[] {
	const t = join(dir, "Timelines");
	return existsSync(t)
		? readdirSync(t)
				.map((d) => join("Timelines", d, "draft_info.json"))
				.filter((rel) => existsSync(join(dir, rel)))
		: [];
}
function firstTextEntry(draftInfo: unknown) {
	const entry = entriesOf(draftInfo, "texts")[0];
	if (typeof entry?.content !== "string")
		throw new Error("Expected text entry with JSON content");
	const content = JSON.parse(entry.content) as {
		text: string;
		styles: [Record<string, unknown>, ...Record<string, unknown>[]];
	};
	return { entry, content };
}
// give the text a font, a size, an outline and a box, and the sticker a real image
for (const rel of ["draft_info.json", ...timelineFiles(draft)]) {
	const p = join(draft, rel);
	const j = JSON.parse(readFileSync(p, "utf8"));
	const { entry: t, content: c } = firstTextEntry(j);
	t.font_path = FONT_PATH;
	t.check_flag = 7 + 8 + 16;
	t.background_style = 1;
	t.background_color = "#000000";
	t.background_alpha = 1;
	t.background_width = 0.14;
	t.background_height = 0.14;
	t.line_spacing = 0.02;
	t.alignment = 1;
	t.has_shadow = false;
	c.styles[0].font = { path: FONT_PATH, id: "" };
	c.styles[0].size = 10;
	c.styles[0].strokes = [
		{
			width: 0.08,
			mode: 0,
			content: { solid: { color: [0, 0, 0] }, render_type: "solid" },
		},
	];
	t.content = JSON.stringify(c);
	t.font_size = 10;
	(entriesOf(j, "stickers")[0] as Record<string, unknown>).path = stickerFile;
	writeFileSync(p, JSON.stringify(j), "utf8");
}

async function cli(args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("import of texts and stickers", () => {
	test("the font file is copied into the project's fonts/ and the text asset names it, sized by the rules [feature: text-font]", async () => {
		const project = join(temp, "p1");
		const r = await cli(["import", draft, "--out", project]);
		expect(r.err).toBe("");
		expect(existsSync(join(project, "fonts/Pretendard-Regular.otf"))).toBe(
			true,
		);
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		) as {
			canvas: { width: number };
			assets: { kind: string; props: Record<string, unknown> }[];
		};
		const text = doc.assets.find((a) => a.kind === "text") as {
			props: Record<string, unknown>;
		};
		expect(text.props.font_family).toBe("Pretendard");
		expect(text.props.font_weight).toBe(400);
		// size 10 on this canvas: em = size * width * 0.004934
		expect(text.props.font_size as number).toBeCloseTo(
			10 * doc.canvas.width * 0.004934,
			6,
		);
		expect(text.props.stroke_color).toBe("#000000");
		expect(text.props.background).toBe("#000000");
	});

	test("an unedited project writes the draft back with the same draft_info.json bytes [feature: text-basic]", async () => {
		const project = join(temp, "p2");
		await cli(["import", draft, "--out", project]);
		const out = join(temp, "written", "fishcut-test-text-same");
		const w = await cli(["write", project, "--out", out]);
		expect(w.code).toBe(0);
		expect(readFileSync(join(out, "draft_info.json"), "utf8")).toBe(
			readFileSync(join(draft, "draft_info.json"), "utf8"),
		);
	});

	test("editing the size in the project document changes the draft's size fields, in the entry and the style [feature: text-basic]", async () => {
		const project = join(temp, "p3");
		await cli(["import", draft, "--out", project]);
		const docFile = join(project, "document.json");
		const doc = JSON.parse(readFileSync(docFile, "utf8")) as {
			canvas: { width: number };
			assets: { kind: string; props: Record<string, unknown> }[];
		};
		const text = doc.assets.find((a) => a.kind === "text") as {
			props: Record<string, unknown>;
		};
		text.props.font_size = 20 * doc.canvas.width * 0.004934;
		text.props.color = "#FF0000";
		writeFileSync(docFile, JSON.stringify(doc), "utf8");
		const out = join(temp, "written", "fishcut-test-text-edit");
		const w = await cli(["write", project, "--out", out]);
		expect(w.code).toBe(0);
		const j = JSON.parse(readFileSync(join(out, "draft_info.json"), "utf8"));
		const { entry: t, content: c } = firstTextEntry(j);
		expect(t.font_size).toBeCloseTo(20, 9);
		expect(t.text_color).toBe("#ff0000");
		expect(c.styles[0].size).toBeCloseTo(20, 9);
	});

	test("a still sticker image becomes an image asset with the file's size, and writes back unchanged [feature: sticker]", async () => {
		const project = join(temp, "p4");
		const r = await cli(["import", draft, "--out", project]);
		expect(r.err).toBe("");
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		) as {
			assets: {
				kind: string;
				name?: string;
				props: Record<string, unknown>;
				capcut?: { list?: string };
			}[];
		};
		const sticker = doc.assets.find((a) => a.capcut?.list === "stickers") as {
			kind: string;
			props: Record<string, unknown>;
		};
		expect(sticker.kind).toBe("image");
		expect(sticker.props.width).toBe(4);
		expect(sticker.props.height).toBe(3);
		const out = join(temp, "written", "fishcut-test-text-sticker");
		await cli(["write", project, "--out", out]);
		expect(
			entriesOf(
				JSON.parse(readFileSync(join(out, "draft_info.json"), "utf8")),
				"stickers",
			)[0],
		).toEqual(
			entriesOf(
				JSON.parse(readFileSync(join(draft, "draft_info.json"), "utf8")),
				"stickers",
			)[0],
		);
	});

	test("an emoji sticker becomes a text asset with the glyph and writes back unchanged [feature: sticker]", async () => {
		const other = join(temp, "src", "synthetic-emoji");
		cpSync(draft, other, { recursive: true });
		for (const rel of ["draft_info.json", ...timelineFiles(other)]) {
			const p = join(other, rel);
			const j = JSON.parse(readFileSync(p, "utf8"));
			const st = entriesOf(j, "stickers")[0] as Record<string, unknown>;
			st.path = "";
			st.unicode = "\u{1F600}";
			writeFileSync(p, JSON.stringify(j), "utf8");
		}
		const project = join(temp, "p-emoji");
		const r = await cli(["import", other, "--out", project]);
		expect(r.err).toBe("");
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		) as {
			assets: {
				kind: string;
				props: Record<string, unknown>;
				capcut?: { list?: string };
			}[];
		};
		const emoji = doc.assets.find((a) => a.capcut?.list === "stickers");
		expect(emoji?.kind).toBe("text");
		expect(emoji?.props.text).toBe("\u{1F600}");
		const out = join(temp, "written", "fishcut-test-text-emoji");
		await cli(["write", project, "--out", out]);
		expect(
			entriesOf(
				JSON.parse(readFileSync(join(out, "draft_info.json"), "utf8")),
				"stickers",
			)[0],
		).toEqual(
			entriesOf(
				JSON.parse(readFileSync(join(other, "draft_info.json"), "utf8")),
				"stickers",
			)[0],
		);
	});

	test("a font that has no glyph for the words is not used: the text keeps the default font and the import says so [feature: text-font]", async () => {
		const other = join(temp, "src", "synthetic-thai");
		cpSync(draft, other, { recursive: true });
		for (const rel of ["draft_info.json", ...timelineFiles(other)]) {
			const p = join(other, rel);
			const j = JSON.parse(readFileSync(p, "utf8"));
			const { entry: t, content: c } = firstTextEntry(j);
			c.text = "\u0e01\u0e02\u0e03";
			c.styles[0].range = [0, 3];
			t.content = JSON.stringify(c);
			writeFileSync(p, JSON.stringify(j), "utf8");
		}
		const project = join(temp, "p5");
		const r = await cli(["import", other, "--out", project]);
		expect(r.err).toBe("");
		expect(existsSync(join(project, "fonts"))).toBe(false);
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		) as {
			assets: { kind: string; props: Record<string, unknown> }[];
		};
		const text = doc.assets.find((a) => a.kind === "text") as {
			props: Record<string, unknown>;
		};
		expect(text.props.font_family).toBe("Pretendard");
	});
});
