// Web editor shell through the H2 harness: a real daemon serving the built app, real headless Chromium.
// Skips (with a warning) when Chromium is not installed, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { reportLines } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runEditorScenario } from "./editor-scenario.ts";

setDefaultTimeout(120_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

// covers(ui): preview-playback, preview-seek
describe("web editor shell", () => {
	browserTest(
		"opens a project, plays and seeks the preview through the compositor",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutweb."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: web },
			});
			try {
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const report = await runEditorScenario({
					daemon,
					workDir: join(tmp, "work"),
					outDir,
				});
				const lines = reportLines(report, outDir);
				console.log(lines.join("\n"));
				expect(report.status, lines.at(-1)).toBe("pass");
			} finally {
				await daemon.stop();
			}
		},
	);
});
