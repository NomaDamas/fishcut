// A fake of the four paid APIs (Typecast, ElevenLabs, OpenRouter, Gemini) on 127.0.0.1, for tests (#304): no real service
// is ever called. Each route checks the key the way the real one does (a wrong key is answered with 401 and an
// ECHO of the key it received, so a test can see that an error message never carries it), records what came in
// (without the key value) and answers with a short tone as WAV or PCM, or a 1x1 PNG. `mode` makes the next calls
// fail the way a real service can.
import { pcm16ToWav } from "../remote/wav.ts";

export type FakeApiMode =
	| "ok"
	| "credits"
	| "rate_limit"
	| "server_error"
	| "bad_json"
	/** Gemini only: the answer is `completed` but holds words and no image (a refusal). */
	| "text_only"
	/** Gemini only: the answer is `completed` and holds no content at all. */
	| "empty"
	/** Gemini only: the interaction ended with a status other than `completed`. */
	| "failed";

export interface FakeApiRequest {
	readonly path: string;
	readonly authorized: boolean;
	readonly body: { readonly [key: string]: unknown };
	readonly query: string;
	/** The `Api-Revision` header (Gemini). */
	readonly revision?: string | null;
}

const PNG_1X1 = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
	"base64",
);

function tone(rate: number, seconds: number): Uint8Array {
	const n = Math.round(rate * seconds);
	const pcm = Buffer.alloc(n * 2);
	for (let i = 0; i < n; i++)
		pcm.writeInt16LE(
			Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)),
			i * 2,
		);
	return pcm;
}

export interface FakeApi {
	readonly url: string;
	readonly requests: FakeApiRequest[];
	mode: FakeApiMode;
	stop(): void;
}

/** `keys`: the key each service accepts (by header). */
export function startFakeApi(keys: {
	readonly typecast?: string;
	readonly elevenlabs?: string;
	readonly openrouter?: string;
	readonly gemini?: string;
}): FakeApi {
	const requests: FakeApiRequest[] = [];
	const state = { mode: "ok" as FakeApiMode };
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req) {
			const url = new URL(req.url);
			const body = (await req.json().catch(() => ({}))) as {
				[key: string]: unknown;
			};
			let sent: string | null;
			let expected: string | undefined;
			if (url.pathname === "/v1/text-to-speech") {
				sent = req.headers.get("x-api-key");
				expected = keys.typecast;
			} else if (url.pathname.startsWith("/v1/text-to-speech/")) {
				sent = req.headers.get("xi-api-key");
				expected = keys.elevenlabs;
			} else if (url.pathname === "/api/v1/images") {
				sent = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
				expected = keys.openrouter;
			} else if (url.pathname === "/v1beta/interactions") {
				sent = req.headers.get("x-goog-api-key");
				expected = keys.gemini;
			} else return new Response("no such route", { status: 404 });
			const authorized = expected !== undefined && sent === expected;
			requests.push({
				path: url.pathname,
				authorized,
				body,
				query: url.search,
				revision: req.headers.get("api-revision"),
			});
			if (!authorized && url.pathname === "/v1beta/interactions")
				// Google answers a key it does not know with 400, and the words repeat what was sent
				return Response.json(
					{
						error: {
							code: 400,
							message: `API key not valid. Please pass a valid API key. (${sent})`,
							status: "INVALID_ARGUMENT",
						},
					},
					{ status: 400 },
				);
			if (!authorized)
				return new Response(`invalid key ${sent}`, { status: 401 });
			if (state.mode === "credits")
				return new Response(`no credits for ${sent}`, { status: 402 });
			if (state.mode === "rate_limit")
				return new Response("slow down", { status: 429 });
			if (state.mode === "server_error")
				return new Response(`boom ${sent}`, { status: 500 });
			if (url.pathname === "/v1/text-to-speech")
				return new Response(pcm16ToWav(tone(44100, 0.5), 44100), {
					headers: { "content-type": "audio/wav" },
				});
			if (url.pathname.startsWith("/v1/text-to-speech/"))
				return new Response(tone(24000, 0.5));
			if (state.mode === "bad_json") return new Response("not json");
			if (url.pathname === "/v1beta/interactions") {
				const output = (content: unknown[]) => ({
					id: "fake-interaction",
					object: "interaction",
					status: state.mode === "failed" ? "failed" : "completed",
					steps: [{ type: "model_output", content }],
				});
				if (state.mode === "failed") return Response.json(output([]));
				if (state.mode === "empty") return Response.json(output([]));
				if (state.mode === "text_only")
					return Response.json(
						output([
							{ type: "text", text: "I can't make that picture. (policy)" },
						]),
					);
				return Response.json(
					output([
						{ type: "text", text: "Here you go." },
						{ type: "image", data: PNG_1X1.toString("base64") },
					]),
				);
			}
			return Response.json({
				data: [{ b64_json: PNG_1X1.toString("base64") }],
			});
		},
	});
	return {
		url: `http://127.0.0.1:${server.port}`,
		requests,
		get mode() {
			return state.mode;
		},
		set mode(m: FakeApiMode) {
			state.mode = m;
		},
		stop: () => void server.stop(true),
	};
}
