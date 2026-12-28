// The main track and overlay tracks through the screen (#1094 R4): the stand-in row, the magnet button, the strip
// that makes a new overlay track. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runMainTrackScenario } from "./main-track-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let report: ScenarioReport | undefined;
let lines: string[] = [];

async function run(): Promise<void> {
	if (report) return;
	const tmp = mkdtempSync(join(tmpdir(), "fishcutmaintrack."));
	temps.push(tmp);
	const web = await buildWeb(join(tmp, "dist"));
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	try {
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		report = await runMainTrackScenario({
			daemon,
			workDir: join(tmp, "work"),
			outDir,
		});
		lines = reportLines(report, outDir);
		console.log(lines.join("\n"));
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

// covers(ui): main-track-magnet
describe("the main track: stand-in row and magnet", () => {
	browserTest(
		"an empty project shows the main track row; the magnet closes gaps, off leaves them, on closes them again",
		async () => {
			await run();
			expectSteps("main-stand-in", "main-magnet");
		},
	);
});

// covers(ui): overlay-track-auto
describe("overlay tracks made and removed by placement", () => {
	browserTest(
		"a card or a segment on the strip makes a new overlay track; an emptied overlay track goes away; labels stay put",
		async () => {
			await run();
			expectSteps("overlay-strip", "overlay-drag");
		},
	);
});
