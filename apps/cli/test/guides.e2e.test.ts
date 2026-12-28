// 안내선 and 미리보기 격자 (#2595) through the real daemon and CLI: the `guides` command, and what `frames` does with
// the lines (each picture's boxes, `--guides` drawing them, and `stage done visual_check` refusing such pictures).
// The drawing tests need the Electron binary; without it they warn and skip, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import {
	CLI_MAIN,
	cleanup,
	cli,
	REPO,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

let electron = true;
try {
	findElectron();
} catch (e) {
	electron = false;
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	console.warn(`guides e2e drawing skipped: ${(e as Error).message}`);
}

let root: string;
let daemon: RunningDaemon;

beforeAll(async () => {
	root = tempDir("fc-guides.");
	daemon = await startDaemon(root);
});

afterAll(async () => {
	await daemon?.stop();
	if (root) cleanup(root);
});

const run = (dir: string, args: string[]) =>
	cli(daemon.dataDir, ["--no-start", "--project", dir, ...args, "--json"]);
const say = (dir: string, args: string[]) =>
	cli(daemon.dataDir, ["--no-start", "--project", dir, ...args]);

async function project(name: string): Promise<string> {
	const dir = join(root, name);
	const created = await cli(daemon.dataDir, [
		"--no-start",
		"create",
		dir,
		"--json",
	]);
	expect(created.code).toBe(0);
	return dir;
}

/** The RGB of one pixel of a picture file. */
function pixel(file: string, x: number, y: number): number[] {
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-i",
		file,
		"-vf",
		`format=rgb24,crop=1:1:${x}:${y}`,
		"-f",
		"rawvideo",
		"-",
	]);
	expect(r.exitCode).toBe(0);
	return [...r.stdout];
}

// covers(command): guide-lines, preview-grid
describe("guides", () => {
	test("add, list, set, delete, clear and grid, each change one history entry", async () => {
		const dir = await project("lines");
		expect((await run(dir, ["guides"])).json).toEqual({
			ok: true,
			canvas: { width: 1080, height: 1920 },
			guides: [],
			grid: null,
		});
		expect((await say(dir, ["guides", "list"])).stdout).toBe(
			"canvas 1080x1920px\nno guide lines\ngrid: none\n",
		);
		const added = await run(dir, ["guides", "add", "--x", "270"]);
		expect(added.json.guide).toMatchObject({
			axis: "x",
			at: 270,
			position: -0.5,
		});
		const id = added.json.guide.id as string;
		const named = await say(dir, [
			"guides",
			"add",
			"--y",
			"1440",
			"--name",
			"제목 위",
		]);
		expect(named.stdout).toMatch(
			/^added \S+ y=1440px \(position 0\.5\) 제목 위 \(revision \d+\)\n$/,
		);
		const moved = await run(dir, [
			"guides",
			"set",
			id,
			"--at",
			"540",
			"--name",
			"가운데",
		]);
		expect(moved.json.guide).toEqual({
			id,
			axis: "x",
			at: 540,
			name: "가운데",
			position: 0,
		});
		const unnamed = await run(dir, ["guides", "set", id, "--name", ""]);
		expect(unnamed.json.guide.name).toBeUndefined();
		await run(dir, ["guides", "set", id, "--name", "again"]);
		const equals = await run(dir, ["guides", "set", id, "--name="]);
		expect(equals.json.guide.name).toBeUndefined();

		const grid = await run(dir, [
			"guides",
			"grid",
			"--columns",
			"2",
			"--rows",
			"1",
			"--gap",
			"20",
			"--margin",
			"100,40,100,40",
		]);
		expect(grid.json.grid).toMatchObject({
			kind: "cells",
			margin: { top: 100, right: 40, bottom: 100, left: 40 },
			x: [
				[40, 530],
				[550, 1040],
			],
			y: [[100, 1820]],
		});
		expect((await say(dir, ["guides", "grid"])).stdout).toBe(
			"grid: 2 columns x 1 rows, gap 20px, margin 100,40,100,40; columns x 40-530 550-1040; rows y 100-1820\n",
		);
		const square = await run(dir, ["guides", "grid", "--size", "270"]);
		expect(square.json.grid).toMatchObject({ kind: "square", size: 270 });
		const preset = await run(dir, ["guides", "grid", "--preset", "thirds"]);
		expect(preset.json.grid.x).toEqual([
			[0, 360],
			[360, 720],
			[720, 1080],
		]);
		const none = await run(dir, ["guides", "grid", "--preset", "none"]);
		expect(none.json.grid).toBeNull();

		const deleted = await say(dir, ["guides", "delete", id]);
		expect(deleted.stdout).toMatch(/^deleted guide /);
		const cleared = await run(dir, ["guides", "clear"]);
		expect(cleared.json.guides).toEqual([]);
		const shown = await run(dir, ["show", "--doc"]);
		expect(shown.json.guides).toBeUndefined();

		const before = (await run(dir, ["show"])).json.project.revision;
		await run(dir, ["guides", "add", "--x", "1"]);
		await run(dir, ["undo"]);
		expect((await run(dir, ["guides"])).json.guides).toEqual([]);
		expect((await run(dir, ["show"])).json.project.revision).toBe(before + 2);
	}, 60_000);

	test("bad input says what to give and changes nothing", async () => {
		const dir = await project("bad");
		for (const args of [
			["add"],
			["add", "--x", "1", "--y", "2"],
			["add", "--x", "1.5"],
			["set"],
			["set", "g"],
			["set", "g", "--x", "1"],
			["delete"],
			["clear", "extra"],
			["move"],
			["grid", "--preset", "golden"],
			["grid", "--preset", "none", "--rows", "2"],
			["grid", "--size", "40", "--columns", "2"],
			["grid", "--margin", "1,2"],
		]) {
			const r = await run(dir, ["guides", ...args]);
			expect([args.join(" "), r.json.error.code]).toEqual([
				args.join(" "),
				"usage",
			]);
		}
		// ranges are the command's own
		const out = await run(dir, ["guides", "add", "--x", "2000"]);
		expect(out.json.ok).toBe(false);
		expect(JSON.stringify(out.json)).toContain("from 0 to 1080");
		expect((await run(dir, ["guides"])).json.guides).toEqual([]);
	}, 60_000);
});

describe("frames with guide lines", () => {
	test.skipIf(!electron)(
		"boxes in the report, --guides draws the lines, and those pictures are not evidence",
		async () => {
			const dir = await project("drawn");
			const built = await cli(
				daemon.dataDir,
				["--no-start", "--project", dir, "apply", "-", "--json"],
				{
					stdin: JSON.stringify([
						{ type: "track.add", params: { id: "trk_text", type: "visual" } },
						{
							type: "segment.add",
							params: {
								track_id: "trk_text",
								id: "seg_title",
								at_us: 0,
								duration_us: 1_000_000,
								// the position of a guide at x 270, y 1440
								props: { x: -0.5, y: 0.5 },
								asset: {
									id: "asset_title",
									kind: "text",
									props: {
										text: "가나다",
										font_family: "Pretendard",
										font_weight: 800,
										font_size: 100,
									},
								},
							},
						},
					]),
				},
			);
			expect(built.json?.ok).toBe(true);

			// without lines: boxes in the report only, and nothing to draw
			const plain = await run(dir, ["frames", "--at", "0.5", "--wait"]);
			expect(plain.json.job.error).toBeNull();
			expect(plain.json.job.result.pictures).toBeUndefined();
			const report = (path: string) =>
				JSON.parse(readFileSync(join(dir, path, "frames.json"), "utf8"));
			const plainReport = report(plain.json.job.result.path);
			expect(plainReport.guides).toBeUndefined();
			const [box] = plainReport.frames[0].boxes;
			expect(box.segment_id).toBe("seg_title");
			for (const v of [box.left, box.top, box.right, box.bottom])
				expect(Number.isInteger(v)).toBe(true);
			// its middle is where `position` put it; the box is the font's extent of three 100 px glyphs
			expect(Math.abs((box.left + box.right) / 2 - 270)).toBeLessThanOrEqual(2);
			expect(Math.abs((box.top + box.bottom) / 2 - 1440)).toBeLessThanOrEqual(
				2,
			);
			expect(box.right - box.left).toBeGreaterThan(200);
			expect(box.right - box.left).toBeLessThan(320);
			const refused = await run(dir, ["frames", "--guides"]);
			expect(refused.json.error.code).toBe("bad_params");
			expect(refused.json.error.message).toContain("guides add");

			// a grid alone, no placed line, is enough for --guides
			await run(dir, ["guides", "grid", "--preset", "thirds"]);
			const gridOnly = await run(dir, [
				"frames",
				"--at",
				"0.5",
				"--guides",
				"--wait",
			]);
			expect(gridOnly.json.job.error).toBeNull();
			expect(gridOnly.json.job.result.guides_drawn).toBe(true);
			await run(dir, ["guides", "add", "--x", "200"]);
			await run(dir, ["guides", "grid", "--columns", "1", "--rows", "2"]);
			const clean = await run(dir, ["frames", "--at", "0.5", "--wait"]);
			expect(clean.json.job.result.pictures).toEqual([
				{ time_us: 500_000, boxes: [box] },
			]);
			const cleanReport = report(clean.json.job.result.path);
			expect(cleanReport.guides.guides).toHaveLength(1);
			expect(cleanReport.guides_drawn).toBeUndefined();

			const drawn = await run(dir, [
				"frames",
				"--at",
				"0.5",
				"--guides",
				"--wait",
			]);
			expect(drawn.json.job.error).toBeNull();
			const result = drawn.json.job.result;
			expect(result.guides_drawn).toBe(true);
			expect(result.evidence).toBeUndefined();
			const drawnReport = report(result.path);
			expect(drawnReport.guides_drawn).toBe(true);
			expect(drawnReport.guides).toEqual(cleanReport.guides);

			const picture = (r: { path: string }) =>
				join(dir, r.path, "001-0.500s.png");
			const base = picture(clean.json.job.result);
			const lined = picture(result);
			// the guide at x 200 in the preview's pink, away from the text and the grid's line
			expect(pixel(base, 200, 100)).toEqual([0, 0, 0]);
			const like = (rgb: number[], want: number[]) =>
				rgb.forEach((v, i) => {
					expect(Math.abs(v - (want[i] ?? 0))).toBeLessThanOrEqual(24);
				});
			like(pixel(lined, 200, 100), [0xff, 0x3d, 0x71]);
			// the grid's level line at y 960, blue
			like(pixel(lined, 100, 959), [0x3d, 0xb4, 0xff]);
			// off every line the picture is the clean one
			for (const [x, y] of [
				[100, 100],
				[206, 100],
				[270, 1440],
			] as const)
				expect(pixel(lined, x, y)).toEqual(pixel(base, x, y));
			// the sheet (270x480 pictures behind a 6 px margin) has them too
			const sheetLine = pixel(join(dir, result.path, "sheet.png"), 56, 106);
			expect(sheetLine[0]).toBeGreaterThan(150);
			expect(
				pixel(join(dir, clean.json.job.result.path, "sheet.png"), 56, 106),
			).toEqual([0, 0, 0]);

			const human = await say(dir, [
				"frames",
				"--at",
				"0.5",
				"--guides",
				"--wait",
			]);
			expect(human.stdout).toContain("not visual_check evidence");
			expect(human.stdout).not.toContain("stage done visual_check");

			const stage = (args: string[]) => {
				const r = Bun.spawnSync(
					["bun", CLI_MAIN, "stage", ...args, "--project", dir, "--json"],
					{ cwd: REPO },
				);
				return { code: r.exitCode, json: JSON.parse(r.stdout.toString()) };
			};
			for (const file of ["frames.json", "sheet.png", "001-0.500s.png"]) {
				expect(existsSync(join(dir, result.path, file))).toBe(true);
				const no = stage([
					"done",
					"visual_check",
					"--evidence",
					`${result.path}/${file}`,
				]);
				expect([file, no.json.error.code]).toEqual([
					file,
					"evidence_guides_drawn",
				]);
			}
			const yes = stage([
				"done",
				"visual_check",
				...clean.json.job.result.evidence.flatMap((f: string) => [
					"--evidence",
					f,
				]),
			]);
			expect(yes.code).toBe(0);
		},
		240_000,
	);
});
