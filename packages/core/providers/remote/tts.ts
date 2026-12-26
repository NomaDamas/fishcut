// What the two TTS services share (Typecast, ElevenLabs): one request per line, one wav file per line, a voice
// that is a service voice id (a preset, never a clone or design voice), progress per line, and a key that never
// leaves the request. Trimming, tempo fitting and alignment stay local (speech/pipeline.ts); a line already
// synthesized with the same provider, model, voice, language and text is read from the clip cache, not billed again.
import { writeFileSync } from "node:fs";
import { ApiProvider } from "../api.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import type {
	SynthesisContext,
	SynthesisRequest,
	SynthesisResult,
	TextToSpeech,
} from "../speech/types.ts";

export abstract class RemoteTts extends ApiProvider implements TextToSpeech {
	readonly capabilities = [CAPABILITIES.textToSpeech];
	readonly paid = true;
	/** Longest text of one request, characters. */
	protected abstract readonly maxChars: number;
	/** The wav bytes of one line. */
	protected abstract speak(
		text: string,
		voiceId: string,
		req: SynthesisRequest,
		ctx: RunContext,
	): Promise<Uint8Array>;

	async synthesize(
		req: SynthesisRequest,
		ctx: SynthesisContext,
	): Promise<SynthesisResult> {
		if (req.voice.mode !== "preset" || !req.voice.name)
			throw new ProviderError(
				"unsupported_voice_mode",
				`${this.id} speaks with a service voice id (voice_mode preset); a clone or design voice is a local model's`,
			);
		for (const line of req.lines)
			if (line.text.length === 0 || line.text.length > this.maxChars)
				throw new ProviderError(
					"bad_request",
					`${this.id}: line "${line.key}" has ${line.text.length} characters; a request takes 1..${this.maxChars}`,
				);
		const done: { key: string; path: string }[] = [];
		for (const [i, line] of req.lines.entries()) {
			if (ctx.signal?.aborted)
				throw new ProviderError("canceled", `${this.id}: canceled`);
			ctx.progress?.(i / req.lines.length, `${this.id} line ${i + 1}`);
			const wav = await this.speak(line.text, req.voice.name, req, ctx);
			writeFileSync(line.out, wav);
			const clip = { key: line.key, path: line.out };
			ctx.clipReady?.(clip);
			done.push(clip);
		}
		ctx.progress?.(1);
		return { lines: done };
	}
}
