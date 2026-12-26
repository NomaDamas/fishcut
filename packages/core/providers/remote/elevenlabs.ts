// ElevenLabs text-to-speech (capability text_to_speech). POST {base}/v1/text-to-speech/{voice_id}?output_format=pcm_24000
// with the key in `xi-api-key`, body {text, model_id, language_code (ISO 639-1)}; the answer is raw 16-bit mono PCM at
// 24 kHz, which is wrapped into a WAV file here. Request shape from https://elevenlabs.io/docs (2026-11); not yet run
// against the live service (a real paid call waits for the person's request).
import { identifier, object, rows } from "../discovery-metadata.ts";
import type { DiscoveryContext, DiscoveryResult } from "../discovery-types.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import type { SynthesisRequest } from "../speech/types.ts";
import { remoteModel, voiceOption } from "./discovery.ts";
import { RemoteTts } from "./tts.ts";
import { pcm16ToWav } from "./wav.ts";

const SAMPLE_RATE = 24_000;

export class ElevenLabsProvider extends RemoteTts {
	readonly id = "elevenlabs";
	readonly label = "ElevenLabs";
	readonly description = "ElevenLabs의 유료 서비스로 읽어 줍니다.";
	readonly keyName = "ELEVENLABS_API_KEY";
	protected override readonly defaultBaseUrl = "https://api.elevenlabs.io";
	protected readonly maxChars = 5000;
	override readonly hasVoicePreviews = true;
	// samples sit in the service's public Google Cloud bucket (`eleven-public-*`) or on its own hosts; no key needed (checked 2026-11)
	protected override previewAddressAllowed(url: URL): boolean {
		return (
			(url.hostname === "storage.googleapis.com" &&
				url.pathname.startsWith("/eleven-")) ||
			url.hostname === "elevenlabs.io" ||
			url.hostname.endsWith(".elevenlabs.io")
		);
	}

	override async discover(ctx: DiscoveryContext): Promise<DiscoveryResult> {
		const base = ctx.models[0];
		if (!base) return super.discover(ctx);
		const metadata = this.metadataSession(ctx.signal, "xi-api-key");
		const models = rows(await metadata("/v1/models"));
		const voices: Record<string, unknown>[] = [];
		let next: string | undefined;
		let complete = true;
		const seen = new Set<string>();
		for (let page = 0; page < 20; page++) {
			const result = object(
				await metadata(
					`/v2/voices?page_size=100${next ? `&next_page_token=${encodeURIComponent(next)}` : ""}`,
				),
			);
			voices.push(...rows(result.voices));
			if (typeof result.has_more !== "boolean")
				throw new ProviderError(
					"bad_metadata",
					"목소리 목록의 페이지 정보가 없습니다",
				);
			if (!result.has_more) break;
			next = identifier(result.next_page_token);
			if (seen.has(next))
				throw new ProviderError(
					"incomplete_metadata",
					"목소리 목록의 다음 페이지를 완료하지 못했습니다",
				);
			seen.add(next);
			if (page === 19) complete = false;
		}
		const voice = voiceOption(
			voices,
			"voice_id",
			"name",
			(u) => this.previewAddress(u) !== undefined,
		);
		return {
			connection: "connected",
			complete,
			...(complete
				? {}
				: { next_cursor: next, note: "목소리 목록이 길어 일부만 표시합니다" }),
			tools: "unknown",
			source: "live",
			models: models.map((m) => {
				const langs = Array.isArray(m.languages)
					? rows(m.languages).map((l) => identifier(l.language_id))
					: base.languages;
				const got = remoteModel(
					base,
					m.model_id,
					m.name,
					[voice],
					langs,
					ctx.models,
				);
				return m.can_do_text_to_speech === true
					? got
					: {
							...got,
							supported: false,
							entry: undefined,
							reason:
								"이 모델은 현재 Fishcut TTS 호출 방식과 호환되지 않습니다",
						};
			}),
		};
	}

	protected async speak(
		text: string,
		voiceId: string,
		req: SynthesisRequest,
		ctx: RunContext,
	): Promise<Uint8Array> {
		const model = this.apiModel(req);
		if (!/^[A-Za-z0-9_-]{1,64}$/.test(voiceId))
			throw new ProviderError(
				"bad_request",
				`${this.id}: "${voiceId}" is not a voice id`,
			);
		const res = await this.send(
			`/v1/text-to-speech/${voiceId}?output_format=pcm_${SAMPLE_RATE}`,
			ctx,
			(key) => ({
				headers: { "content-type": "application/json", "xi-api-key": key },
				body: JSON.stringify({
					text,
					model_id: model,
					language_code: req.language,
				}),
			}),
		);
		return pcm16ToWav(new Uint8Array(await res.arrayBuffer()), SAMPLE_RATE);
	}
}
