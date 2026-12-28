// Cut suggestions on the screen (#672; UI side of AC-5): one run of cuts-scenario.ts against a real daemon (fake
// transcription provider) and headless Chromium, then one test per feature that passes only when the steps that
// drive it passed. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runCutsScenario } from "./cuts-scenario.ts";
import { REPO_ROOT } from "./edit-helpers.ts";

setDefaultTimeout(300_000);

const FAKE = join(REPO_ROOT, "packages/core/providers/test/fake-transcribe.ts");
const w = (text: string, from: number, to: number) => ({
	text,
	start_us: Math.round(from * 1e6),
	end_us: Math.round(to * 1e6),
});
/** The same words as apps/cli/test/cuts.e2e.test.ts: lead silence, 음, a sentence twice, a repeat that differs in a number, a tail. */
const WORDS = [
	w("안녕하세요.", 1.6, 2.4),
	w("음", 2.5, 2.8),
	w("오늘은", 2.9, 3.4),
	w("날씨가", 3.4, 3.9),
	w("좋네요.", 3.9, 4.5),
	w("오늘은", 5.5, 6.0),
	w("날씨가", 6.0, 6.5),
	w("좋네요.", 6.5, 7.1),
	w("3개를", 7.6, 8.0),
	w("만들었어요.", 8.0, 8.4),
	w("4개를", 8.9, 9.3),
	w("만들었어요.", 9.3, 9.7),
];

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutcuts."));
		temps.push(tmp);
		const words = join(tmp, "words.json");
		writeFileSync(words, JSON.stringify(WORDS));
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_PROVIDER_MODULES: FAKE,
				FISHCUT_FAKE_TRANSCRIPT: words,
			},
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runCutsScenario({ daemon, outDir });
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

// covers(ui): cuts-suggest
describe("cut suggestions on the screen", () => {
	browserTest(
		"제안 찾기 lists silence, a 음, a retake and a repeat that is only shown, and changes nothing",
		() => expectSteps("setup", "cuts-suggest"),
	);
});

// covers(ui): cuts-apply
describe("applying picked cut suggestions on the screen", () => {
	browserTest(
		"the ticked ones are cut as one history entry, the gaps close, and one undo brings the hash back",
		() => expectSteps("cuts-apply"),
	);
});
