// Fake ReferenceSeparation provider for tests: a real subprocess through the LocalProvider file contract, no model.
// The program (fake-separation-cli.ts) writes the video's own sound as 말소리 and a made-up 배경음: a quiet 220 Hz bed
// with two loud 0.1 s bursts at 1.2 s and 2.4 s, so the 효과음 후보 step finds exactly those two times.
// FISHCUT_FAKE_SEPARATION_DELAY_MS holds each run so a test can see the job running. Load into a daemon with
// FISHCUT_PROVIDER_MODULES=<this file>.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import { type ExchangeFiles, LocalProvider } from "../local.ts";
import {
	ProviderError,
	type ProviderRegistry,
	type RunContext,
} from "../provider.ts";
import type {
	ReferenceSeparation,
	SeparationRequest,
	SeparationResult,
} from "../reference/separation.ts";

const CLI = join(import.meta.dir, "fake-separation-cli.ts");

/** Where the fake's 배경음 bursts start (µs). */
export const FAKE_SFX_US = [1_200_000, 2_400_000] as const;

export class FakeSeparationProvider
	extends LocalProvider
	implements ReferenceSeparation
{
	readonly id = "fake-separation";
	readonly label = "Fake 소리 분리 (bursts at 1.2 s and 2.4 s)";
	readonly capabilities = [CAPABILITIES.referenceSeparation];

	protected command(files: ExchangeFiles): string[] {
		return ["bun", CLI, files.request, files.result];
	}

	async separate(
		req: SeparationRequest,
		ctx: RunContext,
	): Promise<SeparationResult> {
		const vocals = join(ctx.workDir, "vocals.wav");
		const background = join(ctx.workDir, "background.wav");
		await this.exchange<{ ok: true }>(
			"separate",
			{
				video: req.video,
				duration_s: req.duration_us / 1e6,
				vocals,
				background,
			},
			ctx,
		);
		for (const f of [vocals, background])
			if (!existsSync(f))
				throw new ProviderError("no_result", `the fake wrote no ${f}`);
		return { vocals, background, separated_with: "fake-separation 1" };
	}
}

export const FAKE_SEPARATION_MODEL = {
	id: "fake-separation-model",
	capability: CAPABILITIES.referenceSeparation,
	served_by: "fake-separation",
	label: "Fake 소리 분리",
	languages: ["auto"],
	default_for: [],
	params: {},
};

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
): void {
	registry.register(new FakeSeparationProvider());
	catalog.add(FAKE_SEPARATION_MODEL);
}
