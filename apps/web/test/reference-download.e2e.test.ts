// Reference download on the screen (#904, glossary 내려받기; UI side of AC-5): one run of
// reference-download-scenario.ts against a real daemon (fake download provider) and headless Chromium, then one test per
// feature group that passes only when the steps that drive it passed. Skips (with a warning) when Chromium is
// missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeReferenceFixture } from "../../../packages/core/providers/test/reference-fixture.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { REPO_ROOT } from "./edit-helpers.ts";
import { runReferenceDownloadScenario } from "./reference-download-scenario.ts";

setDefaultTimeout(300_000);

const FAKE = join(REPO_ROOT, "packages/core/providers/test/fake-download.ts");

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutdownload."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const remote = join(tmp, "remote.webm");
		await makeReferenceFixture(remote);
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_PROVIDER_MODULES: FAKE,
				FISHCUT_FAKE_DOWNLOAD_FILE: remote,
			},
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runReferenceDownloadScenario({ daemon, outDir });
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

// covers(ui): reference-download
describe("downloading a reference on the screen", () => {
	browserTest(
		"a pasted link becomes a reference with its source facts shown under the player, one system entry, under the rights notice; a refused link shows the error; 멈추기 stops a running download",
		() =>
			expectSteps(
				"setup",
				"reference-download",
				"reference-download-failed",
				"reference-download-cancel",
			),
	);
});
