// The stick-figure rig preset on the current path: assemble a topic of hyperframes/rig/presets/stick-figure into a
// composition folder (packages/core/providers/visual/hyperframes/python/stick_preset.py, which owns the files and the
// pins) and render it through the HyperFrames provider like any other composition. A tool script, not provider code:
// it imports the provider registry (providers/setup.ts), so it lives here and no provider imports it (#1873).
//   bun scripts/tools/stick-preset.ts <topic> <out.mp4>     (heavy: Chrome; use the heavy lock)
//   bun scripts/tools/stick-preset.ts --list
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CAPABILITIES } from "../../packages/core/providers/capabilities.ts";
import { createDefaultProviders } from "../../packages/core/providers/setup.ts";
import type { CompositionClip } from "../../packages/core/providers/visual/composition.ts";
import type { HyperFramesProvider } from "../../packages/core/providers/visual/hyperframes.ts";

export const ASSEMBLER = resolve(
	import.meta.dir,
	"../../packages/core/providers/visual/hyperframes/python/stick_preset.py",
);

function python(args: readonly string[]): string {
	const r = Bun.spawnSync(["python3", ASSEMBLER, ...args]);
	if (r.exitCode !== 0)
		throw new Error(
			`stick_preset.py ${args.join(" ")}: ${r.stderr.toString().trim()}`,
		);
	return r.stdout.toString().trim();
}

/** The topic names of the preset. */
export function stickTopics(): string[] {
	return python(["--list"]).split("\n").filter(Boolean);
}

/** Assembles `topic` into `dir` (replaced) and returns the folder. */
export function assembleStickTopic(
	topic: string,
	dir: string,
	assets: { logos?: string; gsap?: string } = {},
): string {
	const args = [topic, "--out", dir];
	if (assets.logos) args.push("--logos", assets.logos);
	if (assets.gsap) args.push("--gsap", assets.gsap);
	return python(args);
}

/** Assembles `topic`, renders it through the default visual_composition provider and model, writes the MP4 to `out`. */
export async function renderStickTopic(
	topic: string,
	out: string,
): Promise<CompositionClip> {
	const { registry, catalog } = createDefaultProviders();
	const model = catalog.defaultFor(CAPABILITIES.visualComposition, "ko");
	if (!model) throw new Error("no default visual_composition model");
	const provider = registry.require<HyperFramesProvider>(
		model.served_by,
		CAPABILITIES.visualComposition,
	);
	const tmp = mkdtempSync(join(tmpdir(), "fc-stick-preset."));
	try {
		const dir = assembleStickTopic(topic, join(tmp, "composition"));
		return await provider.renderComposition(
			{ model, dir, alpha: false, out: resolve(out) },
			{ workDir: mkdtempSync(join(tmp, "work-")) },
		);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const [topic, out] = process.argv.slice(2);
	if (topic === "--list") console.log(stickTopics().join("\n"));
	else if (!topic || !out)
		throw new Error("usage: stick-preset.ts <topic> <out.mp4> | --list");
	else {
		const started = performance.now();
		const clip = await renderStickTopic(topic, out);
		console.log(
			JSON.stringify({
				topic,
				...clip,
				ms: Math.round(performance.now() - started),
			}),
		);
	}
}
