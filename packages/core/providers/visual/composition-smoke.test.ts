// Real smoke run: the pinned HyperFrames CLI renders the fixture composition (../test/fixtures/caption-card, 3 s,
// 1080x1920) through the shipped provider and model, once as H.264 MP4 and once as VP9 alpha WebM, and ffprobe
// reads each clip back. Heavy (Chrome, a few seconds each): it runs only with FISHCUT_HF_SMOKE=1 and when the
// pinned binary is installed. Run it through the heavy lock:
//   bash scripts/proof/heavy/hf-render-smoke.sh
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFPROBE } from "../../ffmpeg/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { createDefaultProviders } from "../setup.ts";
import { compositionOutline } from "./composition.ts";
import type { HyperFramesProvider } from "./hyperframes.ts";

const FIXTURE = join(import.meta.dir, "..", "test", "fixtures", "caption-card");
const { registry, catalog } = createDefaultProviders();
const model = catalog.defaultFor(CAPABILITIES.visualComposition, "ko");
const provider = registry.require<HyperFramesProvider>(
	model?.served_by ?? "",
	CAPABILITIES.visualComposition,
);
const ready = await provider.available();
const enabled = process.env.FISHCUT_HF_SMOKE === "1";
const run = enabled && ready.ok;
if (!run)
	console.log(
		`HyperFrames smoke skipped: ${enabled ? ready.reason : "set FISHCUT_HF_SMOKE=1 (scripts/proof/heavy/hf-render-smoke.sh)"}`,
	);

function ffprobe(file: string): string {
	const r = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-show_entries",
		"stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate",
		"-of",
		"compact",
		file,
	]);
	if (r.exitCode !== 0)
		throw new Error(`ffprobe refused ${file}: ${r.stderr.toString()}`);
	return r.stdout.toString().trim();
}

describe("real HyperFrames provider (smoke)", () => {
	test.skipIf(!run)(
		"renders the fixture composition to an MP4 and an alpha WebM that ffprobe accepts",
		async () => {
			if (!model) throw new Error("no default visual_composition model");
			const outline = compositionOutline(
				await Bun.file(join(FIXTURE, "index.html")).text(),
			);
			const dir = mkdtempSync(join(tmpdir(), "fc-hf-smoke."));
			try {
				for (const alpha of [false, true]) {
					const out = join(dir, `clip.${alpha ? "webm" : "mp4"}`);
					const started = performance.now();
					const clip = await provider.renderComposition(
						{ model, dir: FIXTURE, alpha, out },
						{ workDir: mkdtempSync(join(dir, "work-")) },
					);
					const ms = Math.round(performance.now() - started);
					const probe = ffprobe(out);
					console.log(
						`HyperFrames smoke ${alpha ? "webm" : "mp4"}: ${ms} ms, ${clip.frames} frames, ${clip.w}x${clip.h}, gpu ${clip.browser_gpu}, alpha ${clip.alpha} | ${probe}`,
					);
					expect(clip.w).toBe(outline.w);
					expect(clip.h).toBe(outline.h);
					expect(clip.fps).toBe(outline.fps);
					expect(
						Math.abs(clip.frames - (outline.duration_us * outline.fps) / 1e6),
					).toBeLessThanOrEqual(1);
					expect(clip.alpha).toBe(alpha);
					expect(clip.browser_gpu).toBe(String(model.params.browser_gpu));
					expect(probe).toContain(alpha ? "codec_name=vp9" : "codec_name=h264");
					expect(probe).toContain("width=1080|height=1920");
				}
				// the fixture folder got nothing from HyperFrames (it rendered a copy)
				expect(readdirSync(FIXTURE)).toEqual(["index.html"]);
				expect(existsSync(join(FIXTURE, ".hyperframes"))).toBe(false);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
		300_000,
	);
});
