// 속도, 조정, 혼합 모드 and 키프레임 곡선 through the real daemon and CLI (#1160; command side of AC-5). The AC-3
// fixture project (scripts/proof/fixtures/ac-3/build-project.sh) gets one `apply` batch: the music at 0.5x (the
// document grows to 2 s), the clip turned grey with a pixel adjustment on top, the overlay in screen blend, the
// badge's rotation keyframe eased and moved. The batch is one history entry and one `undo` brings the hash back;
// the mp4 export is 2 s long and its clip pixels are grey where the plain export's were coloured. AI 화풍
// (`video.restyle`) is refused with `no_provider` because no provider of the capability ships. Needs the Electron
// binary for the export part (it warns and skips without it unless FISHCUT_E2E_REQUIRE=1).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashDocument, type VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import {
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
	console.warn(`clip look e2e export skipped: ${(e as Error).message}`);
}

let root: string;
let daemon: RunningDaemon;
let project: string;

const run = (args: string[]) =>
	cli(daemon.dataDir, ["--project", project, ...args, "--json"]);
const readDoc = (): VideoDocument =>
	JSON.parse(readFileSync(join(project, "document.json"), "utf8"));
const seg = (doc: VideoDocument, id: string) =>
	doc.tracks.flatMap((t) => t.segments).find((s) => s.id === id);

/** Mean |r-g| + |g-b| over the clip-only band at the top of one exported frame (0 = grey). */
function colourfulness(file: string, at: number): number {
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-ss",
		String(at),
		"-i",
		file,
		"-frames:v",
		"1",
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgb24",
		"-",
	]);
	const px = r.stdout;
	expect(px.length).toBe(1080 * 1920 * 3);
	let sum = 0;
	let n = 0;
	for (let y = 120; y < 600; y += 8)
		for (let x = 40; x < 500; x += 8) {
			const i = (y * 1080 + x) * 3;
			const [red, green, blue] = [
				px[i] as number,
				px[i + 1] as number,
				px[i + 2] as number,
			];
			sum += Math.abs(red - green) + Math.abs(green - blue);
			n++;
		}
	return sum / n;
}

beforeAll(async () => {
	root = tempDir("fc-look.");
	daemon = await startDaemon(root);
	project = join(root, "look");
	const proc = Bun.spawn(
		[
			"bash",
			join(REPO, "scripts/proof/fixtures/ac-3/build-project.sh"),
			project,
			"1",
		],
		{
			cwd: REPO,
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, FISHCUT_DATA_DIR: daemon.dataDir },
		},
	);
	const [err, code] = await Promise.all([
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) throw new Error(`build-project failed: ${err.slice(-800)}`);
}, 120_000);

afterAll(async () => {
	await daemon?.stop();
	if (root) cleanup(root);
});

const LOOK = [
	{
		type: "segment.set_speed",
		params: { segment_id: "seg_music", speed: 0.5, keep_pitch: true },
	},
	{
		type: "segment.set_adjust",
		params: {
			segment_id: "seg_clip",
			props: { saturation: -1, shadows: 0.2 },
		},
	},
	{
		type: "segment.set_blend",
		params: { segment_id: "seg_overlay", props: { blend: "screen" } },
	},
	{
		type: "keyframe.set_easing",
		params: {
			segment_id: "seg_badge",
			prop: "rotation",
			at_us: 0,
			easing: "ease_in_out",
		},
	},
	{
		type: "keyframe.move",
		params: {
			segment_id: "seg_badge",
			prop: "rotation",
			at_us: 0,
			to_us: 100_000,
		},
	},
];

describe("speed, adjustments, blend and keyframe curves from the CLI", () => {
	// covers(command): segment-speed, segment-adjust, segment-blend, keyframe-easing
	test("one apply batch is one history entry and one undo brings the document hash back", async () => {
		const hash = hashDocument(readDoc());
		const before = await run(["show"]);
		const applied = await run([
			"apply",
			JSON.stringify(LOOK),
			"--label",
			"look",
		]);
		expect(applied.code, applied.stderr + applied.stdout).toBe(0);
		const doc = readDoc();
		expect(seg(doc, "seg_music")?.duration_us).toBe(2_000_000);
		expect(seg(doc, "seg_clip")?.props).toMatchObject({
			saturation: -1,
			shadows: 0.2,
		});
		expect(seg(doc, "seg_overlay")?.props.blend).toBe("screen");
		expect(seg(doc, "seg_badge")?.keyframes?.rotation?.[0]).toMatchObject({
			at_us: 100_000,
			interp: "bezier",
			bezier: [0.42, 0, 0.58, 1],
		});
		const after = await run(["show"]);
		expect(after.json.project.undo.length).toBe(
			before.json.project.undo.length + 1,
		);
		const undone = await run(["undo"]);
		expect(undone.code, undone.stderr).toBe(0);
		expect(hashDocument(readDoc())).toBe(hash);
		const redone = await run(["redo"]);
		expect(redone.code, redone.stderr).toBe(0);
		expect(seg(readDoc(), "seg_music")?.duration_us).toBe(2_000_000);
	});

	test("AI 화풍 (video.restyle) is refused before anything starts: no provider of the capability ships", async () => {
		const r = await run([
			"job",
			"video.restyle",
			"--params",
			JSON.stringify({ segment_id: "seg_clip", prompt: "watercolour" }),
		]);
		expect(r.code).not.toBe(0);
		expect(r.stdout + r.stderr).toContain("no_provider");
	});

	// covers(command): segment-speed, segment-adjust
	test.skipIf(!electron)(
		"the export is as long as the slowed music and its clip pixels are grey (the pixel adjustment ran in the export page)",
		async () => {
			const r = await run(["export", "--skip-stage-check", "--wait"]);
			expect(r.code, r.stderr + r.stdout).toBe(0);
			const job = r.json.job;
			expect(job.status).toBe("done");
			expect(job.result.frames).toBe(60);
			const file = join(project, job.result.path);
			expect(colourfulness(file, 0.2)).toBeLessThan(6);
			// the same frame without the look is coloured (testsrc2 bars)
			await run(["undo"]);
			const plain = await run(["export", "--skip-stage-check", "--wait"]);
			expect(plain.json.job.status).toBe("done");
			expect(
				colourfulness(join(project, plain.json.job.result.path), 0.2),
			).toBeGreaterThan(40);
		},
		180_000,
	);
	test.skipIf(!electron)(
		"project LUT survives source changes and is applied to encoded video",
		async () => {
			const file = join(root, "gray.cube");
			const lut = (...args: string[]) =>
				run(["lut", ...args, "--segment", "seg_clip"]);
			writeFileSync(file, "LUT_3D_SIZE 2\n" + "0.5 0.5 0.5\n".repeat(8));
			const imported = await lut("import", file, "--intensity", "35");
			expect(imported.code, imported.stderr + imported.stdout).toBe(0);
			expect(seg(readDoc(), "seg_clip")?.props.lut_intensity).toBe(0.35);
			writeFileSync(file, "bad");
			expect((await lut("import", file)).code).not.toBe(0);
			expect((await lut("set", "--intensity", "100")).code).toBe(0);
			const r = await run(["export", "--skip-stage-check", "--wait"]);
			expect(r.code, r.stderr + r.stdout).toBe(0);
			expect(
				colourfulness(join(project, r.json.job.result.path), 0.2),
			).toBeLessThan(6);
			expect((await lut("remove")).code).toBe(0);
			expect(seg(readDoc(), "seg_clip")?.props.lut).toBeUndefined();
		},
		180000,
	);
});
