// Program side of the ManimGL provider: `bun manim-cli.ts <request.json> <result.json>`.
// Request: {dir, clock: {fps, duration_us, cues, scenes}, w, h, out, runner, params}.
// 1. Checks the clock and copies the scene folder into the work folder as `project/manim/` (walked without following
//    links, as composition-cli.ts does), then writes the clock as the two files the Manim runner reads from a project:
//    `project/build/timeline.json` ({fps, duration, scenes}) and `project/build/cues.json` ({group: {key: seconds}}).
//    Those are the only inputs the Python side gets: no document, no tracks.
// 2. Runs `<runner> --project <work>/project --video-dir <work>/video --resolution WxH` (packages/core/providers/visual/manim/
//    prerender.py: ManimGL at its pinned commit through uv, headless, re-encoded to exactly round(duration * fps)
//    frames). Its `WARN: cue ... late` lines are kept for the result; other output is log.
// 3. Moves the clip to `out`, reads it back with ffprobe (frames counted) and writes
//    {file, frames, fps, w, h, duration_us, sha256, bytes, recipe, late}.
import { createHash } from "node:crypto";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { eachLine } from "../external.ts";
import {
	assertNoLinks,
	fail,
	folderFiles,
	probeClip,
	runProgram,
	sha256File,
	within,
} from "./clip-files.ts";
import { MANIM_SCENE_FILE, type ManimClock } from "./manim.ts";

/** Folders Python or git write next to a scene; they are not part of it (prerender.py `inputs` skips __pycache__ too). */
const SKIP = new Set(["__pycache__", ".git"]);

interface Request {
	dir: string;
	clock: ManimClock;
	w: number;
	h: number;
	out: string;
	runner: string[];
	params: { readonly [key: string]: unknown };
}

const ID = /^[A-Za-z_][\w-]*$/;

/** Throws unless the clock is whole frames per second, a positive length, and cue and scene times inside it. */
export function checkClock(clock: ManimClock): void {
	if (!Number.isInteger(clock?.fps) || clock.fps < 1 || clock.fps > 240)
		fail(`clock.fps must be a whole number from 1 to 240, not ${clock?.fps}`);
	if (!Number.isSafeInteger(clock.duration_us) || clock.duration_us <= 0)
		fail("clock.duration_us must be a positive integer");
	const inside = (us: unknown, what: string) => {
		if (
			typeof us !== "number" ||
			!Number.isSafeInteger(us) ||
			us < 0 ||
			us > clock.duration_us
		)
			fail(`${what} must be an integer µs from 0 to clock.duration_us`);
	};
	if (typeof clock.cues !== "object" || clock.cues === null)
		fail("clock.cues must be an object of groups");
	for (const [group, keys] of Object.entries(clock.cues)) {
		if (!ID.test(group))
			fail(`cue group ${JSON.stringify(group)} is not a name`);
		if (typeof keys !== "object" || keys === null)
			fail(`cue group ${group} must be an object of cue times`);
		for (const [key, us] of Object.entries(keys)) {
			if (!ID.test(key))
				fail(`cue ${group}.${JSON.stringify(key)} is not a name`);
			inside(us, `cue ${group}.${key}`);
		}
	}
	if (!Array.isArray(clock.scenes) || clock.scenes.length === 0)
		fail("clock.scenes must list at least one scene span");
	for (const s of clock.scenes) {
		if (typeof s?.id !== "string" || !ID.test(s.id))
			fail(`scene id ${JSON.stringify(s?.id)} is not a name`);
		inside(s.start_us, `scene ${s.id} start_us`);
		inside(s.end_us, `scene ${s.id} end_us`);
		if (s.end_us < s.start_us) fail(`scene ${s.id} ends before it starts`);
	}
}

const seconds = (us: number) => us / 1_000_000;

/** The runner clock files for a clock (packages/core/providers/visual/manim/clock.py `Timeline` reads them). */
export function clockFiles(clock: ManimClock) {
	return {
		timeline: {
			fps: clock.fps,
			duration: seconds(clock.duration_us),
			frames: Math.max(
				1,
				Number(
					(BigInt(clock.duration_us) * BigInt(clock.fps) + 500_000n) /
						1_000_000n,
				),
			),
			scenes: clock.scenes.map((s) => ({
				id: s.id,
				start: seconds(s.start_us),
				end: seconds(s.end_us),
			})),
		},
		cues: Object.fromEntries(
			Object.entries(clock.cues).map(([group, keys]) => [
				group,
				Object.fromEntries(
					Object.entries(keys).map(([k, us]) => [k, seconds(us)]),
				),
			]),
		),
	};
}

/** Files of the runner's folder that decide the frames (the runner, kit.py, clock.py, manim.yml). */
function runnerFiles(runner: string[]): string[] {
	const script = runner.find((a) => /\.(py|ts)$/.test(a) && isAbsolute(a));
	if (!script || !existsSync(script)) return [];
	const dir = dirname(script);
	return readdirSync(dir)
		.filter((n) => /\.(py|yml|ts)$/.test(n))
		.sort()
		.map((n) => join(dir, n));
}

function moveFile(src: string, dest: string): void {
	mkdirSync(dirname(dest), { recursive: true });
	try {
		renameSync(src, dest);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
		copyFileSync(src, dest);
		unlinkSync(src);
	}
}

async function main(requestPath: string, resultPath: string): Promise<number> {
	const req = JSON.parse(readFileSync(requestPath, "utf8")) as Request;
	checkClock(req.clock);
	for (const [k, v] of [
		["w", req.w],
		["h", req.h],
	] as const)
		if (!Number.isInteger(v) || v < 2 || v > 8192 || v % 2 !== 0)
			fail(`${k} must be an even whole number of pixels, not ${v}`);
	if (!isAbsolute(req.dir) || !existsSync(req.dir))
		fail(`Manim folder ${req.dir} does not exist`);
	const root = realpathSync(req.dir);
	const scene = join(req.dir, MANIM_SCENE_FILE);
	if (!existsSync(scene) || !statSync(scene).isFile())
		fail(`${req.dir} has no ${MANIM_SCENE_FILE}`);
	if (!within(realpathSync(scene), root))
		fail(`${MANIM_SCENE_FILE} resolves outside the Manim folder`);
	if (!isAbsolute(req.out) || !req.out.endsWith(".mp4"))
		fail("out must be an absolute .mp4 path");
	if (!Array.isArray(req.runner) || req.runner.length === 0)
		fail("runner must be a non-empty argv");

	// 1. copy, clock files and hash
	const work = dirname(requestPath);
	const project = join(work, "project");
	const copy = join(project, "manim");
	const list = folderFiles(root, "the Manim folder", SKIP).filter(
		(f) => !f.rel.split("/").includes("__pycache__"),
	);
	const recipe = createHash("sha256");
	for (const f of runnerFiles(req.runner))
		recipe.update(`runner ${basename(f)} ${sha256File(f)}\n`);
	recipe.update(`size ${req.w}x${req.h}\n`);
	recipe.update(`params ${JSON.stringify(req.params ?? {})}\n`);
	const { timeline, cues } = clockFiles(req.clock);
	recipe.update(
		`timeline ${JSON.stringify(timeline)}\ncues ${JSON.stringify(cues)}\n`,
	);
	for (const { rel, source } of list) {
		recipe.update(`file ${rel} ${sha256File(source)}\n`);
		mkdirSync(dirname(join(copy, rel)), { recursive: true });
		// source is a regular file (links were resolved and checked above), so nothing is followed here
		cpSync(source, join(copy, rel), { dereference: false });
	}
	// the folder may have changed between the walk and the copy: the copy the runner reads holds no link
	assertNoLinks(copy);
	mkdirSync(join(project, "build"), { recursive: true });
	writeFileSync(
		join(project, "build", "timeline.json"),
		`${JSON.stringify(timeline, null, 1)}\n`,
	);
	writeFileSync(
		join(project, "build", "cues.json"),
		`${JSON.stringify(cues, null, 1)}\n`,
	);

	// 2. render
	const videos = join(work, "video");
	const argv = [
		...req.runner,
		"--project",
		project,
		"--video-dir",
		videos,
		"--resolution",
		`${req.w}x${req.h}`,
	];
	console.log(JSON.stringify({ progress: 0.02, message: "manim" }));
	const proc = Bun.spawn(argv, {
		cwd: work,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "inherit",
	});
	const stop = () => proc.kill("SIGTERM");
	process.on("SIGTERM", stop);
	const late: string[] = [];
	const take = (line: string) => {
		const t = line.trim();
		if (!t) return;
		if (t.startsWith("WARN: cue")) late.push(t);
		console.log(t);
	};
	take(await eachLine(proc.stdout, take));
	const code = await proc.exited;
	process.off("SIGTERM", stop);
	if (code !== 0) {
		console.error(`the Manim runner exited ${code}`);
		return code || 1;
	}
	const rendered = join(videos, "main.mp4");
	if (!existsSync(rendered)) fail(`the Manim runner wrote no ${rendered}`);
	moveFile(rendered, req.out);

	// 3. read back
	const p = probeClip(req.out);
	const want = timeline.frames;
	if (p.frames !== want)
		fail(`the clip has ${p.frames} frames, the clock ${want}`);
	if (p.w !== req.w || p.h !== req.h)
		fail(`the clip is ${p.w}x${p.h}, not ${req.w}x${req.h}`);
	const result = {
		file: req.out,
		frames: p.frames,
		fps: p.fps,
		w: p.w,
		h: p.h,
		duration_us: Math.round((p.frames * 1_000_000) / p.fps),
		sha256: sha256File(req.out),
		bytes: statSync(req.out).size,
		recipe: recipe.digest("hex"),
		late,
	};
	writeFileSync(resultPath, `${JSON.stringify(result, null, 1)}\n`);
	console.log(JSON.stringify({ progress: 1, message: `${p.frames} frames` }));
	return 0;
}

if (import.meta.main) runProgram("manim-cli.ts", main);
