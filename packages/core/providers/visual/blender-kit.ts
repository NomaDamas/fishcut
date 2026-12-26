// Both Blender renderers accept the same kit cuts and emit per-cut alpha WebM files.
// The installed app carries the kit and its Python entry point. EEVEE needs no repository CLI.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ffmpegMissing } from "../../ffmpeg/index.ts";
import { PROGRAM_ROOT } from "../../program-root.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { type ExchangeFiles, LocalProvider, onPath } from "../local.ts";
import type { RunContext } from "../provider.ts";
import type { Stage3dRequest, Stage3dResult, VisualStage3d } from "./types.ts";

export const STAGE3D_CLI = join(import.meta.dir, "stage3d-cli.ts");

export abstract class BlenderKitProvider
	extends LocalProvider
	implements VisualStage3d
{
	abstract readonly renderer: "eevee" | "unity";
	readonly capabilities = [CAPABILITIES.visualStage3d];

	protected command(files: ExchangeFiles): string[] {
		return [process.execPath, STAGE3D_CLI, files.request, files.result];
	}

	override async available(): Promise<{ ok: boolean; reason?: string }> {
		for (const bin of ["blender", "python3", "uv"]) {
			if (!onPath(bin)) return { ok: false, reason: `${bin} is not on PATH` };
		}
		if (!existsSync(join(import.meta.dir, "stage3d", "kit", "cli.py")))
			return { ok: false, reason: "3D kit is missing" };
		const ffmpeg = ffmpegMissing();
		if (ffmpeg) return { ok: false, reason: ffmpeg };
		return { ok: true };
	}

	renderStage3d(req: Stage3dRequest, ctx: RunContext): Promise<Stage3dResult> {
		return this.exchange<Stage3dResult>(
			"stage3d",
			{
				renderer: this.renderer,
				stage3d: req.stage3d,
				only: req.only ?? [],
				out: req.out,
				build: join(req.cacheDir, "build"),
				root: PROGRAM_ROOT,
			},
			ctx,
		);
	}
}

export class BlenderEeveeProvider extends BlenderKitProvider {
	readonly id = "blender-eevee";
	readonly renderer = "eevee";
	readonly label = "Blender EEVEE";
	readonly description =
		"Blender EEVEE로 3D 무대를 짓고 컷마다 투명 배경 영상을 그립니다.";
}
