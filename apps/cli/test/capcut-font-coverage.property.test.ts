import { expect, test } from "bun:test";
import {
	existsSync,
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
import type { VideoDocument } from "@fishcut/core/document";
import { importDraft } from "../src/capcut-draft.ts";

const fontDir = join(import.meta.dir, "../../server/test/fixtures/fonts");
const font = join(fontDir, "GowunDodumSubset.ttf");
// This OFL fixture contains the letters of “Hello 안녕 반가워요” and a space.
// It lacks digits, other Hangul syllables such as 강, and the lemon emoji.
type Caption = { text: string; covered: boolean };

function captions(): Caption[] {
	const cases: Caption[] = [];
	for (const word of ["Hello", "안녕", "반가워요", "H 가"]) {
		cases.push({ text: word, covered: true });
		for (const missing of ["7", "강", "🍋"]) {
			for (let i = 0; i <= word.length; i++) {
				cases.push({
					text: word.slice(0, i) + missing + word.slice(i),
					covered: false,
				});
			}
		}
	}
	return cases;
}

// d38e23217 selects a font for each caption during CapCut import.
// The retired V1 importer warned about a fixed sample when adding a font.
test("CapCut import selects and copies a font exactly when it covers a caption", () => {
	const root = mkdtempSync(join(tmpdir(), "fishcut-glyphs-"));
	const priorRoots = process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
	process.env.FISHCUT_CAPCUT_CACHE_ROOTS = fontDir;
	try {
		const cases = captions();
		for (const [name, batch] of Object.entries({
			mixed: cases,
			reversed: [...cases].reverse(),
			fallback: cases.filter((c) => !c.covered),
		})) {
			const draft = join(root, name);
			mkdirSync(draft);
			const info = JSON.parse(
				syntheticDrafts()["synthetic-basic/draft_info.json"] as string,
			);
			const track = info.tracks.find(
				(t: { type: string }) => t.type === "text",
			);
			const texts = entriesOf(info, "texts");
			const template = texts[0];
			const segment = track.segments[0];
			texts.splice(
				0,
				texts.length,
				...batch.map(({ text }, i) => ({
					...template,
					id: `caption-${i}`,
					content: JSON.stringify({
						text,
						styles: [{ range: [0, [...text].length], size: 6 }],
					}),
					font_path: font,
				})),
			);
			info.tracks = [
				{
					...track,
					segments: batch.map((_, i) => ({
						...segment,
						id: `segment-${i}`,
						material_id: `caption-${i}`,
						extra_material_refs: [],
						target_timerange: { start: i * 10_000, duration: 10_000 },
					})),
				},
			];
			writeFileSync(join(draft, "draft_info.json"), JSON.stringify(info));

			const project = join(root, `project-${name}`);
			const summary = importDraft(draft, project);
			const doc: VideoDocument = JSON.parse(
				readFileSync(join(project, "document.json"), "utf8"),
			);
			const assets = new Map(doc.assets.map((asset) => [asset.id, asset]));
			const fallbacks = summary.notDrawn.filter((note) =>
				note.what.includes("default font"),
			);
			expect(fallbacks.map((n) => n.id).sort()).toEqual(
				batch.flatMap((c, i) => (c.covered ? [] : [`caption-${i}`])).sort(),
			);
			for (const [i, { text, covered }] of batch.entries()) {
				expect(assets.get(`caption-${i}`)?.props).toMatchObject({
					text,
					font_family: covered ? "GowunDodum" : "Pretendard",
				});
			}
			const copied = join(project, "fonts", "GowunDodum-Regular.ttf");
			if (batch.some((c) => c.covered)) {
				expect(readFileSync(copied)).toEqual(readFileSync(font));
			} else {
				expect(existsSync(copied)).toBe(false);
			}
		}
	} finally {
		if (priorRoots === undefined) delete process.env.FISHCUT_CAPCUT_CACHE_ROOTS;
		else process.env.FISHCUT_CAPCUT_CACHE_ROOTS = priorRoots;
		rmSync(root, { recursive: true, force: true });
	}
});
