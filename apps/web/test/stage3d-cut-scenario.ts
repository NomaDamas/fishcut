// The 3D cut fields of the inspector (#837) on a real daemon (with the fake 3D stage provider) and a real headless
// Chromium. A blank project gets one kit cut rendered by `visual3d.render` (through the daemon, the way an agent starts
// it); then the person's steps are on the screen:
//   stage3d-cut-fields: picking the 3D cut segment shows its kit modules (배경 세트, 카메라, 모션, 재질, 소품) from the
//     kit's module data, named in the screen's language, and the chosen camera's values
//   stage3d-cut-edit: changing the camera is one history entry by the person and starts no job: the segment keeps
//     its clip and the page says 다시 만들기 is needed; changing the camera's radius is one more entry
//   stage3d-cut-remake: 다시 만들기 starts one visual3d.regenerate_cut; the segment gets a new clip made from the
//     orbit camera with that radius, and the choices stay on the segment
// Judgements read the daemon's document, history and job list. stage3d-cut.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	type Snapshot,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface Stage3dCutScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

const STAGE3D = {
	w: 64,
	h: 96,
	fps: 30,
	cuts: [
		{
			id: "c1",
			frames: 30,
			prop: "mug",
			motion: "present",
			stage: "void",
			seed: 0,
		},
	],
};

interface Job {
	id: string;
	type: string;
	status: string;
	error: string | null;
}

const segments = (doc: VideoDocument): Segment[] =>
	doc.tracks.flatMap((t) => t.segments);

export async function runStage3dCutScenario(
	o: Stage3dCutScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	let dir = "";
	let segId = "";
	let firstClip = "";
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	const jobs = async () =>
		(
			(await o.daemon.json(`/api/projects/${encodeURIComponent(id)}/jobs`)) as {
				jobs: Job[];
			}
		).jobs;
	const segOf = (s: Snapshot) => segments(s.doc).find((x) => x.id === segId);
	const assetOf = (s: Snapshot) =>
		s.doc.assets.find((a) => a.id === segOf(s)?.asset_id);

	return runScenario({
		name: "stage3d-cut",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					({ id, path: dir } = await createProject(ctx, ""));
					const { page } = ctx;
					writeFileSync(join(dir, "stage3d.json"), JSON.stringify(STAGE3D));
					const started = (await o.daemon.json(
						`/api/projects/${encodeURIComponent(id)}/jobs`,
						{
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({
								type: "visual3d.render",
								params: { cuts: "stage3d.json", model: "fake-stage3d-model" },
							}),
						},
					)) as { job: Job };
					await until(
						async () =>
							(await jobs()).find(
								(j) => j.id === started.job.id && j.status === "done",
							),
						"the 3D render to finish",
						30_000,
					);
					const s = await wait(
						(x) =>
							segments(x.doc).some(
								(g) =>
									x.doc.assets.find((a) => a.id === g.asset_id)?.kind ===
									"video",
							),
						"one rendered 3D cut segment",
					);
					const cut = segments(s.doc)[0];
					assert.ok(cut);
					segId = cut.id;
					firstClip = cut.asset_id;
					await settledScreen(page, o.daemon, id);
					return `blank project ${dir}; 3D cut c1 rendered into segment ${segId}`;
				},
			},
			{
				id: "stage3d-cut-fields",
				async run(ctx) {
					const { page } = ctx;
					await seg(page, segId).click();
					await page.getByTestId("stage3d-cut").waitFor();
					const pick = (kind: string) => page.getByTestId(`stage3d-${kind}`);
					await pick("camera").waitFor();
					const chosen: { [kind: string]: string } = {};
					for (const kind of ["stage", "camera", "motion", "look", "prop"])
						chosen[kind] = await pick(kind).inputValue();
					assert.deepEqual(chosen, {
						stage: "void",
						camera: "static",
						motion: "present",
						look: "block",
						prop: "mug",
					});
					// the module names come from module.json in the screen's language (ko)
					const cameraNames = await pick("camera")
						.locator("option")
						.allTextContents();
					assert.ok(cameraNames.includes("궤도 회전"), cameraNames.join(", "));
					assert.ok(cameraNames.includes("고정"), cameraNames.join(", "));
					assert.equal(
						await page.getByTestId("stage3d-camera-distance").count(),
						1,
						"the static camera's value",
					);
					assert.equal(await page.getByTestId("stage3d-changed").count(), 0);
					// nothing changed: 다시 만들기 is off (the same input sends no request)
					assert.equal(
						await page.getByTestId("stage3d-remake").isDisabled(),
						true,
					);
					return `kit modules ${JSON.stringify(chosen)}; ${cameraNames.length} cameras by name`;
				},
			},
			{
				id: "stage3d-cut-edit",
				async run(ctx) {
					const { page } = ctx;
					const s0 = await snap();
					const jobs0 = (await jobs()).length;
					await page.getByTestId("stage3d-camera").selectOption("orbit");
					const s1 = await wait(
						(x) => segOf(x)?.stage3d_cut?.camera === "orbit",
						"the camera on the segment",
					);
					assert.equal(s1.project.undo.length, s0.project.undo.length + 1);
					assert.deepEqual(
						{
							label: s1.project.undo.at(-1)?.label,
							actor: s1.project.undo.at(-1)?.actor,
						},
						{ label: "카메라 바꾸기", actor: "human" },
					);
					assert.equal(segOf(s1)?.asset_id, firstClip, "the clip stays");
					await page.getByTestId("stage3d-changed").waitFor();
					assert.equal(
						await page.getByTestId("stage3d-remake").isDisabled(),
						false,
					);
					// the orbit's values replace the static camera's
					const radius = page.getByTestId("stage3d-camera-radius");
					await radius.waitFor();
					assert.equal(await radius.inputValue(), "6.4");
					await radius.fill("5");
					await radius.press("Enter");
					const s2 = await wait(
						(x) => segOf(x)?.stage3d_cut?.params?.camera?.radius === 5,
						"the radius on the segment",
					);
					assert.equal(s2.project.undo.length, s0.project.undo.length + 2);
					// nothing renders until 다시 만들기
					await page.waitForTimeout(800);
					assert.equal((await jobs()).length, jobs0, "no job was started");
					const s3 = await snap();
					assert.equal(segOf(s3)?.asset_id, firstClip);
					assert.equal(assetOf(s3)?.kind, "video");
					return `camera orbit, radius 5: two history entries, ${jobs0} jobs still, clip ${firstClip} kept`;
				},
			},
			{
				id: "stage3d-cut-remake",
				async run(ctx) {
					const { page } = ctx;
					const jobs0 = await jobs();
					await page.getByTestId("stage3d-remake").click();
					const s = await wait(
						(x) => {
							const a = assetOf(x);
							return (
								!!a &&
								a.id !== firstClip &&
								a.kind === "video" &&
								(a.provenance?.params?.cut as { camera?: string })?.camera ===
									"orbit"
							);
						},
						"a new clip made with the orbit camera",
						30_000,
					);
					const made = assetOf(s)?.provenance?.params?.cut as {
						camera: string;
						params: { camera: { radius: number } };
					};
					assert.equal(made.params.camera.radius, 5);
					assert.deepEqual(segOf(s)?.stage3d_cut, {
						camera: "orbit",
						params: { camera: { radius: 5 } },
					});
					const after = await jobs();
					const started = after.filter(
						(j) => !jobs0.some((k) => k.id === j.id),
					);
					assert.deepEqual(
						started.map((j) => j.type),
						["visual3d.regenerate_cut"],
					);
					await settledScreen(page, o.daemon, id);
					await until(
						async () =>
							(await page.getByTestId("stage3d-changed").count()) === 0,
						"the page to stop asking for 다시 만들기",
					);
					assert.equal(
						await page.getByTestId("stage3d-camera").inputValue(),
						"orbit",
					);
					return `다시 만들기: one ${started[0]?.type}; clip ${assetOf(s)?.id} from orbit radius 5; the choices stay on the segment`;
				},
			},
		],
	});
}
