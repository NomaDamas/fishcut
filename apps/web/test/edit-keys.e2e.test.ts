// The CapCut-style edit keys (#1720): one run of edit-keys-scenario.ts against a real daemon and headless Chromium,
// then one test per key group that passes only when the steps that drive it passed. Skips (with a warning) when
// Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runEditKeysScenario } from "./edit-keys-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcut-edit-keys."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runEditKeysScenario({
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

describe("모든 트랙 분할 and 자석 on the keyboard", () => {
	browserTest(
		"⇧⌘B cuts every unlocked segment under the playhead in one entry while ⌘B cuts the selected one",
		() => expectSteps("open-project", "split-all"),
	);

	browserTest(
		"P turns the main track's magnet off and on, one entry each, and does nothing while it is locked",
		() => expectSteps("open-project", "magnet-key"),
	);
});

describe("분할 모드 and 선택 모드", () => {
	browserTest(
		"B puts the timeline in 분할 모드 where a press cuts the clip at the pointer (no move, no trim) and A goes back to dragging",
		() => expectSteps("open-project", "split-mode"),
	);
});

describe("자동 스냅 on the keyboard", () => {
	browserTest(
		"with it on a drag lands on a neighbour's edge, after N it lands where the pointer put it, and N and the button turn it on and off",
		() => expectSteps("open-project", "snap-drag"),
	);

	browserTest(
		"a second trim of a clip's start, with the playhead left on that edge by the first, moves the edge instead of sticking back",
		() => expectSteps("open-project", "snap-trim-again"),
	);
});

describe("the edit keys leave a text field alone", () => {
	browserTest(
		"p, b, a, n and ⇧⌘B typed in a field change neither the document nor the toolbar",
		() => expectSteps("open-project", "keys-in-a-field"),
	);
});

describe("Space on a focused control (#1852)", () => {
	browserTest(
		"a button focused by the keyboard is pressed by Space and playback stays; after a mouse click Space plays and pauses; a clip focused by the keyboard still plays on Space",
		() => expectSteps("open-project", "space-on-buttons"),
	);
});

describe("F6 walks the editor's regions (#1739)", () => {
	browserTest(
		"F6 and Shift+F6 go round the toolbar, left panel, preview, inspector and timeline with a ring on each, skip folded panels, leave a text field, and a modal window keeps them",
		() => expectSteps("open-project", "region-keys"),
	);
});
