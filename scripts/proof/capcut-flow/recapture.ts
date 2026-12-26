// Recaptures every Fishcut capture of the flow comparison (AC-14) from the current checkout, so the review sees one
// build: the final goal HEAD.
//   bun scripts/proof/capcut-flow/recapture.ts --steps <steps.json> --out <folder>
//       [--verdicts <verdicts.json>] [--media <folder>] [--video <file>] [--audio <file>] [--stages import,cut]
//       [--timeout 90]
//
// It reads the observation list and the verdict file beside it (only the step ids, stages and fishcut_ref names;
// recapture-plan.ts), starts the desktop window from this checkout on a temp data folder with the same isolated web
// build and provenance as fishcut-window.ts (never ~/.fishcut), and drives it through Playwright's Electron
// support (input goes to the page by CDP; the window shows inactive and never takes the person's focus). Each stage
// flow (recapture-flows.ts) starts a new blank video, brings in the research samples (--media, default `media/` beside
// the list: its largest video file and largest sound file) and takes `<out>/<fishcut_ref>` plus `.build.json` at each
// step. A flow that throws fails at its next step and the run goes on with the next flow (a stage can have several). The last lines name every
// step not driven with the reason (steps whose verdict is still open are listed apart as in progress) and the summary.
// Exit 0 when every step with a ref was driven, 1 otherwise, 2 on a usage error. Run it under the heavy lock
// (`scripts/proof/lib/with-heavy-lock.sh`): it starts Electron.
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { _electron, type FileChooser } from "playwright";
import { REPO_ROOT } from "../e2e/tools.ts";
import {
	captureEvidenced,
	prepareWindowRuntime,
	stopWindowRuntime,
	waitForMainWindow,
} from "./fishcut-window.ts";
import { FLOWS } from "./recapture-flows.ts";
import {
	loadPlan,
	pickMedia,
	Recorder,
	reportLines,
} from "./recapture-plan.ts";
import { parseStages, STAGES } from "./verdicts.ts";

async function main(): Promise<number> {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			steps: { type: "string" },
			out: { type: "string" },
			verdicts: { type: "string" },
			media: { type: "string" },
			video: { type: "string" },
			audio: { type: "string" },
			stages: { type: "string" },
			timeout: { type: "string" },
		},
	});
	if (!values.steps || !values.out) {
		console.error(
			"usage: recapture.ts --steps <steps.json> --out <folder> [--verdicts <verdicts.json>] [--media <folder>] [--video <file>] [--audio <file>] [--stages import,cut] [--timeout 90]",
		);
		return 2;
	}
	const stepsPath = resolve(values.steps);
	const out = resolve(values.out);
	const stages = parseStages(values.stages);
	const unknown = stages.filter(
		(s) => !(STAGES as readonly string[]).includes(s),
	);
	if (unknown.length) {
		console.error(`unknown stage(s): ${unknown.join(", ")}`);
		return 2;
	}
	const plan = loadPlan(
		stepsPath,
		values.verdicts ? resolve(values.verdicts) : undefined,
	).filter((p) => stages.length === 0 || stages.includes(p.stage));
	const picked = pickMedia(
		resolve(values.media ?? join(dirname(stepsPath), "media")),
	);
	const media = {
		video: values.video ? resolve(values.video) : picked.video,
		audio: values.audio ? resolve(values.audio) : picked.audio,
	};
	const flows = FLOWS.filter(
		(f) => stages.length === 0 || stages.includes(f.stage),
	);
	const recorder = new Recorder(plan, out, flows);
	mkdirSync(out, { recursive: true });

	const runtime = prepareWindowRuntime();
	const app = await _electron.launch({
		executablePath: runtime.electronPath,
		args: [
			`--user-data-dir=${join(runtime.temp, "electron")}`,
			join(REPO_ROOT, "apps/desktop/main.cjs"),
		],
		cwd: REPO_ROOT,
		env: runtime.childEnv as Record<string, string>,
		timeout: Number(values.timeout ?? 90) * 1000,
	});
	try {
		// never take keyboard focus from the person using this Mac: windows show inactive
		await app.evaluate(({ app: electronApp }) => {
			electronApp.on(
				"browser-window-created",
				(_e: unknown, w: { show(): void; showInactive(): void }) => {
					w.show = () => w.showInactive();
				},
			);
		});
		const page = await app.firstWindow({
			timeout: Number(values.timeout ?? 90) * 1000,
		});
		const choosers: FileChooser[] = [];
		page.on("filechooser", (fc) => choosers.push(fc));
		await page.waitForLoadState("domcontentloaded");
		const pid = app.process().pid;
		if (pid === undefined) throw new Error("Electron has no pid");
		await waitForMainWindow(pid, Number(values.timeout ?? 90) * 1000);
		console.log(
			JSON.stringify({
				build: runtime.webSha,
				out,
				video: media.video,
				audio: media.audio,
			}),
		);
		for (const flow of flows) {
			const shot = async (step: string) => {
				const t = recorder.target(step);
				if ("skip" in t) {
					console.log(`skip ${step}: ${t.skip}`);
					return;
				}
				mkdirSync(dirname(t.path), { recursive: true });
				await captureEvidenced(runtime, pid, t.path);
				recorder.captured(step, t.path);
				console.log(`shot ${step}: ${t.path}`);
			};
			try {
				await flow.run({ page, shot, media, choosers });
			} catch (error) {
				const reason =
					(error instanceof Error ? error.message : String(error)).split(
						"\n",
					)[0] ?? "";
				const at = recorder.failFlow(flow.name, reason);
				console.log(`flow ${flow.name} failed at ${at ?? "?"}: ${reason}`);
			}
		}
	} finally {
		await app.close().catch(() => {});
		await stopWindowRuntime(runtime);
	}
	const outcomes = recorder.outcomes();
	for (const line of reportLines(outcomes)) console.log(line);
	return outcomes.some(
		(o) => o.outcome.kind === "failed" || o.outcome.kind === "no recipe",
	)
		? 1
		: 0;
}

if (import.meta.main) process.exit(await main());
