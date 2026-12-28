// AC-7 automated part: a letterbox + dev-demo short from nothing to an exported mp4 with only the screen, against
// a real daemon (fake speech providers) and headless Chromium (short-scenario.ts). The recorded run with real
// TTS is scripts/proof/e2e/ui-short.ts (Proof AC-7).
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { reportLines } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { REPO_ROOT } from "./edit-helpers.ts";
import { runShortScenario } from "./short-scenario.ts";

setDefaultTimeout(600_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

// covers(ui): text-add, subtitle-add, text-style-preset, insert-image, insert-audio, preview-playback, export-mp4
describe("a short with only the screen (AC-7)", () => {
	browserTest(
		"new project from the letterbox frame -> script -> title -> screens -> narration -> subtitles -> music -> check -> play -> export",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutshort."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROVIDER_MODULES: join(
						REPO_ROOT,
						"packages/core/providers/test/fake-speech.ts",
					),
				},
			});
			try {
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const { report } = await runShortScenario({
					daemon,
					workDir: join(tmp, "work"),
					outDir,
					tts: "fake",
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
