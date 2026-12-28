// Program side of the Blender kit providers: `bun stage3d-cli.ts <request.json> <result.json>`.
// Request: {renderer, stage3d, only, out, build, root}. Writes the 3D stage next to the request, runs
// the bundled kit for EEVEE or the repository CLI for Unity and turns the
// manifest into {cuts: [{id, file, frames, fps, w, h, duration_us, alpha, sha256, bytes, recipe}]}.
// Progress: one JSON line per rendered cut. Unity keeps one project in <build>, so runs on one machine take a
// lock folder (<build>.lock) one at a time.
import {
	mkdirSync,
	readFileSync,
	rmdirSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { safeExternalText } from "../error-text.ts";
import { eachLine } from "../external.ts";
import { runProgram } from "./clip-files.ts";
import { framesToUs, isCutId, stage3dOutline } from "./types.ts";

interface ManifestCut {
	id: string;
	frames: number;
	fps: number;
	w: number;
	h: number;
	file: string;
	alpha: boolean;
	sha256: string;
	recipe: string;
}

async function lock(dir: string): Promise<() => void> {
	mkdirSync(dirname(dir), { recursive: true });
	for (;;) {
		try {
			mkdirSync(dir);
			writeFileSync(join(dir, "pid"), String(process.pid));
			return () => rmdirSafe(dir);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "EEXIST")
				throw new Error(
					`cannot acquire the stage3d build lock ${safeExternalText(dir)} (${safeExternalText(error)})`,
				);
			let owner = 0;
			try {
				owner = Number(readFileSync(join(dir, "pid"), "utf8"));
			} catch (readError) {
				const readCode = (readError as NodeJS.ErrnoException).code;
				if (readCode !== "ENOENT")
					throw new Error(
						`cannot inspect the stage3d build lock ${safeExternalText(dir)} (${safeExternalText(readError)})`,
					);
			}
			if (owner > 0 && !alive(owner)) rmdirSafe(dir);
			await Bun.sleep(500);
		}
	}
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function rmdirSafe(dir: string): void {
	try {
		unlinkSync(join(dir, "pid"));
	} catch {}
	try {
		rmdirSync(dir);
	} catch {}
}

async function main(requestPath: string, resultPath: string): Promise<number> {
	const req = JSON.parse(readFileSync(requestPath, "utf8")) as {
		renderer?: "eevee" | "unity";
		stage3d: { cuts: { id: string }[] };
		only: string[];
		out: string;
		build: string;
		root: string;
	};
	// cut ids become file names and argv values: check them before anything is written or run
	stage3dOutline(req.stage3d);
	for (const id of req.only)
		if (!isCutId(id))
			throw new Error(`cut id ${JSON.stringify(id)} is not a valid cut id`);
	const work = dirname(requestPath);
	const stage3dPath = join(work, "stage3d.json");
	writeFileSync(stage3dPath, `${JSON.stringify(req.stage3d, null, 1)}\n`);
	const manifestPath = join(work, "manifest.json");
	mkdirSync(req.out, { recursive: true });
	// Requests written by the original provider did not have a renderer field.
	const renderer = req.renderer ?? "unity";
	if (renderer !== "eevee" && renderer !== "unity")
		throw new Error("Unknown 3D renderer");
	const entry =
		renderer === "eevee"
			? ["python3", join(import.meta.dir, "stage3d", "kit", "cli.py")]
			: [join(req.root, "fishcut"), "3d"];
	const argv = [
		...entry,
		"render",
		stage3dPath,
		"--renderer",
		renderer,
		"--out",
		req.out,
		"--build",
		req.build,
		"--alpha",
		"--manifest",
		manifestPath,
		...req.only.map((id) => `--only=${id}`),
	];
	const total = req.only.length > 0 ? req.only.length : req.stage3d.cuts.length;
	const release = await lock(`${req.build}.lock`);
	try {
		const proc = Bun.spawn(argv, {
			cwd: req.root,
			stdout: "pipe",
			stderr: "inherit",
		});
		let done = 0;
		await eachLine(proc.stdout, (line) => {
			console.log(line);
			if (/^\[shots\] \S+ ok/.test(line)) {
				done++;
				console.log(
					JSON.stringify({
						progress: (0.9 * done) / total,
						message: line.slice(8),
					}),
				);
			}
		});
		const code = await proc.exited;
		if (code !== 0) {
			console.error(`fishcut 3d render exited ${code}`);
			return code || 1;
		}
	} finally {
		release();
	}
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
		cuts: ManifestCut[];
	};
	const cuts = manifest.cuts.map((c) => {
		if (!isCutId(c.id) || c.file !== `${c.id}.webm`)
			throw new Error(
				`manifest entry ${JSON.stringify(c.id)} -> ${JSON.stringify(c.file)} is not <cut id>.webm`,
			);
		const file = join(req.out, c.file);
		return {
			id: c.id,
			file,
			frames: c.frames,
			fps: c.fps,
			w: c.w,
			h: c.h,
			duration_us: framesToUs(c.frames, c.fps),
			alpha: c.alpha,
			sha256: c.sha256,
			bytes: statSync(file).size,
			recipe: c.recipe,
		};
	});
	writeFileSync(resultPath, `${JSON.stringify({ cuts }, null, 1)}\n`);
	console.log(JSON.stringify({ progress: 1, message: `${cuts.length} cuts` }));
	return 0;
}

if (import.meta.main) runProgram("stage3d-cli.ts", main);
