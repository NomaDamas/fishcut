import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import {
	MAX_VOICE_REQUEST_BYTES,
	voiceRoute,
} from "../src/speech/voice-routes.ts";
import { VoiceStoreService } from "../src/speech/voice-store.ts";

test("voice registration requires an uploaded recording", async () => {
	const data = mkdtempSync("/tmp/fc-voice-route.");
	try {
		await expect(
			voiceRoute(
				new Request("http://localhost/api/voices", {
					method: "POST",
					body: new FormData(),
				}),
				new VoiceStoreService(data),
			),
		).rejects.toMatchObject({
			status: 400,
			body: { code: "bad_params" },
		});
	} finally {
		rmSync(data, { recursive: true, force: true });
	}
});

test("voice registration refuses an oversized request before multipart parsing", async () => {
	const data = mkdtempSync("/tmp/fc-voice-route.");
	try {
		await expect(
			voiceRoute(
				new Request("http://localhost/api/voices", {
					method: "POST",
					headers: {
						"content-length": String(MAX_VOICE_REQUEST_BYTES + 1),
					},
				}),
				new VoiceStoreService(data),
			),
		).rejects.toMatchObject({
			status: 413,
			body: { code: "voice_too_large" },
		});
	} finally {
		rmSync(data, { recursive: true, force: true });
	}
});

test("voice registration caps a chunked request while reading it", async () => {
	const data = mkdtempSync("/tmp/fc-voice-route.");
	let sent = 0;
	const chunk = new Uint8Array(1024 * 1024);
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (sent > MAX_VOICE_REQUEST_BYTES) {
				controller.close();
				return;
			}
			sent += chunk.byteLength;
			controller.enqueue(chunk);
		},
	});
	try {
		await expect(
			voiceRoute(
				new Request("http://localhost/api/voices", {
					method: "POST",
					headers: {
						"content-type": "multipart/form-data; boundary=x",
					},
					body,
					duplex: "half",
				} as unknown as RequestInit),
				new VoiceStoreService(data),
			),
		).rejects.toMatchObject({
			status: 413,
			body: { code: "voice_too_large" },
		});
	} finally {
		rmSync(data, { recursive: true, force: true });
	}
});
