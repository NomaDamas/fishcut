// Fake Manim runner for tests: takes the reference runner's flags (packages/core/providers/visual/manim/prerender.py
// `--project P --video-dir V --resolution WxH`), reads the clock files the program side wrote (P/build/timeline.json,
// P/build/cues.json) and P/manim/scene.py, and encodes the requested frame count at WxH with ffmpeg into V/main.mp4.
// It records what it saw (argv, the project's files, the clock) as one JSON line in $FISHCUT_FAKE_MANIM_CALLS when
// set, and prints a `WARN: cue ... late` line when the scene file says `LATE`.
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { join, relative } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";

const args = process.argv.slice(2);
const flag = (name: string): string => {
	const i = args.indexOf(name);
	const v = i >= 0 ? args[i + 1] : undefined;
	if (!v) {
		console.error(`fake manim runner: ${name} is required`);
		process.exit(2);
	}
	return v;
};
const project = flag("--project");
const videos = flag("--video-dir");
const [w, h] = flag("--resolution").split("x").map(Number);
const scene = join(project, "manim", "scene.py");
if (!existsSync(scene)) {
	console.error(`prerender: ${project}/manim/scene.py not found`);
	process.exit(1);
}
const timeline = JSON.parse(
	readFileSync(join(project, "build", "timeline.json"), "utf8"),
) as { fps: number; duration: number; frames: number };
const cues = JSON.parse(
	readFileSync(join(project, "build", "cues.json"), "utf8"),
) as Record<string, Record<string, number>>;
const frames = timeline.frames;

const listing = (dir: string): string[] =>
	readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? listing(p) : [relative(project, p)];
	});
if (process.env.FISHCUT_FAKE_MANIM_CALLS)
	appendFileSync(
		process.env.FISHCUT_FAKE_MANIM_CALLS,
		`${JSON.stringify({ args, files: listing(project).sort(), timeline, cues })}\n`,
	);
if (readFileSync(scene, "utf8").includes("LATE"))
	console.log(
		"WARN: cue at 0.10s starts 2 frame(s) late; shorten the play before it",
	);
mkdirSync(videos, { recursive: true });
const out = join(videos, "main.mp4");
const run = Bun.spawnSync([
	FFMPEG,
	"-nostdin",
	"-v",
	"error",
	"-y",
	"-f",
	"lavfi",
	"-i",
	`testsrc2=size=${w}x${h}:rate=${timeline.fps}`,
	"-frames:v",
	String(frames),
	"-c:v",
	"libx264",
	"-pix_fmt",
	"yuv420p",
	out,
]);
if (run.exitCode !== 0) {
	console.error(run.stderr.toString());
	process.exit(1);
}
console.log(`manim main: ${w}x${h}, ${frames} frames -> ${out}`);
