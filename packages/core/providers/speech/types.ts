// Speech capabilities. Plain fields in, files and plain JSON out; no video document anywhere.
import type { Json } from "../../kernel/index.ts";
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

/** "preset": a voice built into the model; "clone": a registered reference voice; "design": an instruction. */
export type VoiceMode = "preset" | "clone" | "design";

export interface Voice {
	readonly mode: VoiceMode;
	/** Preset or registered voice name (not used for "design"). */
	readonly name?: string;
	/** Speaking instruction (preset or design). */
	readonly instruct?: string;
}

export interface SpeechLine {
	/** Caller's key for the line (the script line id); returned unchanged. */
	readonly key: string;
	/** Text to speak, already in its spoken form (readings applied). */
	readonly text: string;
	/** Absolute path of the wav file to write. */
	readonly out: string;
	/** Estimated syllables of `text`; only sent with `SynthesisRequest.rate` (the model speed follows the rate). */
	readonly syllables?: number;
}

/**
 * Another take of the same text (#829): the same input gives the same clip, so a different reading needs a
 * different sampling value. Each provider takes the field it has (Qwen3-TTS: temperature; Supertonic: seed)
 * and refuses the other.
 */
export interface Sampling {
	readonly temperature?: number;
	readonly seed?: number;
}

export interface SynthesisRequest {
	readonly model: ModelEntry;
	readonly voice: Voice;
	readonly language: string;
	readonly lines: readonly SpeechLine[];
	readonly sampling?: Sampling;
	/** Target syllables per second, for models whose `params.speed` is "rate" (Supertonic, #1075). */
	readonly rate?: number;
}

export interface SynthesisResult {
	/** One per requested line, in order; `path` is the line's `out` once written. */
	readonly lines: readonly { readonly key: string; readonly path: string }[];
}

export interface SynthesisContext extends RunContext {
	/** Report a finished clip after closing it, so a later failure cannot discard a successful paid call. */
	readonly clipReady?: (clip: SynthesisResult["lines"][number]) => void;
}

/** Capability "text_to_speech": one raw clip per line. Trimming and tempo fitting are not the provider's job. */
export interface TextToSpeech {
	synthesize(
		req: SynthesisRequest,
		ctx: SynthesisContext,
	): Promise<SynthesisResult>;
}

export interface AlignmentRequest {
	readonly model: ModelEntry;
	/** Absolute path of the audio to transcribe and align. */
	readonly audio: string;
	readonly language: string;
	/** What should have been said, for providers that force-align; transcribing providers may ignore it. */
	readonly expected_text?: string;
}

/** One recognized word with its time inside the audio file. */
export interface HeardWord {
	readonly text: string;
	readonly start_us: number;
	readonly end_us: number;
}

export interface AlignmentResult {
	readonly words: readonly HeardWord[];
	/** Provider facts worth keeping (command, model, language). */
	readonly info?: { readonly [key: string]: Json };
}

/** Capability "alignment": recognized words with times. Mapping them onto script words is the adapter's job. */
export interface Alignment {
	align(req: AlignmentRequest, ctx: RunContext): Promise<AlignmentResult>;
}
