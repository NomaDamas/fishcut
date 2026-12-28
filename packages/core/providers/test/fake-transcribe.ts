// Fake transcribing alignment provider for tests (#672): a real subprocess through the LocalProvider file contract,
// no model. It "hears" the words listed in the JSON file named by FISHCUT_FAKE_TRANSCRIPT ([{text, start_us,
// end_us}]), whatever file it is given, so a test can place silence, 군말 and repeated sentences exactly. Load into a
// daemon with FISHCUT_PROVIDER_MODULES=<this file>.
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import { type ExchangeFiles, LocalProvider } from "../local.ts";
import type { ProviderRegistry, RunContext } from "../provider.ts";
import type {
	Alignment,
	AlignmentRequest,
	AlignmentResult,
} from "../speech/types.ts";

const CLI = join(import.meta.dir, "fake-transcribe-cli.ts");

export class FakeTranscribeProvider extends LocalProvider implements Alignment {
	readonly id = "fake-transcribe";
	readonly label = "Fake transcription (words from a file)";
	readonly capabilities = [CAPABILITIES.alignment];

	protected command(files: ExchangeFiles): string[] {
		return ["bun", CLI, files.request, files.result];
	}

	async align(
		req: AlignmentRequest,
		ctx: RunContext,
	): Promise<AlignmentResult> {
		return this.exchange<AlignmentResult>(
			"transcribe",
			{ audio: req.audio, language: req.language },
			ctx,
		);
	}
}

export const FAKE_TRANSCRIBE_MODEL = {
	id: "fake-transcribe-model",
	capability: CAPABILITIES.alignment,
	served_by: "fake-transcribe",
	label: "Fake transcription model",
	languages: ["ko", "en"],
	default_for: [],
	params: {},
};

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
): void {
	registry.register(new FakeTranscribeProvider());
	catalog.add(FAKE_TRANSCRIBE_MODEL);
}
