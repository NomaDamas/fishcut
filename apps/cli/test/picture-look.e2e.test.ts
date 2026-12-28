// 마스크, 크로마 키, 배경 채우기, 모션 블러 and the video edit jobs (영상 처리, 자동 배경 제거, AI 영상 편집) end to end
// through the real daemon and CLI (#1169): the commands go in with `apply`, the jobs with `job --wait`, and the
// exported mp4's pixels are read back with ffmpeg, so the one compositor (the same plan the preview draws) is what is
// checked. The clip: a red square on a pure green 540x540 picture, contained in the 1080x1920 canvas at y 420..1500.
// Needs the Electron binary; without it the tests warn and skip, unless FISHCUT_E2E_REQUIRE=1. 자동 배경 제거 needs macOS
// Vision (macOS 14+); elsewhere that test skips.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { findElectron } from "../../server/src/export/electron.ts";
import {
	cleanup,
	cli,
	type RunningDaemon,
	startDaemon,
	tempDir,
} from "./helpers.ts";

setDefaultTimeout(180_000);

let electron = true;
try {
	findElectron();
} catch (e) {
	electron = false;
	if (process.env.FISHCUT_E2E_REQUIRE === "1") throw e;
	console.warn(`picture look e2e skipped: ${(e as Error).message}`);
}
const vision =
	process.platform === "darwin" &&
	Number(
		Bun.spawnSync(["sw_vers", "-productVersion"])
			.stdout.toString()
			.split(".")[0],
	) >= 14;

let root: string;
let daemon: RunningDaemon;

beforeAll(async () => {
	if (!electron) return;
	root = tempDir("fc-look.");
	daemon = await startDaemon(root);
});

afterAll(async () => {
	await daemon?.stop();
	if (root) cleanup(root);
});

/** A project with the clip on one visual track as segment "s" (0..2 s at 1x). */
async function project(name: string) {
	const dir = join(root, name);
	mkdirSync(join(dir, "media"), { recursive: true });
	const clip = join(dir, "media", "clip.mp4");
	const made = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"color=c=0x00FF00:s=540x540:r=30:d=2",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=440:sample_rate=48000:duration=2",
		"-vf",
		"drawbox=x=170:y=170:w=200:h=200:color=0xFF0000:t=fill",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
		"-shortest",
		clip,
	]);
	if (made.exitCode !== 0) throw new Error(made.stderr.toString());
	const run = async (args: string[]) => {
		const r = await cli(daemon.dataDir, ["--project", dir, ...args, "--json"]);
		if (r.code !== 0) throw new Error(`${args[0]}: ${r.stdout}${r.stderr}`);
		return r.json;
	};
	const created = await cli(daemon.dataDir, [
		"create",
		dir,
		"--name",
		name,
		"--json",
	]);
	expect(created.code).toBe(0);
	await run([
		"apply",
		JSON.stringify({
			type: "asset.add",
			params: {
				id: "asset_clip",
				kind: "placeholder",
				props: { for_kind: "video", label: "clip.mp4" },
				provenance: { provider: "import", recipe_hash: "a".repeat(64) },
			},
		}),
	]);
	await run([
		"job",
		"media.probe",
		"--wait",
		"--params",
		JSON.stringify({ placeholder_id: "asset_clip", path: "media/clip.mp4" }),
	]);
	const shown = await run(["show", "--doc"]);
	const asset = (shown.doc.assets as { id: string; kind: string }[]).find(
		(a) => a.kind === "video",
	)?.id;
	await run([
		"apply",
		JSON.stringify([
			{ type: "track.add", params: { id: "trk_v", type: "visual", layer: 0 } },
			{
				type: "segment.add",
				params: {
					track_id: "trk_v",
					id: "s",
					asset_id: asset,
					at_us: 0,
					duration_us: 2_000_000,
					source: { in_us: 0, out_us: 2_000_000 },
				},
			},
		]),
	]);
	return { dir, run };
}

/** Exports the project and returns its mp4 path. */
async function exported(
	{
		dir,
		run,
	}: {
		dir: string;
		run: (args: string[]) => Promise<{ job?: { result?: { path?: string } } }>;
	},
	name: string,
): Promise<string> {
	const r = await run([
		"export",
		"--skip-stage-check",
		"--out",
		`exports/${name}.mp4`,
		"--wait",
	]);
	const path = r.job?.result?.path;
	if (!path) throw new Error(`export ${name}: ${JSON.stringify(r)}`);
	return join(dir, path);
}

/** RGB of one pixel of the frame at `t` seconds. */
function pixel(
	file: string,
	t: number,
	x: number,
	y: number,
): [number, number, number] {
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-ss",
		String(t),
		"-i",
		file,
		"-frames:v",
		"1",
		"-vf",
		`format=rgb24,crop=1:1:${x}:${y}`,
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgb24",
		"-",
	]);
	const b = r.stdout;
	const out: [number, number, number] = [b[0] ?? -1, b[1] ?? -1, b[2] ?? -1];
	return out;
}

const near = (p: number[], q: number[], tol = 40) =>
	p.every((v, i) => Math.abs(v - (q[i] as number)) <= tol);
const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLACK = [0, 0, 0];
// canvas points: the square's middle, the green picture's corner area, above the picture
const MIDDLE: [number, number] = [540, 960];
const CORNER: [number, number] = [60, 480];
const ABOVE: [number, number] = [540, 200];

describe("마스크, 크로마 키, 배경 채우기, 모션 블러 in the export", () => {
	// covers(command): segment-mask
	test.skipIf(!electron)(
		"a circle mask keeps the middle and cuts the corners; inverted it is the other way round; one undo entry each",
		async () => {
			const p = await project("mask");
			const { run } = p;
			const before = (await run(["show"])).project.undo.length;
			await run([
				"apply",
				JSON.stringify({
					type: "segment.set_mask",
					params: {
						segment_id: "s",
						props: { mask: "circle", mask_width: 0.6, mask_height: 0.6 },
					},
				}),
			]);
			expect((await run(["show"])).project.undo.length).toBe(before + 1);
			const kept = await exported(p, "mask");
			expect(near(pixel(kept, 0.5, ...MIDDLE), RED)).toBe(true);
			expect(near(pixel(kept, 0.5, ...CORNER), BLACK)).toBe(true);
			await run([
				"apply",
				JSON.stringify({
					type: "segment.set_mask",
					params: { segment_id: "s", props: { mask_invert: true } },
				}),
			]);
			const inverted = await exported(p, "mask-inverted");
			expect(near(pixel(inverted, 0.5, ...MIDDLE), BLACK)).toBe(true);
			expect(near(pixel(inverted, 0.5, ...CORNER), GREEN)).toBe(true);
		},
	);

	// covers(command): segment-chroma-key
	test.skipIf(!electron)(
		"a chroma key on the green takes it out (black canvas shows) and keeps the red square",
		async () => {
			const p = await project("chroma");
			const { run } = p;
			await run([
				"apply",
				JSON.stringify({
					type: "segment.set_chroma_key",
					params: { segment_id: "s", props: { chroma_color: "#00FF00" } },
				}),
			]);
			const file = await exported(p, "chroma");
			expect(near(pixel(file, 0.5, ...MIDDLE), RED)).toBe(true);
			expect(near(pixel(file, 0.5, ...CORNER), BLACK)).toBe(true);
		},
	);

	// covers(command): segment-backdrop
	test.skipIf(!electron)(
		"배경 채우기: a colour fills the canvas around the picture; blur fills it with the picture itself",
		async () => {
			const p = await project("backdrop");
			const { run } = p;
			await run([
				"apply",
				JSON.stringify({
					type: "segment.set_backdrop",
					params: {
						segment_id: "s",
						props: { backdrop: "color", backdrop_color: "#2040FF" },
					},
				}),
			]);
			const color = await exported(p, "backdrop-color");
			expect(near(pixel(color, 0.5, ...ABOVE), [32, 64, 255])).toBe(true);
			expect(near(pixel(color, 0.5, ...MIDDLE), RED)).toBe(true);
			await run([
				"apply",
				JSON.stringify({
					type: "segment.set_backdrop",
					params: { segment_id: "s", props: { backdrop: "blur" } },
				}),
			]);
			const blur = await exported(p, "backdrop-blur");
			// above the picture: the enlarged, blurred green
			const px = pixel(blur, 0.5, 540, 60);
			expect(
				(px[1] as number) > 150 && (px[1] as number) > (px[2] as number),
			).toBe(true);
		},
	);

	test.skipIf(!electron)(
		"an image used only as the backdrop appears in exported pixels",
		async () => {
			const p = await project("backdrop-image");
			const path = "media/background.png";
			const file = join(p.dir, path);
			const generated = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=c=blue:s=64x64",
				"-frames:v",
				"1",
				file,
			]);
			expect(generated.exitCode).toBe(0);
			const sha256 = new Bun.CryptoHasher("sha256")
				.update(await Bun.file(file).arrayBuffer())
				.digest("hex");
			await p.run([
				"apply",
				JSON.stringify([
					{
						type: "asset.add",
						params: {
							id: "constructor",
							kind: "image",
							source: { root: "project", path, sha256 },
							props: { width: 64, height: 64 },
						},
					},
					{
						type: "segment.set_backdrop",
						params: {
							segment_id: "s",
							props: { backdrop: "image", backdrop_asset: "constructor" },
						},
					},
				]),
			]);
			const exportedFile = await exported(p, "image");
			expect(near(pixel(exportedFile, 0.5, ...ABOVE), [0, 0, 255])).toBe(true);
			expect(near(pixel(exportedFile, 0.5, ...MIDDLE), RED)).toBe(true);
		},
	);

	// covers(command): segment-motion-blur
	test.skipIf(!electron)(
		"모션 블러 on a fast move blends the square's edge (neither red nor green there), and 0 draws it sharp",
		async () => {
			const p = await project("motion");
			const { run } = p;
			// the picture moves right by 0.5 of the canvas in 0.5 s
			await run([
				"apply",
				JSON.stringify([
					{
						type: "keyframe.set",
						params: { segment_id: "s", prop: "x", at_us: 0, value: 0 },
					},
					{
						type: "keyframe.set",
						params: { segment_id: "s", prop: "x", at_us: 500_000, value: 0.5 },
					},
					{
						type: "segment.set_motion_blur",
						params: { segment_id: "s", props: { motion_blur: 1 } },
					},
				]),
			]);
			const blurred = await exported(p, "motion");
			// at 0.25 s the picture is at x 0.25 (135 px right, moving 18 px a frame): the square spans canvas x
			// 475..875, so its right edge mixes red and green across the shutter
			const edge = pixel(blurred, 0.25, 875, 960);
			expect(near(edge, RED, 30) || near(edge, GREEN, 30)).toBe(false);
			await run([
				"apply",
				JSON.stringify({
					type: "segment.set_motion_blur",
					params: { segment_id: "s", props: { motion_blur: null } },
				}),
			]);
			const sharp = await exported(p, "sharp");
			const inside = pixel(sharp, 0.25, 870, 960);
			expect(near(inside, RED)).toBe(true);
		},
	);
});

describe("video edit jobs", () => {
	// 1744fa916: optical flow accepts constant slow playback only, independent of the shape of a speed curve.
	test.skipIf(!electron)(
		"optical flow refuses every generated nonconstant speed curve before changing the clip",
		async () => {
			const { dir, run } = await project("curved-flow");
			for (const speeds of [
				[0.25, 0.75],
				[0.75, 0.25],
				[0.25, 0.75, 0.25],
			]) {
				const points = speeds.map((speed, i) => ({
					x: i / (speeds.length - 1),
					speed,
				}));
				await run([
					"apply",
					JSON.stringify({
						type: "segment.set_speed_curve",
						params: { segment_id: "s", points },
					}),
				]);
				const before = (await run(["show", "--doc"])).doc;
				const result = await cli(daemon.dataDir, [
					"--project",
					dir,
					"job",
					"video.process",
					"--params",
					JSON.stringify({ segment_id: "s", process: "optical_flow" }),
					"--json",
				]);
				expect(result.code).not.toBe(0);
				expect(result.json.error.code).toBe("speed_curve");
				expect((await run(["show", "--doc"])).doc).toEqual(before);
			}
		},
	);

	// covers(command): video-process
	test.skipIf(!electron)(
		"영상 처리 makes a new asset of the range and swaps it in as one entry (undo brings the old one back); 광학 흐름 needs a slowed segment",
		async () => {
			const p = await project("process");
			const { run } = p;
			const before = await run(["show", "--doc"]);
			const old = before.doc.tracks[0].segments[0].asset_id;
			const done = await run([
				"job",
				"video.process",
				"--wait",
				"--params",
				JSON.stringify({ segment_id: "s", process: "denoise" }),
			]);
			expect(done.job.status).toBe("done");
			const after = await run(["show", "--doc"]);
			const seg = after.doc.tracks[0].segments[0];
			expect(seg.asset_id).not.toBe(old);
			const asset = after.doc.assets.find(
				(a: { id: string }) => a.id === seg.asset_id,
			);
			expect(asset.provenance.provider).toBe("ffmpeg");
			expect(asset.provenance.params.process).toBe("denoise");
			expect(seg.source).toEqual({ in_us: 0, out_us: 2_000_000 });
			await run(["undo"]);
			expect(
				(await run(["show", "--doc"])).doc.tracks[0].segments[0].asset_id,
			).toBe(old);

			const refused = await cli(daemon.dataDir, [
				"--project",
				join(root, "process"),
				"job",
				"video.process",
				"--params",
				JSON.stringify({ segment_id: "s", process: "optical_flow" }),
				"--json",
			]);
			expect(refused.code).not.toBe(0);
			expect(`${refused.stdout}${refused.stderr}`).toContain("not_slowed");

			// half speed: the first second of the clip over a second segment's two seconds
			const clipAsset = (await run(["show", "--doc"])).doc.tracks[0].segments[0]
				.asset_id;
			await run([
				"apply",
				JSON.stringify({
					type: "segment.add",
					params: {
						track_id: "trk_v",
						id: "slow",
						asset_id: clipAsset,
						at_us: 2_000_000,
						duration_us: 2_000_000,
						source: { in_us: 0, out_us: 1_000_000 },
					},
				}),
			]);
			const flow = await run([
				"job",
				"video.process",
				"--wait",
				"--params",
				JSON.stringify({ segment_id: "slow", process: "optical_flow" }),
			]);
			expect(flow.job.status).toBe("done");
			const slowed = (await run(["show", "--doc"])).doc.tracks[0].segments.find(
				(x: { id: string }) => x.id === "slow",
			);
			expect(slowed.asset_id).not.toBe(clipAsset);
			expect(slowed.source).toEqual({ in_us: 0, out_us: 2_000_000 });
			expect(slowed.duration_us).toBe(2_000_000);
		},
	);

	// covers(command): video-remove-background
	test.skipIf(!electron || !vision)(
		"자동 배경 제거 (macOS Vision) swaps in a WebM with alpha: the square stays, the green goes (black canvas in the export)",
		async () => {
			const p = await project("remove");
			const { run } = p;
			const done = await run([
				"job",
				"video.remove_background",
				"--wait",
				"--params",
				JSON.stringify({ segment_id: "s" }),
			]);
			expect(done.job.status).toBe("done");
			const doc = (await run(["show", "--doc"])).doc;
			const seg = doc.tracks[0].segments[0];
			const asset = doc.assets.find(
				(a: { id: string }) => a.id === seg.asset_id,
			);
			expect(asset.props.has_alpha).toBe(true);
			expect(asset.source.path.endsWith(".webm")).toBe(true);
			expect(asset.provenance.provider).toBe("apple-vision");
			const file = await exported(p, "removed");
			expect(near(pixel(file, 0.5, ...MIDDLE), RED)).toBe(true);
			expect(near(pixel(file, 0.5, ...CORNER), BLACK)).toBe(true);
		},
	);

	// covers(command): video-ai-edit
	test.skipIf(!electron)(
		"AI 영상 편집 with no provider is refused before anything starts (no_provider) and leaves the document alone",
		async () => {
			const { dir, run } = await project("ai");
			const before = (await run(["show"])).project.revision;
			const r = await cli(daemon.dataDir, [
				"--project",
				dir,
				"job",
				"video.ai_edit",
				"--params",
				JSON.stringify({ segment_id: "s", edit: "relight" }),
				"--json",
			]);
			expect(r.code).not.toBe(0);
			expect(`${r.stdout}${r.stderr}`).toContain("no_provider");
			const bad = await cli(daemon.dataDir, [
				"--project",
				dir,
				"job",
				"video.ai_edit",
				"--params",
				JSON.stringify({ segment_id: "s", edit: "teleport" }),
				"--json",
			]);
			expect(`${bad.stdout}${bad.stderr}`).toContain("bad_params");
			expect((await run(["show"])).project.revision).toBe(before);
		},
	);
});
