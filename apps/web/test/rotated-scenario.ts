// A phone clip (stored sideways, a display matrix turns it upright) imported through the screen: the asset keeps
// the shown size and the preview draws the clip upright. The clip is 320x180 red with a white box at its stored
// top-left; turned 90 degrees clockwise it is 180x320 with the box at the top-right.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { createProject, importAndInsert, untilDaemon } from "./edit-helpers.ts";

export interface RotatedScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

function sh(args: string[]): void {
	const r = Bun.spawnSync(args);
	if (r.exitCode !== 0)
		throw new Error(`${args[0]} failed: ${r.stderr.toString().slice(-300)}`);
}

export function makePhoneClip(file: string): void {
	const plain = `${file}.plain.mp4`;
	sh([
		FFMPEG,
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=c=red:s=320x180:d=1:r=30,drawbox=x=0:y=0:w=80:h=60:color=white:t=fill",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		plain,
	]);
	// display_rotation counts counterclockwise: -90 shows the clip turned 90 degrees clockwise
	sh([
		FFMPEG,
		"-hide_banner",
		"-loglevel",
		"error",
		"-y",
		"-display_rotation",
		"-90",
		"-i",
		plain,
		"-c",
		"copy",
		file,
	]);
}

export async function runRotatedScenario(
	o: RotatedScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const clip = join(o.workDir, "phone.mp4");
	makePhoneClip(clip);
	let id = "";
	return runScenario({
		name: "rotated-clip",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "import-and-preview",
				async run(ctx) {
					id = (await createProject(ctx, "")).id;
					await importAndInsert(ctx.page, clip);
					const s = await untilDaemon(
						ctx.daemon,
						id,
						(x) =>
							x.doc.assets.some(
								(a) => a.kind === "video" && a.props.width !== undefined,
							),
						"the clip to be imported",
						60_000,
					);
					const asset = s.doc.assets.find((a) => a.kind === "video");
					assert.equal(asset?.props.width, 180, "the shown width");
					assert.equal(asset?.props.height, 320, "the shown height");
					// the 1080x1920 canvas shows the clip filling it (scale 6): the white box is at the top-right
					const read = (
						x: number,
						y: number,
					): Promise<[number, number, number]> =>
						ctx.page.evaluate(
							([px, py]) => {
								const c = document.querySelector(
									'[data-testid="preview-canvas"]',
								) as HTMLCanvasElement;
								const d = (
									c.getContext("2d") as CanvasRenderingContext2D
								).getImageData(px as number, py as number, 1, 1).data;
								return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0] as [
									number,
									number,
									number,
								];
							},
							[x, y],
						);
					let box: [number, number, number] = [0, 0, 0];
					await until(async () => {
						box = await read(900, 240);
						return box[0] > 200 && box[1] > 200 && box[2] > 200;
					}, "the top-right of the preview to show the white box");
					const field = await read(180, 240);
					assert.ok(field[0] > 200 && field[1] < 80, "red field top-left");
					const below = await read(900, 1500);
					assert.ok(below[0] > 200 && below[1] < 80, "red field below the box");
					return `imported at ${asset?.props.width}x${asset?.props.height}; the preview shows the white box at the top-right (${box.slice(0, 3).join(",")}) and red elsewhere`;
				},
			},
		],
	});
}
