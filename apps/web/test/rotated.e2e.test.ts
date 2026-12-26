// A phone clip with a display matrix on the screen (#947): imported at the shown size, drawn upright in the preview.
// Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { reportLines } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runRotatedScenario } from "./rotated-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

describe("a clip with a display matrix on the screen", () => {
	browserTest("is imported at its shown size and drawn upright", async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutrotated."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const report = await runRotatedScenario({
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
	});
});
