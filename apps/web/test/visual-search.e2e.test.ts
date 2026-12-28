// 사진과 영상 검색 in the 미디어 tool (#1260): one run of visual-search-scenario.ts against a real daemon whose search
// sources are a local fake (packages/core/providers/test/fake-visual-search.ts) and headless Chromium. Skips (with a
// warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { startFakeVisualSearch } from "../../../packages/core/providers/test/fake-visual-search.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runVisualSearchScenario } from "./visual-search-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
const fake = startFakeVisualSearch();
afterAll(() => {
	fake.stop();
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutvisualsearch."));
		temps.push(tmp);
		// a real picture, so the fetch job's probe sees one and the page can draw the still
		const png = join(tmp, "still.png");
		const made = Bun.spawnSync([
			FFMPEG,
			"-v",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"color=c=0x3a6ea5:s=90x160",
			"-frames:v",
			"1",
			png,
		]);
		if (made.exitCode !== 0) throw new Error(`ffmpeg: ${made.stderr}`);
		fake.files = { ...fake.files, image: new Uint8Array(readFileSync(png)) };
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				FISHCUT_API_BASE_OPENVERSE_IMAGES: fake.base,
				FISHCUT_API_BASE_WIKIMEDIA_COMMONS: fake.base,
				FISHCUT_API_BASE_PEXELS: fake.base,
				FISHCUT_API_BASE_PIXABAY: fake.base,
				FISHCUT_API_BASE_NASA_IMAGES: fake.base,
				FISHCUT_API_BASE_COVERR: fake.base,
				PEXELS_API_KEY: "test-pexels-key",
				PIXABAY_API_KEY: "",
				COVERR_API_KEY: "test-coverr-key",
			},
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runVisualSearchScenario({ daemon, outDir });
			console.log(reportLines(r, outDir).join("\n"));
			return r;
		} finally {
			await daemon.stop();
		}
	})();
	return running;
}

async function expectSteps(...ids: string[]): Promise<void> {
	const r = await report();
	for (const id of ids) {
		const step = r.steps.find((s) => s.id === id);
		expect(step, `step ${id} is in the scenario`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

// covers(ui): visual-search
describe("사진과 영상 검색 in the 미디어 tool", () => {
	browserTest(
		"the kinds and the sources that hold them, a portrait-only and an any-shape search, licenses on the cards and the source's link",
		() => expectSteps("visual-search-panel"),
	);
	browserTest(
		"a result's + fetches it with its 출처 기록 and puts it at the playhead",
		() => expectSteps("visual-search-add"),
	);
	browserTest(
		"a video result has its length and moving preview; a CC BY-SA result says it needs a credit line and states its condition",
		() => expectSteps("visual-search-video-credit"),
	);
	browserTest(
		"a Coverr result carries the non-commercial mark on the card, on its + and in its license line, under Coverr's link",
		() => expectSteps("visual-search-coverr"),
	);
	browserTest(
		"a source without its key links the key page and opens the settings section with the key row",
		() => expectSteps("visual-search-key"),
	);
});
