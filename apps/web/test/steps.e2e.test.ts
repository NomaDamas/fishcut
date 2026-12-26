// The 만들기 polish (#1000) in a real browser against a real daemon (fake speech providers, a fixture audio
// library): card sound, full script lines, catalog lists for the voice, stale narration, music fit, folded steps
// with the check at the foot, and the export band's copy. The scenario is steps-scenario.ts.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { reportLines } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { REPO_ROOT } from "./edit-helpers.ts";
import { runStepsScenario } from "./steps-scenario.ts";

setDefaultTimeout(600_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

// covers(ui): insert-audio, audio-fade, undo-redo, export-mp4, anchor-bind-moves
describe("만들기 steps polish (#1000)", () => {
	browserTest(
		"card sound, full lines, voice lists, stale narration, music fit, folded steps, export copy",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutsteps."));
			temps.push(tmp);
			const web = await buildWeb(join(tmp, "dist"));
			const library = join(tmp, "packages/core/library/audio");
			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_LIBRARY_AUDIO_DIR: library,
					// 기본 소리 is offered here and never fetched: any address outside this machine is refused
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_PROVIDER_MODULES: join(
						REPO_ROOT,
						"packages/core/providers/test/fake-speech.ts",
					),
				},
			});
			try {
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const report = await runStepsScenario({
					daemon,
					workDir: join(tmp, "work"),
					outDir,
					libraryAudioDir: library,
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
