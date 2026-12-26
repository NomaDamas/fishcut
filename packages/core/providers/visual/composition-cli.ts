// Program side of the HyperFrames provider: `bun composition-cli.ts <request.json> <result.json>`.
// Request: {dir, entry, alpha, out, runtime, params: {browser_gpu, quality}}.
// 1. Checks the entry (a relative path inside dir) and its root composition, then copies the composition folder into
//    the work folder: HyperFrames writes state (`.hyperframes/`) next to what it renders, and the person's folder
//    stays as it was. The recipe hash covers the copied files, the params, alpha and the HyperFrames pin.
// 2. Runs `<bin> render <copy> -o <out> --quality <q> --workers <n> <capture flags> <GPU flag> --format mp4|webm`
//    with the binary, environment and final-render flags of the runtime file (hyperframes/runtime.json, the
//    same file `fishcut hf` reads). The binary is the first install that has it (hyperframesInstall: the data
//    folder's addon of the daemon that started this program, then a checkout's own node_modules).
//    HyperFrames' `@hf-progress` lines become progress lines.
// 3. Reads the clip back with ffprobe (frames counted) and writes
//    {file, frames, fps, w, h, duration_us, alpha, has_audio, sha256, bytes, recipe, browser_gpu}.
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, sep } from "node:path";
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
import { compositionOutline } from "./composition.ts";
import {
	hyperframesInstall,
	hyperframesMissing,
	readRuntime,
	runtimeEnv,
} from "./hyperframes.ts";

/** Folders HyperFrames or a package manager writes next to a composition; they are not part of it. */
const SKIP = new Set([".hyperframes", "renders", "node_modules", ".git"]);
const GPU_FLAGS: { readonly [mode: string]: string } = {
	software: "--no-browser-gpu",
	hardware: "--browser-gpu",
};

interface Request {
	dir: string;
	entry: string;
	alpha: boolean;
	out: string;
	runtime: string;
	params: { browser_gpu?: unknown; quality?: unknown };
}

async function main(requestPath: string, resultPath: string): Promise<number> {
	const req = JSON.parse(readFileSync(requestPath, "utf8")) as Request;
	const gpu = String(req.params.browser_gpu ?? "");
	const gpuFlag = GPU_FLAGS[gpu];
	if (!gpuFlag)
		fail(
			`params.browser_gpu must be ${Object.keys(GPU_FLAGS).join(" or ")}, not ${JSON.stringify(req.params.browser_gpu)}`,
		);
	const quality = String(req.params.quality ?? "");
	if (!/^[a-z]+$/.test(quality))
		fail(`params.quality ${JSON.stringify(req.params.quality)} is not a word`);
	if (!isAbsolute(req.dir) || !existsSync(req.dir))
		fail(`composition folder ${req.dir} does not exist`);
	const entry = normalize(req.entry || "index.html");
	if (isAbsolute(entry) || entry.startsWith(`..${sep}`) || entry === "..")
		fail(`entry ${JSON.stringify(req.entry)} leaves the composition folder`);
	if (entry.startsWith("-"))
		fail(`entry ${JSON.stringify(req.entry)} looks like an option`);
	const root = realpathSync(req.dir);
	const entryFile = join(req.dir, entry);
	if (!existsSync(entryFile)) fail(`${entryFile} does not exist`);
	if (!within(realpathSync(entryFile), root))
		fail(`entry ${entry} resolves outside the composition folder`);
	compositionOutline(readFileSync(entryFile, "utf8"));
	const wantExt = req.alpha ? ".webm" : ".mp4";
	if (!isAbsolute(req.out) || !req.out.endsWith(wantExt))
		fail(`out must be an absolute ${wantExt} path`);

	const runtime = readRuntime(req.runtime);
	const bin = hyperframesInstall(req.runtime, ["bin"])?.bin;
	if (!bin)
		fail(
			hyperframesMissing(req.runtime, ["bin"]) ??
				"HyperFrames is not installed",
		);

	// 1. copy and hash
	const work = dirname(requestPath);
	const copy = join(work, "composition");
	const list = folderFiles(root, "the composition folder", SKIP);
	const recipe = createHash("sha256");
	const pin = dirname(req.runtime);
	for (const name of ["package.json", "bun.lock"])
		if (existsSync(join(pin, name)))
			recipe.update(`pin ${name} ${sha256File(join(pin, name))}\n`);
	recipe.update(
		`entry ${entry}\nalpha ${req.alpha}\nquality ${quality}\ngpu ${gpu}\n`,
	);
	recipe.update(`final ${JSON.stringify(runtime.final_render)}\n`);
	for (const { rel, source } of list) {
		recipe.update(`file ${rel} ${sha256File(source)}\n`);
		mkdirSync(dirname(join(copy, rel)), { recursive: true });
		// source is a regular file (links were resolved and checked above), so nothing is followed here
		cpSync(source, join(copy, rel), { dereference: false });
	}
	if (relative(copy, join(copy, entry)).startsWith(".."))
		fail(`entry ${entry} leaves the copy`);
	// the folder may have changed between the walk and the copy: the copy HyperFrames reads holds no link
	assertNoLinks(copy);

	// 2. render
	mkdirSync(dirname(req.out), { recursive: true });
	const argv = [
		bin,
		"render",
		copy,
		"-o",
		req.out,
		"--quality",
		quality,
		"--workers",
		runtime.final_render.workers,
		...runtime.final_render.capture,
		gpuFlag,
		...(req.alpha ? ["--format", "webm"] : ["--format", "mp4"]),
		...(entry === "index.html" ? [] : ["--composition", entry]),
	];
	console.log(JSON.stringify({ progress: 0.02, message: "render" }));
	const proc = Bun.spawn(argv, {
		cwd: copy,
		env: runtimeEnv(runtime),
		stdin: "ignore",
		stdout: "pipe",
		stderr: "inherit",
	});
	const stop = () => proc.kill("SIGTERM");
	process.on("SIGTERM", stop);
	await eachLine(proc.stdout, (line) => {
		const m = /^@hf-progress (\{.*\})$/.exec(line.trim());
		if (m?.[1]) {
			try {
				const p = JSON.parse(m[1]) as { pct?: number; code?: string };
				if (typeof p.pct === "number")
					console.log(
						JSON.stringify({
							progress: 0.02 + (0.93 * Math.min(100, p.pct)) / 100,
							message: p.code ?? "render",
						}),
					);
			} catch {}
		} else if (line.trim()) console.log(line);
	});
	const code = await proc.exited;
	process.off("SIGTERM", stop);
	if (code !== 0) {
		console.error(`hyperframes render exited ${code}`);
		return code || 1;
	}
	if (!existsSync(req.out)) fail(`hyperframes wrote no ${req.out}`);

	// 3. read back
	const p = probeClip(req.out);
	const bytes = statSync(req.out).size;
	const result = {
		file: req.out,
		frames: p.frames,
		fps: p.fps,
		w: p.w,
		h: p.h,
		duration_us: Math.round((p.frames * 1_000_000) / p.fps),
		alpha: req.alpha && p.alphaTag,
		has_audio: p.audio,
		sha256: sha256File(req.out),
		bytes,
		recipe: recipe.digest("hex"),
		browser_gpu: gpu,
	};
	writeFileSync(resultPath, `${JSON.stringify(result, null, 1)}\n`);
	console.log(JSON.stringify({ progress: 1, message: `${p.frames} frames` }));
	return 0;
}

if (import.meta.main) runProgram("composition-cli.ts", main);
