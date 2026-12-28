// A trim with a finger and with a mouse on a main track whose next clip is bound to words (#1814), through the screen.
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
import { runTouchTrimScenario } from "./touch-trim-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let report: ScenarioReport | undefined;
let lines: string[] = [];

async function run(): Promise<void> {
	if (report) return;
	const tmp = mkdtempSync(join(tmpdir(), "fishcuttouchtrim."));
	temps.push(tmp);
	const web = await buildWeb(join(tmp, "dist"));
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	try {
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		report = await runTouchTrimScenario({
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

// covers(ui): segment-trim
describe("a trim with a finger and a mouse", () => {
	browserTest(
		"a finger on the edge of a clip that is not selected only selects it, then trims; the same on a phone",
		async () => {
			await run();
			expectSteps(
				"setup",
				"touch-edge-selects-first",
				"touch-edge-selects-first-on-a-phone",
			);
		},
	);
	browserTest(
		"a mouse drag that leaves a gap before a clip bound to words is taken and the band says so; 오른쪽 지우기 leaves the gap",
		async () => {
			await run();
			expectSteps(
				"mouse-trim-before-bound-warns",
				"delete-right-leaves-the-gap",
			);
		},
	);
});
