// Program side of the fake 3D stage provider: `bun fake-stage3d-cli.ts <request.json> <result.json>`.
// Each cut is a WebM of its frames at the 3D stage size; the square's colour comes from the cut's `seed`, so a
// regenerate with another seed gives other bytes.
import { createHash } from "node:crypto";
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import kitDefaults from "../visual/stage3d/kit/defaults.json" with {
	type: "json",
};
import { framesToUs, stage3dOutline } from "../visual/types.ts";

const [requestPath, resultPath] = process.argv.slice(2);
if (!requestPath || !resultPath) {
	console.error("usage: bun fake-stage3d-cli.ts <request.json> <result.json>");
	process.exit(2);
}
const req = JSON.parse(readFileSync(requestPath, "utf8")) as {
	stage3d: { cuts: { id: string; seed?: number; look?: string }[] };
	only: string[];
	out: string;
	alternate: boolean;
	short: boolean;
};
const outline = stage3dOutline(req.stage3d);
const wanted = outline.cuts.filter(
	(c) => req.only.length === 0 || req.only.includes(c.id),
);
const trace = process.env.FISHCUT_FAKE_STAGE3D_TRACE;
if (process.env.FISHCUT_FAKE_STAGE3D_DELAY_MS)
	await Bun.sleep(Number(process.env.FISHCUT_FAKE_STAGE3D_DELAY_MS));
mkdirSync(req.out, { recursive: true });
// Only this test fixture compiles a fixed source file. No executable path comes from the job.
const rust = req.alternate && process.env.FISHCUT_FAKE_STAGE3D_RUST === "1";
const binary = join(req.out, "fake-stage3d");
if (rust) {
	const build = Bun.spawnSync([
		"rustc",
		join(import.meta.dir, "fake-stage3d.rs"),
		"-o",
		binary,
	]);
	if (build.exitCode !== 0) throw new Error(build.stderr.toString());
}
const cuts = [];
for (const [i, c] of wanted.entries()) {
	const spec = req.stage3d.cuts.find((s) => s.id === c.id);
	if (trace) {
		const draw = { id: c.id, look: spec?.look ?? kitDefaults.look };
		appendFileSync(trace, `${JSON.stringify(draw)}\n`);
	}
	const red = req.alternate ? 10 : (37 * (spec?.seed ?? 0) + 200) % 256;
	const file = join(req.out, `${c.id}.webm`);
	const s = Math.max(8, Math.floor(outline.w / 4));
	const pixels = rust
		? Bun.spawnSync([
				binary,
				String(outline.w),
				String(outline.h),
				String(c.frames),
			])
		: undefined;
	if (pixels && pixels.exitCode !== 0)
		throw new Error(pixels.stderr.toString());
	const run = Bun.spawnSync(
		[
			FFMPEG,
			"-v",
			"error",
			"-y",
			...(pixels
				? [
						"-f",
						"rawvideo",
						"-pixel_format",
						"rgba",
						"-video_size",
						`${outline.w}x${outline.h}`,
						"-framerate",
						String(outline.fps),
						"-i",
						"pipe:0",
					]
				: [
						"-f",
						"lavfi",
						"-i",
						`color=c=black:s=${outline.w}x${outline.h}:r=${outline.fps}`,
						"-vf",
						`format=rgba,geq=r=${red}:g=60:b=40:a='if(lt(abs(X-W/2),${s})*lt(abs(Y-H/2),${s}),255,0)'`,
					]),
			"-frames:v",
			String(req.short ? c.frames - 1 : c.frames),
			"-c:v",
			"libvpx-vp9",
			"-pix_fmt",
			"yuva420p",
			"-auto-alt-ref",
			"0",
			file,
		],
		pixels ? { stdin: pixels.stdout } : {},
	);
	if (run.exitCode !== 0) {
		console.error(run.stderr.toString());
		process.exit(1);
	}
	const bytes = readFileSync(file);
	cuts.push({
		id: c.id,
		file,
		frames: c.frames,
		fps: outline.fps,
		w: outline.w,
		h: outline.h,
		duration_us: framesToUs(c.frames, outline.fps),
		alpha: true,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		bytes: bytes.length,
		recipe: createHash("sha256")
			.update(JSON.stringify({ spec, rust, alternate: req.alternate }))
			.digest("hex"),
	});
	console.log(
		JSON.stringify({ progress: (i + 1) / wanted.length, message: c.id }),
	);
}
writeFileSync(resultPath, `${JSON.stringify({ cuts }, null, 1)}\n`);
