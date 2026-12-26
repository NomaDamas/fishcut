// The stick-figure rig preset on the editor path. Fast: every topic assembles into a folder whose root declares a
// 1080x1920, 30 fps composition (compositionOutline reads it, the way the daemon does before a render). Heavy, only
// with FISHCUT_HF_SMOKE=1 and the pinned binary installed (run it through the heavy lock):
//   bash scripts/proof/heavy/hf-render-smoke.sh   (runs this file too)
// each topic renders through the shipped HyperFrames provider and ffprobe reads the clip back.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPABILITIES } from "../../packages/core/providers/capabilities.ts";
import { createDefaultProviders } from "../../packages/core/providers/setup.ts";
import { compositionOutline } from "../../packages/core/providers/visual/composition.ts";
import type { HyperFramesProvider } from "../../packages/core/providers/visual/hyperframes.ts";
import { assembleStickTopic, stickTopics } from "./stick-preset.ts";

const TOPICS = ["notice-en", "notice-ko", "office-en", "office-ko"];
const gsap = require.resolve("gsap/dist/gsap.min.js");
const { registry, catalog } = createDefaultProviders();
const model = catalog.defaultFor(CAPABILITIES.visualComposition, "ko");
const provider = registry.require<HyperFramesProvider>(
	model?.served_by ?? "",
	CAPABILITIES.visualComposition,
);
const ready = await provider.available();
const run = process.env.FISHCUT_HF_SMOKE === "1" && ready.ok;

describe("stick-figure rig preset", () => {
	let fixture: string;
	let logos: string;
	beforeAll(() => {
		fixture = mkdtempSync(join(tmpdir(), "fc-stick-fixture."));
		logos = join(fixture, "logos");
		execFileSync("python3", [
			join(import.meta.dir, "tests/stick_logo_fixtures.py"),
			logos,
		]);
	});
	afterAll(() => rmSync(fixture, { recursive: true, force: true }));

	test("reports the missing topic logo in the selected folder", () => {
		expect(() =>
			assembleStickTopic("office-en", join(fixture, "out"), {
				logos: fixture,
				gsap,
			}),
		).toThrow(`logo slack.svg is not in ${fixture}`);
	});

	test("lists the two AutoRAG topics in both languages", () => {
		expect(stickTopics()).toEqual(TOPICS);
	});

	// one test per topic: each runs stick_preset.py as a Python child process, so one test waits for one process. The
	// bound is far above an idle run (about a second) and keeps a loaded machine from ending at bun's default 5 s.
	for (const topic of TOPICS) {
		test(`topic ${topic} assembles into a composition the daemon can read`, () => {
			const tmp = mkdtempSync(join(tmpdir(), "fc-stick-asm."));
			try {
				const dir = assembleStickTopic(topic, join(tmp, topic), {
					logos,
					gsap,
				});
				const outline = compositionOutline(
					readFileSync(join(dir, "index.html"), "utf8"),
				);
				expect(outline).toMatchObject({
					id: "main",
					w: 1080,
					h: 1920,
					fps: 30,
				});
				expect(outline.duration_us / 1e6).toBeGreaterThan(30);
			} finally {
				rmSync(tmp, { recursive: true, force: true });
			}
		}, 60_000);
	}

	test.skipIf(!run)(
		"renders every topic through the HyperFrames provider",
		async () => {
			if (!model) throw new Error("no default visual_composition model");
			const tmp = mkdtempSync(join(tmpdir(), "fc-stick-render."));
			try {
				for (const topic of TOPICS) {
					const dir = assembleStickTopic(topic, join(tmp, `c-${topic}`), {
						logos,
						gsap,
					});
					const outline = compositionOutline(
						readFileSync(join(dir, "index.html"), "utf8"),
					);
					const clip = await provider.renderComposition(
						{ model, dir, alpha: false, out: join(tmp, `${topic}.mp4`) },
						{ workDir: mkdtempSync(join(tmp, "work-")) },
					);
					console.log(
						`stick preset ${topic}: ${clip.frames} frames, ${clip.w}x${clip.h}, gpu ${clip.browser_gpu}`,
					);
					expect([clip.w, clip.h, clip.fps]).toEqual([1080, 1920, 30]);
					expect(
						Math.abs(clip.frames - (outline.duration_us * outline.fps) / 1e6),
					).toBeLessThanOrEqual(1);
				}
			} finally {
				rmSync(tmp, { recursive: true, force: true });
			}
		},
		1_800_000,
	);
});
