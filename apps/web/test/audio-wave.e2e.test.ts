// The audio waveform size and a video's own sound (#1177), the screen side: one run of audio-wave-scenario.ts against
// a real daemon and headless Chromium, then one test per feature that passes only when its steps passed. The command
// side is audio-wave.test.ts. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runAudioWaveScenario } from "./audio-wave-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let report: ScenarioReport | undefined;

async function run(): Promise<void> {
	if (report) return;
	const tmp = mkdtempSync(join(tmpdir(), "fishcutwave."));
	temps.push(tmp);
	const web = await buildWeb(join(tmp, "dist"));
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	try {
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		report = await runAudioWaveScenario({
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

// covers(ui): video-sound-band
describe("video-sound-band", () => {
	browserTest(
		"a video with sound shows its waveform in a band under its frame previews, lower after -12 dB",
		() => expectSteps("video-sound-band"),
	);
});

// covers(ui): clip-volume-line
describe("clip-volume-line", () => {
	browserTest(
		"the volume line on a video shows its dB while held and is one entry; its fade handle too",
		() => expectSteps("video-sound-band", "clip-volume-line"),
	);
});

// covers(ui): audio-wave-size
describe("audio-wave-size", () => {
	browserTest(
		"오디오 파형 크기 30/60/100% from the main track's ... menu: the video's band grows, at 100% only its waveform; no entry",
		() => expectSteps("audio-wave-size"),
	);
});
