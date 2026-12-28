// First-frame detections for 프리비즈 (previz.ts `readPrevizScan`): runs python/scene_detect.py (RT-DETR r50vd, COCO, Apache-2.0, free, local;
// `uv run --script` installs the pinned packages once and the weights download once into the Hugging Face cache) on the
// first frame of each shot in the 분석 묶음 (`shots/<shot id>_first.jpg`). A detector that cannot run is not an error: the
// shots are read from the 분석 기록 alone (the room scene) and the caller is told why.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeExternalTail } from "../error-text.ts";
import type { PrevizFrameScan } from "./previz-desk.ts";

const SCRIPT = join(import.meta.dir, "python", "scene_detect.py");

export interface PrevizScans {
	readonly scans: Map<string, PrevizFrameScan | null>;
	/** Why no detector result exists (uv missing, install failure ...); null when it ran. */
	readonly unavailable: string | null;
}

/** Frame of a shot in a rea-video 분석 묶음. */
export const previzFirstFrame = (bundle: string, shotId: string) =>
	join(bundle, "shots", `${shotId}_first.jpg`);

export async function scanPrevizShots(
	bundle: string,
	shotIds: readonly string[],
	opts: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
): Promise<PrevizScans> {
	const scans = new Map<string, PrevizFrameScan | null>();
	const frames = shotIds
		.map((id) => ({ id, file: previzFirstFrame(bundle, id) }))
		.filter((f) => existsSync(f.file));
	for (const id of shotIds) scans.set(id, null);
	if (frames.length === 0)
		return { scans, unavailable: `no first frames in ${bundle}/shots` };
	if (!Bun.which("uv")) return { scans, unavailable: "uv is not on PATH" };
	const dir = mkdtempSync(join(tmpdir(), "previz-detect-"));
	try {
		const out = join(dir, "scan.json");
		const proc = Bun.spawn(
			[
				"uv",
				"run",
				"--quiet",
				"--script",
				SCRIPT,
				out,
				...frames.map((f) => f.file),
			],
			{
				stdout: "ignore",
				stderr: "pipe",
				...(opts.signal ? { signal: opts.signal } : {}),
				timeout: opts.timeoutMs ?? 600_000,
			},
		);
		const code = await proc.exited;
		if (code !== 0 || !existsSync(out)) {
			const err = safeExternalTail(
				await new Response(proc.stderr).text(),
				3,
				300,
			);
			return {
				scans,
				unavailable: `scene_detect.py exited ${code}: ${err}`,
			};
		}
		const raw = JSON.parse(readFileSync(out, "utf8")) as {
			model?: string;
			frames: Record<string, PrevizFrameScan>;
		};
		for (const f of frames) {
			const r = raw.frames[f.file];
			if (r) scans.set(f.id, { ...r, model: raw.model ?? "detector" });
		}
		return { scans, unavailable: null };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
