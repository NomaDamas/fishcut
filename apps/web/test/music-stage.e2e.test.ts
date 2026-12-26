// The music stage made CapCut식 (#1144), the screen side: one run of music-stage-scenario.ts against a real daemon
// (pointed at a fixture library) and headless Chromium, then one test per feature that passes only when its steps
// passed. The command side is music-stage.test.ts and apps/server/test/library-models.test.ts. Skips (with a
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
import {
	fixtureLibrary,
	runMusicStageScenario,
} from "./music-stage-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let report: ScenarioReport | undefined;

async function run(): Promise<void> {
	if (report) return;
	const tmp = mkdtempSync(join(tmpdir(), "fishcutmusic."));
	temps.push(tmp);
	const web = await buildWeb(join(tmp, "dist"));
	const library = join(tmp, "library/audio");
	fixtureLibrary(library);
	// its own daemon (never the Proof runner's): the library folder is part of this test
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web, FISHCUT_LIBRARY_AUDIO_DIR: library },
	});
	try {
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		report = await runMusicStageScenario({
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

// covers(ui): audio-library
describe("the 오디오 tool's library lists", () => {
	browserTest(
		"음악, 효과음 and 즐겨찾기 from the shared library: search, star, + at the playhead as one entry, + off without the file",
		() => expectSteps("audio-library"),
	);
});

// covers(ui): audio-volume-db
describe("volume in dB", () => {
	browserTest(
		"the inspector's volume reads and takes dB with a mark at 0 dB; the volume line on the selected clip drags it",
		() => expectSteps("audio-volume-db"),
	);
});

// covers(ui): audio-fade-handles
describe("fades", () => {
	browserTest(
		"fade sliders and fields, the fade shape over the clip's name, the fade handles at the top dragged as one entry",
		() => expectSteps("audio-fade-handles", "audio-fade-hit-target"),
	);
});
