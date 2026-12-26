import { ApiError, apiError, badParams, badRequest } from "../errors.ts";
import type { VoiceStoreService } from "./voice-store.ts";
import { MAX_VOICE_BYTES } from "./voice-store.ts";

/** Multipart headers and the editable reference text need a little space above the audio file limit. */
export const MAX_VOICE_REQUEST_BYTES = MAX_VOICE_BYTES + 2 * 1024 * 1024;

async function boundedFormData(req: Request): Promise<FormData> {
	const declared = Number(req.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > MAX_VOICE_REQUEST_BYTES)
		throw apiError(413, "voice_too_large", "음성 등록 요청이 너무 큽니다");
	if (!req.body) return new FormData();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	for await (const chunk of req.body) {
		bytes += chunk.byteLength;
		if (bytes > MAX_VOICE_REQUEST_BYTES)
			throw apiError(413, "voice_too_large", "음성 등록 요청이 너무 큽니다");
		chunks.push(chunk);
	}
	const body = new Uint8Array(bytes);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	const headers = new Headers(req.headers);
	headers.delete("content-length");
	return new Request(req.url, {
		method: req.method,
		headers,
		body,
	}).formData();
}

/** `POST /api/voices` accepts the short local microphone recording as multipart form data. */
export async function voiceRoute(
	req: Request,
	service: VoiceStoreService,
): Promise<Response | undefined> {
	const url = new URL(req.url);
	if (url.pathname !== "/api/voices") return undefined;
	if (req.method !== "POST") return undefined;
	let form: FormData;
	try {
		form = await boundedFormData(req);
	} catch (error) {
		if (error instanceof ApiError) throw error;
		throw badRequest("음성 등록 요청을 읽을 수 없습니다");
	}
	const audio = form.get("audio");
	const name = form.get("name");
	const language = form.get("language");
	const text = form.get("text");
	if (!(audio instanceof File)) throw badParams("녹음 파일이 필요합니다");
	if (
		typeof name !== "string" ||
		typeof language !== "string" ||
		typeof text !== "string"
	)
		throw badParams("목소리 이름, 언어, 전사문이 필요합니다");
	if (audio.size > MAX_VOICE_BYTES)
		throw apiError(
			413,
			"voice_too_large",
			"녹음 파일은 50MB 이하로 등록하세요",
		);
	const voice = await service.register({
		name,
		language,
		text,
		audio: new Uint8Array(await audio.arrayBuffer()),
	});
	return Response.json({ ok: true, voice });
}
