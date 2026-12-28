// Runs python/previz_track.py (MediaPipe pose, hands and face on every frame, RT-DETR + OWL-ViT boxes on every few
// frames; free, local, `uv run --script`) over the cuts of a reference video and returns one track per cut
// (previz-track.ts reads it). A track is cached under `cacheDir` by the video's bytes, the cut's range, the output
// frame rate, the script and the `track` rules, so a second 프리비즈 run of the same reference reads no frame again.
// No track is not a reason to draw a still scene: the caller fails the job with the reason.
import { createHash } from "node:crypto";
import {
	copyFileSync,
	createReadStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import { safeExternalTail } from "../error-text.ts";
import { eachLine } from "../external.ts";
import { PREVIZ_RULES, type PrevizRules } from "./previz.ts";
import { type PrevizTrack, readPrevizTrack } from "./previz-track.ts";

export const PREVIZ_TRACK_SCRIPT = join(
	import.meta.dir,
	"python",
	"previz_track.py",
);

export interface PrevizTrackCut {
	readonly id: string;
	readonly start_us: number;
	readonly frames: number;
}

export interface PrevizTrackOptions {
	readonly fps: number;
	/** Folder of cached tracks and of the MediaPipe models (`<cacheDir>/models`). */
	readonly cacheDir: string;
	readonly rules?: PrevizRules;
	readonly signal?: AbortSignal;
	readonly progress?: (fraction: number, message: string) => void;
	/** Per run of the script; default 3 s per cut frame plus 10 minutes for the first install. */
	readonly timeoutMs?: number;
}

async function fileSha(file: string): Promise<string> {
	const h = createHash("sha256");
	for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
	return h.digest("hex");
}

/** The cache key of one cut's track. */
export function previzTrackKey(
	videoSha: string,
	cut: PrevizTrackCut,
	fps: number,
	script: string,
	rules: PrevizRules["track"],
): string {
	return createHash("sha256")
		.update(
			JSON.stringify([
				videoSha,
				cut.start_us,
				cut.frames,
				fps,
				createHash("sha256").update(script).digest("hex"),
				rules,
			]),
		)
		.digest("hex")
		.slice(0, 32);
}

export async function trackPrevizCuts(
	video: string,
	cuts: readonly PrevizTrackCut[],
	opts: PrevizTrackOptions,
): Promise<Map<string, PrevizTrack>> {
	const rules = (opts.rules ?? PREVIZ_RULES).track;
	const out = new Map<string, PrevizTrack>();
	if (cuts.length === 0) return out;
	if (!existsSync(video)) throw new Error(`no reference video at ${video}`);
	const script = readFileSync(PREVIZ_TRACK_SCRIPT, "utf8");
	const sha = await fileSha(video);
	const tracksDir = join(opts.cacheDir, "tracks");
	mkdirSync(tracksDir, { recursive: true });
	const keyOf = new Map(
		cuts.map((c) => [c.id, previzTrackKey(sha, c, opts.fps, script, rules)]),
	);
	const todo = cuts.filter((c) => {
		const file = join(tracksDir, `${keyOf.get(c.id)}.json`);
		if (!existsSync(file)) return true;
		out.set(c.id, readPrevizTrack(file));
		return false;
	});
	if (todo.length === 0) return out;
	if (!Bun.which("uv"))
		throw new Error(
			"프리비즈 tracking needs uv on PATH (python/previz_track.py)",
		);
	const work = mkdtempSync(join(opts.cacheDir, "run-"));
	try {
		const request = join(work, "request.json");
		const result = join(work, "result.json");
		writeFileSync(
			request,
			JSON.stringify({
				video,
				ffmpeg: FFMPEG,
				fps: opts.fps,
				models_dir: join(opts.cacheDir, "models"),
				out_dir: join(work, "out"),
				models: rules.models,
				detect_every: rules.detect_every,
				detect_max: rules.detect_max,
				coco_min: rules.coco_min,
				open_vocab: rules.open_vocab,
				cuts: todo.map((c) => ({
					id: c.id,
					start_us: c.start_us,
					frames: c.frames,
				})),
			}),
		);
		const frames = todo.reduce((s, c) => s + c.frames, 0);
		const proc = Bun.spawn(
			[
				"uv",
				"run",
				"--quiet",
				"--script",
				PREVIZ_TRACK_SCRIPT,
				request,
				result,
			],
			{
				stdout: "pipe",
				stderr: "pipe",
				...(opts.signal ? { signal: opts.signal } : {}),
				timeout: opts.timeoutMs ?? 600_000 + frames * 3_000,
			},
		);
		const reader = eachLine(proc.stdout, (line) => {
			try {
				const p = JSON.parse(line.trim()) as {
					progress?: number;
					message?: string;
				};
				if (typeof p.progress === "number")
					opts.progress?.(p.progress, p.message ?? "");
			} catch {
				// not a progress line
			}
		});
		const code = await proc.exited;
		await reader;
		if (code !== 0 || !existsSync(result)) {
			const err = safeExternalTail(
				await new Response(proc.stderr).text(),
				3,
				600,
			);
			throw new Error(`previz_track.py exited ${code}: ${err}`);
		}
		for (const c of todo) {
			const file = join(work, "out", `${c.id}.json`);
			const track = readPrevizTrack(file);
			if (track.rows.length !== c.frames)
				throw new Error(
					`previz_track.py read ${track.rows.length} of ${c.frames} frames of ${c.id}`,
				);
			const dest = join(tracksDir, `${keyOf.get(c.id)}.json`);
			copyFileSync(file, `${dest}.tmp`);
			renameSync(`${dest}.tmp`, dest);
			out.set(c.id, track);
		}
		return out;
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
