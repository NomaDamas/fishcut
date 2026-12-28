// Project bundles (#673) on the screen (UI side of AC-5): one run of project-scenario.ts against two real daemons
// (separate data and projects folders) and headless Chromium, then one test that passes only when the steps that drive
// it passed. The screen imports a bundle; it has no export and no language version (#2166). Skips (with a warning) when Chromium is
// missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runProjectScenario } from "./project-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = realpathSync(mkdtempSync(join(tmpdir(), "fishcutproject.")));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const noLibrary = join(tmp, "no-library/audio");
		mkdirSync(noLibrary, { recursive: true });
		const env = (name: string) => ({
			FISHCUT_WEB_DIR: web,
			FISHCUT_PROJECTS_DIR: join(tmp, name, "projects"),
			FISHCUT_LIBRARY_AUDIO_DIR: noLibrary,
		});
		const a = await startDaemon({ attach: false, env: env("a") });
		const b = await startDaemon({ attach: false, env: env("b") });
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runProjectScenario({
				a,
				b,
				projects: join(tmp, "a", "projects"),
				outDir,
				slowClipMs: 3000,
			});
			console.log(reportLines(r, outDir).join("\n"));
			return r;
		} finally {
			await Promise.all([a.stop(), b.stop()]);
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

// covers(ui): project-bundle
describe("project bundles on the screen", () => {
	browserTest(
		"another data folder's start screen opens a bundle with the same document hash, listing missing files by sha256 first",
		() =>
			expectSteps(
				"setup",
				"bundle-export",
				"second-project",
				"bundle-left-out",
				"bundle-import",
				"bundle-import-missing",
			),
	);
});
