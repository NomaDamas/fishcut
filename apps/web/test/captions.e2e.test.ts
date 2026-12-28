// The CapCut식 글자 and 자막 stage on the screen (#1143; UI side of AC-5): one run of captions-scenario.ts against a
// real daemon (fake transcription provider) and headless Chromium, then one test per feature that passes only when
// the steps that drive it passed. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runCaptionsScenario } from "./captions-scenario.ts";
import { REPO_ROOT } from "./edit-helpers.ts";

setDefaultTimeout(300_000);

const FAKE = join(REPO_ROOT, "packages/core/providers/test/fake-transcribe.ts");
const w = (text: string, from: number, to: number) => ({
	text,
	start_us: Math.round(from * 1e6),
	end_us: Math.round(to * 1e6),
});
const WORDS = [
	w("안녕하세요.", 1.6, 2.4),
	w("오늘은", 2.9, 3.4),
	w("자막을", 3.4, 3.9),
	w("만듭니다.", 3.9, 4.5),
];

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutcaptions."));
		temps.push(tmp);
		const words = join(tmp, "words.json");
		writeFileSync(words, JSON.stringify(WORDS));
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_PROVIDER_MODULES: `${FAKE}:${join(REPO_ROOT, "packages/core/providers/test/fake-translate.ts")}`,
				FISHCUT_FAKE_TRANSCRIPT: words,
			},
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runCaptionsScenario({ daemon, outDir });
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

// covers(ui): text-track
describe("the 글자 menu and the 글자 track", () => {
	browserTest(
		"the 기본 글자 card dropped on the timeline or clicked puts a text on the 글자 track (no sound button)",
		() => expectSteps("setup", "text-track"),
	);
});

// covers(ui): text-live-typing
describe("typing shows at once", () => {
	browserTest(
		"the timeline shows the words while they are typed; leaving the box keeps them as one entry",
		() => expectSteps("text-live-typing"),
	);
});

// covers(ui): text-style-fields
describe("text fields", () => {
	browserTest(
		"font size, B I U, case, colour picker, spacing and alignment are one entry each",
		() => expectSteps("text-style-fields"),
	);
});

// covers(ui): text-look-preset
describe("the 글자 서식 프리셋 grid", () => {
	browserTest(
		"a cell changes the look only and is outlined; 없음 clears the look",
		() => expectSteps("text-look-preset"),
	);
});

// covers(ui): transform-align
describe("변형 and 혼합", () => {
	browserTest(
		"position in canvas pixels with Y upward, 왼쪽 맞춤 to the canvas edge, opacity under 혼합",
		() => expectSteps("transform-align"),
	);
});

// covers(ui): trim-follow
describe("trimming shows the edge", () => {
	browserTest(
		"while an end is dragged the playhead follows it and a guide line shows",
		() => expectSteps("trim-follow"),
	);
});

// covers(ui): auto-captions
describe("자동 자막", () => {
	browserTest(
		"만들기 with the fake model puts the heard words on a 자막 track as one entry",
		() => expectSteps("auto-captions"),
	);
});

// covers(ui): subtitle-file
describe("자막 파일", () => {
	browserTest(
		"an .srt file's cues become subtitle segments, replacing the current ones, as one entry",
		() => expectSteps("subtitle-file"),
	);
});

// covers(ui): bilingual-subtitles
describe("이중 언어 자막", () => {
	browserTest(
		"bilingual generation sends the selected source language to translation",
		() => expectSteps("bilingual-source-language"),
	);
});
