// AC-7 run: one letterbox + dev-demo short from nothing to an exported mp4 with only the screen
// (apps/web/test/short-scenario.ts), against a daemon serving a fresh web build. Real speech by default
// (the default models: Supertonic 3 M1 for Korean, #866, and whisper); --tts fake loads the test providers.
//   bun scripts/proof/e2e/ui-short.ts [--tts real|fake] [--work <folder>] [--out <screenshots folder>]
//                                       [--mp4 <copy of the exported file>]
// Prints one PASS/FAIL line per step, then a summary line; exit 0 when every step passed.
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildWeb } from "../../../apps/web/build.ts";
import { REPO_ROOT } from "../../../apps/web/test/edit-helpers.ts";
import { runShortScenario } from "../../../apps/web/test/short-scenario.ts";
import { startDaemon } from "./daemon.ts";
import { reportLines } from "./scenario.ts";

const { values } = parseArgs({
	args: Bun.argv.slice(2),
	options: {
		tts: { type: "string", default: "real" },
		work: { type: "string" },
		out: { type: "string" },
		mp4: { type: "string" },
	},
});
const tts = values.tts === "fake" ? "fake" : "real";
const work =
	values.work ??
	process.env.FISHCUT_PROOF_WORK ??
	mkdtempSync(join(tmpdir(), "ui-short."));
mkdirSync(work, { recursive: true });
const outDir = values.out ?? join(work, "out");
const web = await buildWeb(join(work, "dist"));
const daemon = await startDaemon({
	attach: false,
	env: {
		FISHCUT_WEB_DIR: web,
		...(tts === "fake"
			? {
					FISHCUT_PROVIDER_MODULES: join(
						REPO_ROOT,
						"packages/core/providers/test/fake-speech.ts",
					),
				}
			: {}),
	},
});
try {
	const started = Date.now();
	const { report, mp4 } = await runShortScenario({
		daemon,
		workDir: join(work, "work"),
		outDir,
		tts,
		narrationMs: tts === "real" ? 900_000 : 120_000,
		...(values.mp4 ? { copyMp4To: values.mp4 } : {}),
	});
	const lines = reportLines(report, outDir);
	for (const l of lines.slice(0, -1)) console.log(l);
	const s = Math.round((Date.now() - started) / 1000);
	console.log(
		report.status === "pass"
			? `UI only (${tts} speech): ${report.steps.length} steps from a new letterbox project to ${mp4} in ${s}s; screenshots ${outDir}`
			: lines.at(-1),
	);
	process.exitCode = report.status === "pass" ? 0 : 1;
} finally {
	await daemon.stop();
}
