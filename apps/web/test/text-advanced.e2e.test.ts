// The 글자 tool's advanced features on the screen (#1162; UI side of AC-5): one run of text-advanced-scenario.ts
// against a real daemon (no translation provider) and headless Chromium, then one test per feature that passes only
// when the steps that drive it passed. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runTextAdvancedScenario } from "./text-advanced-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcuttextadv."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runTextAdvancedScenario({ daemon, outDir });
			console.log(reportLines(r, outDir).join("\n"));
			return r;
		} finally {
			await daemon.stop();
		}
	})();
	return running;
}

/** Passes when every named step passed (and the steps before them, which set them up). */
async function expectSteps(...ids: string[]): Promise<void> {
	const r = await report();
	for (const id of ids) {
		const step = r.steps.find((s) => s.id === id);
		expect(step, `step ${id} is in the scenario`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

// covers(ui): text-alignment
describe("글자 정렬", () => {
	browserTest(
		"정렬 is six buttons; 오른쪽, 위, 아래, 세로 가운데 and 가운데 are one entry each",
		() => expectSteps("setup", "text-alignment"),
	);
});

// covers(ui): text-effects
describe("상자, 그림자, 글자 발광 and the 글자 효과 cards", () => {
	browserTest(
		"each effect turns on and off as one entry; a card previews without an edit and its + adds a new text at the playhead",
		() => expectSteps("text-effects"),
	);
});

// covers(ui): repeated-watermark
describe("반복 배치", () => {
	browserTest(
		"반복 배치 turns a text into a staggered grid as one entry and the gap changes as another",
		() => expectSteps("setup", "text-watermark"),
	);
});

// covers(ui): online-font
describe("온라인 글꼴", () => {
	browserTest(
		"the font list groups 눈누 and Google Fonts after the library; a pick names the font at its served weight in one entry and shows its link and condition",
		() => expectSteps("online-font"),
	);
});

// covers(ui): shape-add, shape-watermark
describe("도형 and its 워터마크", () => {
	browserTest(
		"the 도형 tool puts a 사각형 on the 도형 track; its inspector adds a 글자 and an 이미지 워터마크; Delete takes all three",
		() => expectSteps("shape-watermark"),
	);
});

// covers(ui): my-presets
describe("내 프리셋", () => {
	browserTest(
		"내 프리셋으로 저장 keeps the look at one click; its card previews, + adds a text with the look; × removes it",
		() => expectSteps("my-presets"),
	);
});

// covers(ui): text-combos
describe("글자 조합", () => {
	browserTest(
		"a card previews; + puts the combo's texts at the playhead as one entry; the 글자 조합 sub-tab edits each 단락",
		() => expectSteps("text-combos"),
	);
});

// covers(ui): bilingual-subtitles
describe("이중 언어 자막", () => {
	browserTest(
		"a language list with 없음 first; 영어 with no model says so and shows the agent's CLI lines; the agent's translation shows as 자막 en",
		() => expectSteps("bilingual-subtitles"),
	);
});
