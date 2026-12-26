// The CozyClay 3D provider (프리비즈, glossary): draws a plain-data scene per cut (reference/previz-motion.ts, schema
// fishcut.previz-scene: a room, props, a rigged person keyed frame by frame, a camera path) in a CozyClay studio and
// encodes one opaque 9:16 mp4 per cut, every frame captured (no frame is held). It calls the distribution
// through `cclay live` (stage3d/cozyclay/cc.py); no CozyClay code is copied here (AGPL-3.0). It is a model of the
// existing `visual_stage3d` capability, next to Blender + Unity, but takes `previz` cuts instead of kit cuts.
// The program side is stage3d/cozyclay/previz_job.py: it starts the studio (studio.sh; one studio per Mac), captures
// the shot camera frame by frame and stops the studio again.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ffmpegMissing } from "../../ffmpeg/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { type ExchangeFiles, LocalProvider, onPath } from "../local.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import { PREVIZ_SCENE_SCHEMA } from "../reference/previz-motion.ts";
import type { Stage3dRequest, Stage3dResult, VisualStage3d } from "./types.ts";

export const COZYCLAY_DIR = join(import.meta.dir, "stage3d", "cozyclay");
export const COZYCLAY_PREVIZ_JOB = join(COZYCLAY_DIR, "previz_job.py");
/** The CozyClay release: `stage3d/cozyclay/VERSION` is the one place it is written (studio.sh reads it too). */
export const COZYCLAY_VERSION =
	process.env.COZYCLAY_VERSION ??
	readFileSync(join(COZYCLAY_DIR, "VERSION"), "utf8").trim();

function cozyclayHome(env: NodeJS.ProcessEnv = process.env): string {
	return (
		env.COZYCLAY_HOME ??
		join(
			env.XDG_CACHE_HOME ?? join(env.HOME ?? "", ".cache"),
			"shorts",
			`cozyclay-${COZYCLAY_VERSION}`,
		)
	);
}

export class CozyClayProvider extends LocalProvider implements VisualStage3d {
	readonly id = "cozyclay";
	readonly label = "CozyClay";
	readonly description =
		"CozyClay 3D 무대의 마네킹 프리비즈 영상을 이 기기의 브라우저로 그립니다.";
	readonly capabilities = [CAPABILITIES.visualStage3d];

	protected command(files: ExchangeFiles): string[] {
		return ["python3", COZYCLAY_PREVIZ_JOB, files.request, files.result];
	}

	override async available(): Promise<{ ok: boolean; reason?: string }> {
		if (!onPath("python3"))
			return { ok: false, reason: "python3 is not on PATH" };
		const ffmpeg = ffmpegMissing();
		if (ffmpeg) return { ok: false, reason: ffmpeg };
		const chrome =
			process.env.CHROME ??
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
		if (!existsSync(chrome))
			return {
				ok: false,
				reason: `headless Chrome not found at ${chrome} (set CHROME)`,
			};
		const cclay = join(cozyclayHome(), "node_modules", ".bin", "cclay");
		if (!existsSync(cclay) && !onPath("pnpm"))
			return {
				ok: false,
				reason: `CozyClay ${COZYCLAY_VERSION} is not installed (${cclay}) and pnpm is not on PATH to install it`,
			};
		return { ok: true };
	}

	renderStage3d(req: Stage3dRequest, ctx: RunContext): Promise<Stage3dResult> {
		const cuts = (req.stage3d as { cuts?: unknown }).cuts;
		if (
			!Array.isArray(cuts) ||
			cuts.some(
				(c) =>
					typeof c !== "object" ||
					c === null ||
					(c as { schema?: unknown }).schema !== PREVIZ_SCENE_SCHEMA,
			)
		)
			throw new ProviderError(
				"bad_request",
				`cozyclay: the 3D stage must hold ${PREVIZ_SCENE_SCHEMA} cuts (previzMotionStage in reference/previz-motion.ts), not kit cuts`,
			);
		return this.exchange<Stage3dResult>(
			"previz",
			{ stage3d: req.stage3d, only: req.only ?? [], out: req.out },
			ctx,
		);
	}
}
