// Fake ReferenceAnalysis provider for tests: a real subprocess through the LocalProvider file contract, no ffmpeg
// scene pass and no transcriber. It answers like the local shim (seconds, analyze_ref.cuts boundaries) so the same
// reader (readRaw) checks it: a 편집점 at every whole second inside the video (not in its last half second), and with the transcript one line
// per second ("줄 N" from N-1+0.1 s to N-1+0.8 s). FISHCUT_FAKE_REFERENCE_DELAY_MS holds each run so a test can
// see the job running. Load into a daemon with FISHCUT_PROVIDER_MODULES=<this file>.
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import { type ExchangeFiles, LocalProvider } from "../local.ts";
import type { ProviderRegistry, RunContext } from "../provider.ts";
import { readRaw } from "../reference/local-reference.ts";
import type {
	ReferenceAnalysis,
	ReferenceRequest,
	ReferenceResult,
} from "../reference/types.ts";

const CLI = join(import.meta.dir, "fake-reference-cli.ts");

export class FakeReferenceProvider
	extends LocalProvider
	implements ReferenceAnalysis
{
	readonly id = "fake-reference";
	readonly label = "Fake reference analysis (a 편집점 every second)";
	readonly capabilities = [CAPABILITIES.referenceAnalysis];

	protected command(files: ExchangeFiles): string[] {
		return ["bun", CLI, files.request, files.result];
	}

	async analyze(
		req: ReferenceRequest,
		ctx: RunContext,
	): Promise<ReferenceResult> {
		const raw = await this.exchange<Parameters<typeof readRaw>[0]>(
			"reference",
			{
				video: req.video,
				duration_s: req.duration_us / 1e6,
				transcript: req.transcript,
			},
			ctx,
		);
		return readRaw(raw, req.duration_us);
	}
}

export const FAKE_REFERENCE_MODEL = {
	id: "fake-reference-model",
	capability: CAPABILITIES.referenceAnalysis,
	served_by: "fake-reference",
	label: "Fake reference analysis",
	languages: ["auto", "ko", "en"],
	default_for: [],
	params: {},
};

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
): void {
	registry.register(new FakeReferenceProvider());
	catalog.add(FAKE_REFERENCE_MODEL);
}
