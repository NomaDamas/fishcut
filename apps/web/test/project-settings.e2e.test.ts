// Project details and the project settings window through the screen (#1141): the home's new-video tile, the
// details with nothing picked, the ratio list, one history entry for name + ratio + frame rate, the CLI's
// canvas.set on the screen, and a frame project's fixed size. Skips (with a warning) when Chromium is missing,
// unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { reportLines } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runProjectSettingsScenario } from "./project-settings-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

// covers(ui): project-settings
describe("project settings on the screen", () => {
	browserTest(
		"details with nothing picked; the window saves name, ratio and frame rate as one entry; a frame project keeps its size",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutprojset."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: web },
			});
			try {
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const report = await runProjectSettingsScenario({
					daemon,
					outDir,
					legacyDir: join(tmp, "legacy-rate"),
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
