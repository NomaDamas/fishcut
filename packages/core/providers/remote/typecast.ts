// Typecast text-to-speech (capability text_to_speech). POST {base}/v1/text-to-speech with the key in `X-API-KEY`,
// body {voice_id, text, model, language (ISO 639-3), output: {audio_format: "wav"}}; the answer is WAV bytes
// (16-bit mono, 44.1 kHz). Request shape from https://typecast.ai/docs (2026-11); not yet run against the live
// service (a real paid call waits for the person's request).
import { catalogModel, object, rows } from "../discovery-metadata.ts";
import type { DiscoveryContext, DiscoveryResult } from "../discovery-types.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import type { SynthesisRequest } from "../speech/types.ts";
import { voiceOption } from "./discovery.ts";
import { RemoteTts } from "./tts.ts";

const ISO_639_3: { readonly [language: string]: string } = {
	ko: "kor",
	en: "eng",
};

export class TypecastProvider extends RemoteTts {
	readonly id = "typecast";
	readonly label = "Typecast";
	readonly description = "Typecast의 유료 서비스로 읽어 줍니다.";
	readonly keyName = "TYPECAST_API_KEY";
	protected override readonly defaultBaseUrl = "https://api.typecast.ai";
	protected readonly maxChars = 2000;
	override readonly hasVoicePreviews = true;
	// samples sit on the service's own static host (`static2.typecast.ai`, checked 2026-11, no key needed)
	protected override previewAddressAllowed(url: URL): boolean {
		return (
			url.hostname === "typecast.ai" || url.hostname.endsWith(".typecast.ai")
		);
	}

	override async discover(ctx: DiscoveryContext): Promise<DiscoveryResult> {
		const models = [];
		// Explicit catalog policy, not lexicographic version guessing. Old models remain executable.
		for (const model of ctx.models.filter(
			(m) => m.params.discovery_latest === true,
		)) {
			const result = await this.metadata(
				`/v3/voices?model=${encodeURIComponent(String(model.params.api_model))}`,
				ctx.signal,
				"X-API-KEY",
			);
			const voices = rows(result).filter((v) =>
				rows(v.models).some((m) => m.version === model.params.api_model),
			);
			const option = voiceOption(
				voices.map((v) => {
					const names = object(v.voice_name);
					return {
						...v,
						voice_name: [names.kor, names.eng]
							.filter((n) => typeof n === "string" && n.trim())
							.join(" / "),
					};
				}),
				"voice_id",
				"voice_name",
				(u) => this.previewAddress(u) !== undefined,
			);
			models.push({
				...catalogModel(model),
				source: "live" as const,
				options: [option],
			});
		}
		return {
			connection: "connected",
			tools: "unknown",
			source: "live",
			models,
		};
	}

	protected async speak(
		text: string,
		voiceId: string,
		req: SynthesisRequest,
		ctx: RunContext,
	): Promise<Uint8Array> {
		const model = this.apiModel(req);
		const language = ISO_639_3[req.language];
		if (!language)
			throw new ProviderError(
				"unsupported_language",
				`${this.id} has no language code for ${req.language}`,
			);
		const res = await this.send("/v1/text-to-speech", ctx, (key) => ({
			headers: { "content-type": "application/json", "X-API-KEY": key },
			body: JSON.stringify({
				voice_id: voiceId,
				text,
				model,
				language,
				output: { audio_format: "wav" },
			}),
		}));
		return new Uint8Array(await res.arrayBuffer());
	}
}
