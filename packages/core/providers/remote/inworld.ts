// Inworld text-to-speech (capability text_to_speech). POST {base}/tts/v1/voice with `Authorization: Basic <key>` (the
// key is the Base64 credential the portal shows, used as is), body {text, voiceId, modelId, language, audioConfig:
// {audioEncoding: "LINEAR16"}}; the answer is JSON with `audioContent`, Base64 of a WAV file. Voice list:
// GET {base}/voices/v1/voices?filter=lang_code="ko" (pages by `nextPageToken`). Voice sample (미리듣기):
// GET {base}/tts/v1/voice:preview?voice_id=&model_id=, JSON with `audioContent` (Base64 MP3), which the service does
// not bill and asks callers to cache (VoicePreviewService does). Shapes from https://docs.inworld.ai (2026-11); not yet
// run against the live service (a real paid call waits for the person's request, a key-bearing read waits for a key).
import { catalogModel, object, rows } from "../discovery-metadata.ts";
import type { DiscoveryContext, DiscoveryResult } from "../discovery-types.ts";
import { answerJson } from "../external.ts";
import { ProviderError, type RunContext } from "../provider.ts";
import type { SynthesisRequest } from "../speech/types.ts";
import { voiceOption } from "./discovery.ts";
import { RemoteTts } from "./tts.ts";

const BCP_47: { readonly [language: string]: string } = {
	ko: "ko-KR",
	en: "en-US",
};
/** The voice list is the Korean voices (the one filter the service takes: a bare language prefix matches). */
export const INWORLD_LIST_FILTER = 'lang_code="ko"';
const PAGE_SIZE = 200;
const MAX_PAGES = 10;
const PREVIEW_PATH = "/tts/v1/voice:preview";

export class InworldProvider extends RemoteTts {
	readonly id = "inworld";
	readonly label = "Inworld";
	readonly description = "Inworld의 유료 서비스로 읽어 줍니다.";
	readonly keyName = "INWORLD_API_KEY";
	protected override readonly defaultBaseUrl = "https://api.inworld.ai";
	protected readonly maxChars = 2000;
	override readonly hasVoicePreviews = true;
	// a Base64 MP3 inside JSON is a third larger than the MP3 (PREVIEW_MAX_BYTES bounds the MP3)
	protected override readonly previewReadLimit = Math.ceil(
		((5 * 1024 * 1024) / 3) * 4 + 4096,
	);
	// the sample is the service's own call, not a public file: only its API host and path, and the key goes with it
	protected override previewAddressAllowed(url: URL): boolean {
		return url.hostname === "api.inworld.ai" && url.pathname === PREVIEW_PATH;
	}
	protected override previewHeaders(): { readonly [name: string]: string } {
		const key = this.readKey(this.keyName);
		return key ? { Authorization: `Basic ${key}` } : {};
	}
	protected override previewAudio(answer: Uint8Array): Uint8Array {
		let content: unknown;
		try {
			content = object(
				JSON.parse(Buffer.from(answer).toString("utf8")),
			).audioContent;
		} catch {
			content = undefined;
		}
		if (typeof content !== "string" || !content)
			throw new ProviderError("bad_preview", "미리듣기 응답이 소리가 아닙니다");
		return Buffer.from(content, "base64");
	}

	override async discover(ctx: DiscoveryContext): Promise<DiscoveryResult> {
		const base = ctx.models[0];
		if (!base) return super.discover(ctx);
		const previewModel = String(base.params.api_model);
		const metadata = this.metadataSession(
			ctx.signal,
			"Authorization",
			"Basic ",
		);
		const voices: Record<string, unknown>[] = [];
		let next = "";
		let complete = true;
		const seen = new Set<string>();
		for (let page = 0; page < MAX_PAGES; page++) {
			const result = object(
				await metadata(
					`/voices/v1/voices?pageSize=${PAGE_SIZE}&filter=${encodeURIComponent(INWORLD_LIST_FILTER)}${next ? `&pageToken=${encodeURIComponent(next)}` : ""}`,
				),
			);
			voices.push(...rows(result.voices));
			const token =
				typeof result.nextPageToken === "string" ? result.nextPageToken : "";
			if (!token) break;
			if (seen.has(token))
				throw new ProviderError(
					"incomplete_metadata",
					"목소리 목록의 다음 페이지를 완료하지 못했습니다",
				);
			seen.add(token);
			next = token;
			if (page === MAX_PAGES - 1) complete = false;
		}
		// the same voice can repeat across offset pages: the voice id is the key
		const byId = new Map<string, Record<string, unknown>>();
		for (const v of voices) {
			if (typeof v.voiceId !== "string" || !v.voiceId) continue;
			if (byId.has(v.voiceId)) continue;
			const code =
				typeof v.languageCode === "string"
					? (v.languageCode.split(/[-_]/)[0] ?? "").toLowerCase()
					: "";
			byId.set(v.voiceId, {
				...v,
				...(code ? { languages: [code] } : {}),
				preview_url: `${this.baseUrl}${PREVIEW_PATH}?voice_id=${encodeURIComponent(v.voiceId)}&model_id=${encodeURIComponent(previewModel)}`,
			});
		}
		const option = voiceOption(
			[...byId.values()],
			"voiceId",
			"displayName",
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
			models: ctx.models.map((m) => ({
				...catalogModel(m),
				source: "live" as const,
				options: [option],
			})),
		};
	}

	protected async speak(
		text: string,
		voiceId: string,
		req: SynthesisRequest,
		ctx: RunContext,
	): Promise<Uint8Array> {
		const model = this.apiModel(req);
		const language = BCP_47[req.language];
		if (!language)
			throw new ProviderError(
				"unsupported_language",
				`${this.id} has no language code for ${req.language}`,
			);
		const res = await this.send("/tts/v1/voice", ctx, (key) => ({
			headers: {
				"content-type": "application/json",
				Authorization: `Basic ${key}`,
			},
			body: JSON.stringify({
				text,
				voiceId,
				modelId: model,
				language,
				audioConfig: { audioEncoding: "LINEAR16" },
			}),
		}));
		const content = object(
			await answerJson(res, "bad_response", {
				bad: `${this.id}: the answer is not JSON`,
				lost: `${this.id}: the connection ended before the whole answer arrived`,
			}),
		).audioContent;
		if (typeof content !== "string" || !content)
			throw new ProviderError(
				"bad_response",
				`${this.id}: the answer has no audioContent`,
			);
		const wav = Buffer.from(content, "base64");
		// LINEAR16 comes with its WAV header; anything else would not play
		if (wav.length < 44 || wav.toString("latin1", 0, 4) !== "RIFF")
			throw new ProviderError(
				"bad_response",
				`${this.id}: the answer is not a WAV file`,
			);
		return wav;
	}
}
