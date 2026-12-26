// 전체 화면 미리보기 (#1639): one run of fullscreen-scenario.ts against a real daemon and headless Chromium, then one test per
// behaviour that passes only when the steps that drive it passed. Skips (with a warning) when Chromium is missing,
// unless FISHCUT_E2E_REQUIRE=1. The desktop window is checked by hand (apps/web/README.md, "전체 화면 미리보기").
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
import { runFullscreenScenario } from "./fullscreen-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutfs."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runFullscreenScenario({
				daemon,
				workDir: join(tmp, "work"),
				outDir,
			});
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

describe("the preview on the whole screen", () => {
	browserTest(
		"the playbar's button puts the preview area on the screen: the same canvas fits at its ratio with black around it, the pointer surface is gone and a control bar shows",
		() => expectSteps("setup", "button-enters"),
	);

	browserTest(
		"the picture stays where it fitted 1.6 s after going in, its lit pixels fill the screen's height, and it follows the screen when that changes size",
		() => expectSteps("settled-fit"),
	);

	browserTest(
		"Space plays in it and playback, the canvas and the sound run on across going out by the button and in by Shift+Ctrl+F",
		() => expectSteps("playback-continues"),
	);

	browserTest(
		"the controls and the pointer hide after the idle time and return on a pointer move or a key; a pointer on the bar keeps them",
		() => expectSteps("controls-hide-and-show"),
	);

	browserTest(
		"the time bar seeks by a click and by a frame per arrow key, and the page's Space and arrows work with the clip selected",
		() => expectSteps("time-bar-and-keys"),
	);

	browserTest(
		"the edit keys wait: the document does not change from any of them",
		() => expectSteps("edit-keys-wait"),
	);

	browserTest(
		"Esc leaves it without clearing the selection, Shift+Cmd+F and Shift+Ctrl+F go in and out, Ctrl+Cmd+F does not",
		() => expectSteps("esc-and-keys-exit"),
	);

	browserTest(
		"a 16:9 picture fits full width with black bars above and below",
		() => expectSteps("landscape-fit"),
	);
	browserTest(
		"mobile workspace playback keys and exit work if native fullscreen refuses the canvas",
		() => expectSteps("mobile-workspace-viewport"),
	);
});
