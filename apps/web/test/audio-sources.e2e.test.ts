// The 받는 곳 list and the 무료 소리 settings section (#1224): one run of audio-sources-scenario.ts against a real daemon
// and headless Chromium. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runAudioSourcesScenario } from "./audio-sources-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutaudiosources."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		// an empty library folder: no index, so the library list is empty (a public checkout)
		const emptyLibrary = join(tmp, "library-audio");
		mkdirSync(emptyLibrary);
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_LIBRARY_AUDIO_DIR: emptyLibrary,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				FREESOUND_API_KEY: "",
			},
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runAudioSourcesScenario({ daemon, outDir });
			console.log(reportLines(r, outDir).join("\n"));
			return r;
		} finally {
			await daemon.stop();
		}
	})();
	return running;
}

async function expectSteps(...ids: string[]): Promise<void> {
	const r = await report();
	for (const id of ids) {
		const step = r.steps.find((s) => s.id === id);
		expect(step, `step ${id} is in the scenario`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

describe("the 받는 곳 list of the sound panel", () => {
	browserTest(
		"the empty library list and the 받는 곳 tab show each manual source with its link and one-line condition",
		() => expectSteps("audio-sources-panel"),
	);
});

describe("the 무료 소리 section of the settings", () => {
	browserTest(
		"manual and search sources are listed, each key signup page is linked, and a needed key has the existing key row",
		() => expectSteps("sound-sources-settings"),
	);
});
