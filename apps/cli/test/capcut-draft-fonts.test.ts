// `./fishcut capcut` edits of a text in its own font (#2712): the preview and the daemon read the same font, so a font
// or a line spacing given in CapCut's units is what the draft gets.
import "./capcut-edit-env.ts";
import { afterAll, expect, test } from "bun:test";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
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

const temp = mkdtempSync(join(tmpdir(), "capcut-draft-fonts-cli-"));
const fonts = join(temp, "Fonts");
const priorRoots = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
process.env.FISHCUT_CAPCUT_CACHE_ROOTS = fonts;
afterAll(() => {
	rmSync(temp, { recursive: true, force: true });
	if (priorRoots === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = priorRoots;
});
mkdirSync(fonts, { recursive: true });
const font = join(fonts, "Fake.ttf");
// OFL fixture: its line height is not Pretendard's
copyFileSync(
	join(
		import.meta.dir,
		"../../server/test/fixtures/fonts/GowunDodumSubset.ttf",
	),
	font,
);
const other = join(fonts, "Other.otf");
copyFileSync(join(LIBRARY_FONTS, "Pretendard-SemiBold.otf"), other);

const src = join(temp, "src");
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(src, rel);
	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, text, "utf8");
}

async function capcut(...args: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await run(["capcut", ...args, "--json"], {
		out: (t) => out.push(t),
		err: (t) => err.push(t),
		stdin: async () => "",
		cwd: temp,
	});
	return { code, text: `${out.join("\n")}${err.join("\n")}` };
}
const entry = (draft: string) =>
	entriesOf(
		JSON.parse(readFileSync(join(draft, "draft_info.json"), "utf8")),
		"texts",
	).find((m) => String(m.content).includes("Hello")) as {
		[k: string]: unknown;
	};

test("text font, text style --line-spacing and a dry run on a text in its own font", async () => {
	const draft = join(temp, "drafts", "fishcut-test-fonts");
	cpSync(join(src, "synthetic-basic"), draft, { recursive: true });
	const ok = async (...args: string[]) => {
		const r = await capcut(...args);
		expect(r.code, r.text).toBe(0);
	};
	await ok(
		...["text", "add", draft, "--text", "Hello", "--at", "1s"],
		...["--duration", "2s", "--in-place"],
	);
	const shown = JSON.parse((await capcut("show", draft)).text) as {
		tracks: { segments: { id: string; text?: string }[] }[];
	};
	const id = shown.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.text === "Hello")?.id as string;
	const at = [draft, "--segment", id];
	const added = entry(draft).line_spacing;
	for (const file of [font, other, font]) {
		await ok("text", "font", ...at, "--font", file, "--in-place");
		expect(entry(draft)).toMatchObject({
			font_path: file,
			line_spacing: added,
		});
	}
	await ok("text", "style", ...at, "--line-spacing", "0.3", "--dry-run");
	expect(entry(draft).line_spacing).toBe(added);
	await ok("text", "style", ...at, "--line-spacing", "0.3", "--in-place");
	expect(entry(draft)).toMatchObject({ font_path: font, line_spacing: 0.3 });
	await ok("undo", draft);
	await ok("undo", draft);
	expect(entry(draft)).toMatchObject({ font_path: other, line_spacing: added });
}, 60_000);
