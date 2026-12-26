// The ManimGL provider: draws a Manim diagram with the Manim runner packages/core/providers/visual/manim/prerender.py, which pins
// ManimGL (3b1b/manim at one commit) and Python in a uv environment, renders headless and re-encodes to exactly the
// clock's frame count. That runner and its kit (kit.py, clock.py, manim.yml) stay where they are as the shared runner is maintained;
// then they move into this folder. manim-cli.ts is the program side: it lays the scene folder and the clock out the
// way the runner reads a project, so the Python side gets files only (no document).
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { ffmpegMissing } from "../../ffmpeg/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import {
	type ExchangeFiles,
	LocalProvider,
	onPath,
	UV_MISSING,
} from "../local.ts";
import type { RunContext } from "../provider.ts";
import type { ManimClip, ManimRequest, VisualManim } from "./manim.ts";

export const MANIM_CLI = join(import.meta.dir, "manim-cli.ts");
/** The Manim runner (one copy of the ManimGL pin, the encode settings and the frame-count rule). */
export const MANIM_PRERENDER = resolve(import.meta.dir, "manim/prerender.py");

export interface ManimGlProviderOptions {
	/** Provider id (default `manimgl`); tests register a second one over a fake runner. */
	readonly id?: string;
	/** argv that runs the runner, before its own flags (default `python3 <prerender.py>`). */
	readonly runner?: readonly string[];
}

export class ManimGlProvider extends LocalProvider implements VisualManim {
	readonly id: string;
	readonly label = "Manim";
	readonly description =
		"ManimGL로 Manim 도식을 이 기기에서 영상으로 그립니다.";
	readonly capabilities = [CAPABILITIES.visualManim];
	readonly runner: readonly string[];

	constructor(options: ManimGlProviderOptions = {}) {
		super();
		this.id = options.id ?? "manimgl";
		this.runner = options.runner ?? ["python3", MANIM_PRERENDER];
	}

	protected command(files: ExchangeFiles): string[] {
		return [process.execPath, MANIM_CLI, files.request, files.result];
	}

	override async available(): Promise<{ ok: boolean; reason?: string }> {
		const [bin, script] = this.runner;
		if (!bin || !onPath(bin))
			return { ok: false, reason: `${bin ?? "the runner"} is not on PATH` };
		if (script && !existsSync(script))
			return { ok: false, reason: `no Manim runner at ${script}` };
		if (!onPath("uv")) return { ok: false, reason: UV_MISSING };
		const ffmpeg = ffmpegMissing();
		if (ffmpeg) return { ok: false, reason: ffmpeg };
		return { ok: true };
	}

	renderManim(req: ManimRequest, ctx: RunContext): Promise<ManimClip> {
		return this.exchange<ManimClip>(
			"manim",
			{
				dir: req.dir,
				clock: req.clock,
				w: req.w,
				h: req.h,
				out: req.out,
				runner: this.runner,
				params: req.model.params,
			},
			ctx,
		);
	}
}
