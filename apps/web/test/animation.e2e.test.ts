// 조각 애니메이션 (CapCut식, #1167), the screen side: one run of animation-scenario.ts against a real daemon and
// headless Chromium, then one test per feature that passes only when its steps passed. The command side is
// animation.test.ts. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runAnimationScenario } from "./animation-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let report: ScenarioReport | undefined;

async function run(): Promise<void> {
	if (report) return;
	const tmp = mkdtempSync(join(tmpdir(), "fishcutanim."));
	temps.push(tmp);
	const web = await buildWeb(join(tmp, "dist"));
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	try {
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		report = await runAnimationScenario({
			daemon,
			workDir: join(tmp, "work"),
			outDir,
		});
		console.log(reportLines(report, outDir).join("\n"));
	} finally {
		await daemon.stop();
	}
}

async function expectSteps(...ids: string[]): Promise<void> {
	await run();
	if (!report) throw new Error("the scenario did not run");
	for (const id of ["setup", ...ids]) {
		const step = report.steps.find((s) => s.id === id);
		expect(step, `step ${id}`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

// covers(ui): segment-animation-presets
describe("the 애니메이션 tab", () => {
	browserTest(
		"인/아웃/조합 sub-tabs and a preset grid; a click applies at once (one entry) on a clip and a text; 없음 takes it off",
		() => expectSteps("animation-presets"),
	);
});

// covers(ui): segment-animation-length
describe("an animation's 길이", () => {
	browserTest(
		"a slider drag is one entry; a typed length is one entry, clamped to the segment",
		() => expectSteps("animation-length"),
	);
});

// covers(ui): segment-animation-combo
describe("조합 and the preview", () => {
	browserTest(
		"a combo replaces in and out and the other way round; the preview draws the animation and follows undo and redo",
		() => expectSteps("animation-combo"),
	);
});
