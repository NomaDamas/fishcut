// The list-card frame through the screen (UI side of the frame-list-card feature, #998): open, play and export a
// list-card project. The start screen does not offer composition frames yet; the first step records what it lists.
// Skips (with a warning) when Chromium or Electron is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { reportLines } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runListCardScenario } from "./listcard-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

// covers(ui): frame-list-card
describe("list-card project on the screen", () => {
	browserTest(
		"a list-card project opens, plays in the preview and exports",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutlistcard."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: { FISHCUT_WEB_DIR: web },
			});
			try {
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const report = await runListCardScenario({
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
