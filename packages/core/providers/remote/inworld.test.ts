// Inworld (#1276) against a fake service on 127.0.0.1: the Korean voice list, the free sample (Base64 MP3 in JSON, the key
// goes with the request), and a line of speech. No real service, no real key.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelCatalog } from "../catalog.ts";
import type { ProviderError } from "../provider.ts";
import { INWORLD_LIST_FILTER, InworldProvider } from "./inworld.ts";

const KEY = "test-inworld-key";
const mp3 = Buffer.from([
	0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
]);
const wav = Buffer.concat([
	Buffer.from("RIFF"),
	Buffer.alloc(4),
	Buffer.from("WAVE"),
	Buffer.alloc(40),
]);
interface Seen {
	path: string;
	query: URLSearchParams;
	auth: string | null;
	body?: Record<string, unknown>;
}
const seen: Seen[] = [];
let mode: "ok" | "html" | "huge" = "ok";
let server: ReturnType<typeof Bun.serve>;
let dir: string;
const voice = (id: string, extra: object = {}) => ({
	voiceId: id,
	displayName: `${id} name`,
	source: "SYSTEM",
	languageCode: "ko-KR",
	langCode: "KO_KR",
	...extra,
});

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "v2-inworld."));
	server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req) {
			const url = new URL(req.url);
			const auth = req.headers.get("authorization");
			const body =
				req.method === "POST"
					? ((await req.json().catch(() => ({}))) as Record<string, unknown>)
					: undefined;
			seen.push({ path: url.pathname, query: url.searchParams, auth, body });
			if (auth !== `Basic ${KEY}`)
				return new Response(`bad key ${auth}`, { status: 401 });
			if (url.pathname === "/voices/v1/voices") {
				const token = url.searchParams.get("pageToken");
				return Response.json(
					token
						? { voices: [voice("Hana"), voice("Dup")] }
						: {
								voices: [
									voice("Dup"),
									voice("Minsu", { languageCode: "ko-KR" }),
								],
								nextPageToken: "page-2",
							},
				);
			}
			if (url.pathname === "/tts/v1/voice:preview") {
				if (url.searchParams.get("voice_id") === "Nobody")
					return Response.json(
						{ code: 5, message: "not found" },
						{ status: 404 },
					);
				if (mode === "html")
					return Response.json({
						audioContent: Buffer.from("<html>no</html>!!").toString("base64"),
					});
				if (mode === "huge")
					return Response.json({
						audioContent: Buffer.alloc(6 * 1024 * 1024, 0xff).toString(
							"base64",
						),
					});
				return Response.json({ audioContent: mp3.toString("base64") });
			}
			if (url.pathname === "/tts/v1/voice")
				return Response.json({ audioContent: wav.toString("base64") });
			return new Response("no", { status: 404 });
		},
	});
});
afterAll(() => {
	server.stop(true);
	rmSync(dir, { recursive: true, force: true });
});
const provider = (key = KEY) =>
	new InworldProvider({
		keys: () => key || undefined,
		baseUrl: `http://127.0.0.1:${server.port}`,
	});
const models = () =>
	ModelCatalog.shipped()
		.list()
		.filter((m) => m.served_by === "inworld");
const discover = (p: InworldProvider) =>
	p.discover({
		models: models(),
		config: { model_paths: {} },
		signal: AbortSignal.timeout(2000),
	});
const fail = async (p: Promise<unknown>): Promise<ProviderError> => {
	try {
		await p;
	} catch (e) {
		return e as ProviderError;
	}
	throw new Error("expected a failure");
};

describe("Inworld", () => {
	test("the Korean list: filter, key header, pages, repeats dropped, samples flagged", async () => {
		seen.length = 0;
		const result = await discover(provider());
		const lists = seen.filter((s) => s.path === "/voices/v1/voices");
		expect(lists).toHaveLength(2);
		expect(lists[0]?.query.get("filter")).toBe(INWORLD_LIST_FILTER);
		expect(lists[1]?.query.get("pageToken")).toBe("page-2");
		expect(result.complete).toBe(true);
		expect(result.models.map((m) => m.id)).toEqual(models().map((m) => m.id));
		const values = result.models[0]?.options[0]?.values ?? [];
		expect(values.map((v) => v.id)).toEqual(["Dup", "Minsu", "Hana"]);
		expect(values[0]?.label).toBe("Dup name");
		expect(values[0]?.languages).toEqual(["ko"]);
		expect(values[0]?.preview_url).toContain(
			"/tts/v1/voice:preview?voice_id=Dup",
		);
		expect(values[0]?.preview_url).toContain("model_id=inworld-tts-2");
		// no synthesis path is touched
		expect(seen.some((s) => s.path === "/tts/v1/voice")).toBe(false);
	});

	test("a wrong key is rejected without echoing it", async () => {
		const e = await fail(discover(provider("test-wrong-key")));
		expect(e.code).toBe("key_rejected");
		expect(e.message).not.toContain("test-wrong-key");
	});

	test("the sample: key goes with it, Base64 MP3 becomes audio, errors are told apart", async () => {
		const p = provider();
		const result = await discover(p);
		const address = result.models[0]?.options[0]?.values?.find(
			(v) => v.id === "Hana",
		)?.preview_url as string;
		seen.length = 0;
		const got = await p.fetchVoicePreview(address, AbortSignal.timeout(2000));
		expect(got.type).toBe("audio/mpeg");
		expect([...got.bytes]).toEqual([...mp3]);
		expect(seen).toHaveLength(1);
		expect(seen[0]?.auth).toBe(`Basic ${KEY}`);

		const gone = await fail(
			p.fetchVoicePreview(
				address.replace("voice_id=Hana", "voice_id=Nobody"),
				AbortSignal.timeout(2000),
			),
		);
		expect(gone.code).toBe("preview_gone");

		mode = "html";
		expect(
			(await fail(p.fetchVoicePreview(address, AbortSignal.timeout(2000))))
				.code,
		).toBe("bad_preview");
		mode = "huge";
		expect(
			(await fail(p.fetchVoicePreview(address, AbortSignal.timeout(2000))))
				.code,
		).toBe("bad_preview");
		mode = "ok";
		// a key that is not there sends no header and the service refuses
		expect(
			(
				await fail(
					provider("").fetchVoicePreview(address, AbortSignal.timeout(2000)),
				)
			).code,
		).toBe("unreachable");
	});

	test("with the real base, only api.inworld.ai's preview path gets the key", () => {
		const p = new InworldProvider({ keys: () => KEY });
		const ok =
			"https://api.inworld.ai/tts/v1/voice:preview?voice_id=A&model_id=inworld-tts-2";
		expect(p.previewAddress(ok)).toBe(ok);
		for (const bad of [
			"https://api.inworld.ai/tts/v1/voice",
			"https://api.inworld.ai/voices/v1/voices",
			"https://evil.example/tts/v1/voice:preview?voice_id=A",
			"http://api.inworld.ai/tts/v1/voice:preview?voice_id=A",
			"https://127.0.0.1/tts/v1/voice:preview?voice_id=A",
			Object.assign(
				new URL("https://api.inworld.ai/tts/v1/voice:preview?voice_id=A"),
				{ username: "fixture", password: "sample" },
			).href,
		])
			expect(p.previewAddress(bad)).toBeUndefined();
	});

	test("synthesis is a paid call: refused without the allowance, otherwise a WAV line", async () => {
		const p = provider();
		const m = models()[0];
		if (!m) throw new Error("no inworld model");
		const out = join(dir, "line.wav");
		const req = {
			model: m,
			language: "ko",
			voice: { mode: "preset" as const, name: "Hana" },
			lines: [{ key: "a", text: "안녕하세요", out }],
		};
		seen.length = 0;
		expect(
			(await fail(p.synthesize(req, { workDir: dir, allowPaid: false }))).code,
		).toBe("paid_call_not_allowed");
		expect(seen).toHaveLength(0);
		await p.synthesize(req, { workDir: dir, allowPaid: true });
		expect(readFileSync(out).subarray(0, 4).toString()).toBe("RIFF");
		expect(seen[0]?.auth).toBe(`Basic ${KEY}`);
		expect(seen[0]?.body).toMatchObject({
			voiceId: "Hana",
			modelId: "inworld-tts-2",
			language: "ko-KR",
			audioConfig: { audioEncoding: "LINEAR16" },
		});
	});
});
