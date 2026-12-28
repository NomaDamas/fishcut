// Fake local speech providers for tests: real subprocesses through the LocalProvider file contract, no models.
// TTS writes a tone per line (leading silence, a weak first sound, trailing silence); alignment spreads the
// expected words evenly over the whole file, so the first word starts inside the leading silence (#748).
// Load into a daemon with FISHCUT_PROVIDER_MODULES=<this file>.
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import { type ExchangeFiles, LocalProvider } from "../local.ts";
import type { ProviderRegistry, RunContext } from "../provider.ts";
import type {
	Alignment,
	AlignmentRequest,
	AlignmentResult,
	SynthesisRequest,
	SynthesisResult,
	TextToSpeech,
} from "../speech/types.ts";

const CLI = join(import.meta.dir, "fake-speech-cli.ts");

export class FakeTtsProvider extends LocalProvider implements TextToSpeech {
	readonly id = "fake-tts";
	readonly label = "Fake TTS (tones)";
	readonly capabilities = [CAPABILITIES.textToSpeech];
	calls = 0;

	protected command(files: ExchangeFiles): string[] {
		return ["bun", CLI, "tts", files.request, files.result];
	}

	async synthesize(
		req: SynthesisRequest,
		ctx: RunContext,
	): Promise<SynthesisResult> {
		this.calls++;
		return this.exchange<SynthesisResult>(
			"tts",
			{ language: req.language, lines: req.lines },
			ctx,
		);
	}
}

export class FakeAlignProvider extends LocalProvider implements Alignment {
	readonly id = "fake-align";
	readonly label = "Fake alignment (even spread)";
	readonly capabilities = [CAPABILITIES.alignment];

	protected command(files: ExchangeFiles): string[] {
		return ["bun", CLI, "align", files.request, files.result];
	}

	async align(
		req: AlignmentRequest,
		ctx: RunContext,
	): Promise<AlignmentResult> {
		return this.exchange<AlignmentResult>(
			"align",
			{ audio: req.audio, text: req.expected_text ?? "" },
			ctx,
		);
	}
}

export const FAKE_TTS_MODEL = {
	id: "fake-tts-model",
	capability: CAPABILITIES.textToSpeech,
	served_by: "fake-tts",
	label: "Fake TTS model",
	languages: ["ko", "en"],
	default_for: [],
	params: { voice_mode: "preset" },
	// no default voice: the screen preselects the first one
	voices: [
		{ id: "x", label: "x: 시험 목소리" },
		{ id: "y", label: "y: 다른 시험 목소리" },
	],
};

export const FAKE_ALIGN_MODEL = {
	id: "fake-align-model",
	capability: CAPABILITIES.alignment,
	served_by: "fake-align",
	label: "Fake alignment model",
	languages: ["ko", "en"],
	default_for: [],
	params: {},
};

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
): void {
	registry.register(new FakeTtsProvider()).register(new FakeAlignProvider());
	catalog.add(FAKE_TTS_MODEL).add(FAKE_ALIGN_MODEL);
}
