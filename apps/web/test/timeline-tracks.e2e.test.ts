// The CapCut식 timeline rows (#947 R7): heights by kind, the 낮게 / 기본 / 높게 setting (also by dragging a row's
// bottom edge) kept on this device, vertical scroll from the bottom, icon-first track heads and the names toggle
// that narrows the head column. The scenario is timeline-tracks-scenario.ts.
// Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runTimelineTracksScenario } from "./timeline-tracks-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let report: ScenarioReport | undefined;

async function run(): Promise<void> {
	if (report) return;
	const tmp = mkdtempSync(join(tmpdir(), "fishcuttltracks."));
	temps.push(tmp);
	const web = await buildWeb(join(tmp, "dist"));
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	try {
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		report = await runTimelineTracksScenario({
			daemon,
			workDir: join(tmp, "work"),
			outDir,
		});
		console.log(reportLines(report, outDir).join("\n"));
	} finally {
		await daemon.stop();
	}
}

function expectSteps(...ids: string[]): void {
	if (!report) throw new Error("the scenario did not run");
	for (const id of ids) {
		const step = report.steps.find((s) => s.id === id);
		expect(step, `step ${id}`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

// covers(ui): timeline-track-height
describe("track heights by kind and the 트랙 높이 setting", () => {
	browserTest(
		"main tall, audio medium, the rest thin; 낮게 / 기본 / 높게 (or a row-edge drag) scale them, scroll from the bottom, and stay over a reload",
		async () => {
			await run();
			expectSteps("track-heights", "track-height-setting", "track-row-drag");
		},
	);
});

// covers(ui): track-head-toggles
describe("icon-first track heads", () => {
	browserTest(
		"lock, hide and mute are one entry each; the ... menu works by keyboard; the names turn off, the head column narrows, and it stays so",
		async () => {
			await run();
			expectSteps("track-head-icons");
		},
	);
});
