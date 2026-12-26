// The media bin through the screen (#1094 R5): import into the bin, + and drag onto the timeline, the 오디오 tool
// tab (#1146), delete. Skips (with a
// warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runMediaBinScenario } from "./media-bin-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let report: ScenarioReport | undefined;
let lines: string[] = [];

async function run(): Promise<void> {
	if (report) return;
	const tmp = mkdtempSync(join(tmpdir(), "fishcutmediabin."));
	temps.push(tmp);
	const web = await buildWeb(join(tmp, "dist"));
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	try {
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		report = await runMediaBinScenario({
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

// covers(ui): media-bin-add
describe("the media bin: import, then put on the timeline", () => {
	browserTest(
		"files import into the bin only; + and a drag put a card on the timeline, several cards in the order picked",
		async () => {
			await run();
			expectSteps(
				"bin-import",
				"bin-add-button",
				"bin-multi-insert",
				"bin-drag",
				"audio-tab",
				"bin-import-menu",
				"bin-keyboard",
			);
		},
	);
});

// covers(ui): media-bin-delete
describe("the media bin: delete", () => {
	browserTest(
		"an asset in use cannot be deleted; an unused one goes in one entry and undo brings it back",
		async () => {
			await run();
			expectSteps("bin-delete", "bin-nested-uses");
		},
	);
});
