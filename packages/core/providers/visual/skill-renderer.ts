// The worker supplies verified renderer bytes and the app's trusted Electron entry.
// Only the private job file is sent to Electron. Its stdout is an exact-length RGBA stream,
// not a manifest, command line or path supplied by the renderer.
import { lstatSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { FFMPEG, ffmpegMissing } from "../../ffmpeg/index.ts";
import { sha256File } from "../../file-hash.ts";
import type { Json } from "../../kernel/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { DRAIN_MS, stopGroup } from "../local.ts";
import { Provider, ProviderError, type RunContext } from "../provider.ts";
import exits from "./skill-renderer-exit.json" with { type: "json" };
import { stage3dCutKey } from "./stage3d-kit.ts";
import {
	framesToUs,
	type Stage3dCut,
	type Stage3dRequest,
	type Stage3dResult,
	stage3dOutline,
	type VisualStage3d,
} from "./types.ts";

type Fields = { readonly [key: string]: Json };
type Encoder = Bun.Subprocess<"pipe", "ignore", "ignore">;
const MAX_RUN_MS = 30 * 60 * 1000;
// Chromium can mix arbitrary script text and paths into stderr. These codes are set by
// Fishcut's own entry point and keep that text out of job errors.
const RENDER_FAILURES = new Map([
	[exits.input, "Skill renderer rejected the scene or job size"],
	[exits.entrypoint, "Skill renderer did not install fishcutRender"],
	[exits.draw, "Skill renderer failed to draw a frame"],
	[exits.output, "Skill renderer lost its output stream"],
]);

function startRenderer(
	runtime: NonNullable<Stage3dRequest["skillRenderer"]>,
	profile: string,
	job: string,
) {
	try {
		return Bun.spawn(
			[runtime.electron, `--user-data-dir=${profile}`, runtime.entry, job],
			{
				stdin: "ignore",
				stdout: "pipe",
				stderr: "ignore",
				detached: true,
				lazy: true,
				cwd: profile,
				env: { HOME: profile, TMPDIR: profile, PATH: "/usr/bin:/bin" },
			},
		);
	} catch {
		throw new ProviderError(
			"tool_missing",
			"Could not start Electron for the skill renderer",
		);
	}
}

function encode(file: string, w: number, h: number, fps: number): Encoder {
	// With -n FFmpeg can skip an existing file and exit successfully.
	if (lstatSync(file, { throwIfNoEntry: false }))
		throw new ProviderError(
			"provider_failed",
			"Skill encoder refuses to replace an existing clip",
		);
	// The same VP9 alpha format as the Blender kit. Colour conversion and tags both use BT.709.
	return Bun.spawn(
		[
			FFMPEG,
			"-nostdin",
			"-v",
			"error",
			"-n",
			"-f",
			"rawvideo",
			"-pixel_format",
			"rgba",
			"-video_size",
			`${w}x${h}`,
			"-framerate",
			String(fps),
			"-i",
			"pipe:0",
			"-an",
			"-vf",
			"scale=out_color_matrix=bt709:out_range=tv,format=yuva420p",
			"-c:v",
			"libvpx-vp9",
			"-pix_fmt",
			"yuva420p",
			"-auto-alt-ref",
			"0",
			"-crf",
			"18",
			"-b:v",
			"0",
			"-row-mt",
			"1",
			"-cpu-used",
			"4",
			"-colorspace",
			"bt709",
			"-color_primaries",
			"bt709",
			"-color_trc",
			"bt709",
			"-color_range",
			"tv",
			file,
		],
		{ stdin: "pipe", stdout: "ignore", stderr: "ignore", env: {} },
	);
}

export class SkillRendererProvider extends Provider implements VisualStage3d {
	readonly id = "skill-renderer";
	readonly label = "스킬 3D";
	readonly description =
		"설치할 때 허용한 스킬의 렌더러로 이 기기에서 3D 컷을 그립니다.";
	readonly runs = "local" as const;
	readonly capabilities = [CAPABILITIES.visualStage3d];

	override async available() {
		const reason = ffmpegMissing();
		return reason ? { ok: false, reason } : { ok: true };
	}

	async renderStage3d(
		req: Stage3dRequest,
		ctx: RunContext,
	): Promise<Stage3dResult> {
		const runtime = req.skillRenderer;
		if (
			!runtime?.source ||
			!isAbsolute(runtime.electron) ||
			!isAbsolute(runtime.entry)
		)
			throw new ProviderError("bad_request", "Missing approved skill renderer");
		if (ctx.signal?.aborted)
			throw new ProviderError("cancelled", "Skill render cancelled", true);
		const { w, h, fps } = stage3dOutline(req.stage3d);
		const { cuts: specs, ...frame } = req.stage3d;
		const { skill_renderer: _approval, ...scene } = frame;
		const wanted = req.only?.length ? new Set(req.only) : undefined;
		const cuts = (specs as (Fields & { id: string; frames: number })[]).filter(
			(c) => !wanted || wanted.has(c.id),
		);
		if (wanted && cuts.length !== wanted.size)
			throw new ProviderError(
				"bad_request",
				"Requested cut not in skill scene",
			);
		const job = join(ctx.workDir, "renderer.json");
		writeFileSync(
			job,
			JSON.stringify({ source: runtime.source, w, h, fps, scene, cuts }),
			{ mode: 0o600, flag: "wx" },
		);
		const profile = mkdtempSync(join(ctx.workDir, "profile-"));
		mkdirSync(req.out, { recursive: true });
		const renderer = startRenderer(runtime, profile, job);
		let encoder: Encoder | undefined;
		const abort = new AbortController();
		const cancel = () =>
			abort.abort(
				new ProviderError("cancelled", "Skill render cancelled", true),
			);
		const timeout = () =>
			abort.abort(new ProviderError("timeout", "Skill render timed out", true));
		const timer = setTimeout(timeout, MAX_RUN_MS);
		ctx.signal?.addEventListener("abort", cancel, { once: true });
		const hardStop = () => {
			try {
				process.kill(-renderer.pid, "SIGKILL");
			} catch {
				/* already exited */
			}
			encoder?.kill("SIGKILL");
		};
		process.once("exit", hardStop);
		const failed = new Promise<never>((_, reject) => {
			abort.signal.addEventListener(
				"abort",
				() => reject(abort.signal.reason),
				{ once: true },
			);
		});
		const error = (message: string) =>
			abort.abort(new ProviderError("provider_failed", message));
		const rendererExit = renderer.exited.then((code) => {
			if (code === exits.timeout) timeout();
			else if (code !== 0)
				error(RENDER_FAILURES.get(code) ?? `Skill renderer exited ${code}`);
		});
		const reader = renderer.stdout.getReader();
		// One chunk can end mid-frame or span cuts. Drain the encoder before reading further.
		const pump = async () => {
			let bytes: Uint8Array = new Uint8Array();
			const results: Stage3dCut[] = [];
			for (const cut of cuts) {
				abort.signal.throwIfAborted();
				const { id, frames } = cut;
				const file = join(req.out, `${id}.webm`);
				encoder = encode(file, w, h, fps);
				const encoded = encoder.exited.then((code) => {
					if (code !== 0) error(`Skill encoder exited ${code} on cut ${id}`);
				});
				let left = w * h * 4 * frames;
				while (left > 0) {
					if (!bytes.length) {
						const next = await reader.read();
						if (next.done) {
							// The exit status can arrive just after EOF. Prefer it to a generic short read.
							await Promise.race([rendererExit, Bun.sleep(DRAIN_MS)]);
							abort.signal.throwIfAborted();
							throw new ProviderError(
								"bad_result",
								"Skill renderer ended before all frames arrived",
							);
						}
						bytes = next.value;
					}
					const n = Math.min(left, bytes.length);
					encoder.stdin.write(bytes.subarray(0, n));
					await encoder.stdin.flush();
					left -= n;
					bytes = bytes.subarray(n);
				}
				await encoder.stdin.end();
				await encoded;
				abort.signal.throwIfAborted();
				encoder = undefined;
				results.push({
					id,
					file,
					frames,
					fps,
					w,
					h,
					duration_us: framesToUs(frames, fps),
					alpha: true,
					...(await sha256File(file)),
					recipe: stage3dCutKey({ model: req.model, frame, cut }),
				});
				ctx.progress?.(results.length / cuts.length, id);
			}
			if (bytes.length || !(await reader.read()).done)
				throw new ProviderError(
					"bad_result",
					"Skill renderer sent extra frame data",
				);
			await rendererExit;
			abort.signal.throwIfAborted();
			return { cuts: results };
		};
		try {
			return await Promise.race([pump(), failed]);
		} catch (e) {
			if (abort.signal.aborted) throw abort.signal.reason;
			if (e instanceof ProviderError) throw e;
			throw new ProviderError(
				"provider_failed",
				"Could not encode skill renderer frames",
			);
		} finally {
			clearTimeout(timer);
			ctx.signal?.removeEventListener("abort", cancel);
			// Stop a hung renderer and its helpers even if the worker's cancellation grace expires.
			encoder?.kill("SIGKILL");
			void reader.cancel().catch(() => {});
			const kill = setTimeout(hardStop, 1500);
			await Promise.all([
				stopGroup(renderer.pid),
				rendererExit,
				encoder?.exited,
			]);
			clearTimeout(kill);
			process.off("exit", hardStop);
		}
	}
}
