// Writes the Chrome HTML glyph positions of the bench's Korean samples to packages/core/test/fixtures/
// korean-reference.json, so `bun test packages/core` can check the planner's HarfBuzz layout against the same
// reference F1 measured without starting Electron. Rerun after changing TEXT_SAMPLES, the font or Electron:
//   bun scripts/proof/bench/compositor/make-text-reference.ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runBrowser } from "./browser/run.ts";
import { TEXT_SAMPLES } from "./scene.ts";
import type { TextReference } from "./text.ts";

const ROOT = resolve(import.meta.dir, "../../../..");
const OUT = join(ROOT, "packages/core/test/fixtures/korean-reference.json");

const dir = await mkdtemp(join(tmpdir(), "text-ref-"));
try {
	const r = await runBrowser(
		ROOT,
		dir,
		1,
		TEXT_SAMPLES.map((s) => ({
			id: s.id,
			fn: "textReference",
			args: [s, 0],
		})),
	);
	const samples = TEXT_SAMPLES.map((s) => {
		const ref = r.tasks[s.id] as TextReference;
		return {
			sample: s,
			baseline: ref.baseline,
			glyphs: ref.glyphs.map((g) => ({
				index: g.index,
				text: g.text,
				x: g.x,
				line: g.line,
			})),
		};
	});
	await Bun.write(
		OUT,
		`${JSON.stringify(
			{
				source:
					"Chrome HTML text in Electron (scripts/proof/bench/compositor/browser/page.ts textReference)",
				chrome: r.chrome,
				electron: r.electron,
				font: "packages/core/library/fonts/Pretendard-SemiBold.otf",
				samples,
			},
			null,
			"\t",
		)}\n`,
	);
	console.log(`wrote ${OUT} (${samples.length} samples, Chrome ${r.chrome})`);
} finally {
	await rm(dir, { recursive: true, force: true });
}
