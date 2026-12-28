// The API providers (#304) against the fake API server (test/fake-api-server.ts): no real service, no real key.
// Typecast and ElevenLabs speak lines into wav files, OpenRouter makes an image; a missing key, a call the job did
// not allow and every kind of failure are refused or told apart; and no code path prints a key value.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiProvider } from "../api.ts";
import { ModelCatalog } from "../catalog.ts";
import {
	createKeyReader,
	keySource,
	keyStatuses,
	scrubSecrets,
} from "../keys.ts";
import { listModels } from "../listing.ts";
import type { ProviderError, RunContext } from "../provider.ts";
import { createDefaultProviders } from "../setup.ts";
import { type FakeApi, startFakeApi } from "../test/fake-api-server.ts";
import { ElevenLabsProvider } from "./elevenlabs.ts";
import { GeminiImageProvider } from "./gemini.ts";
import { OpenRouterProvider } from "./openrouter.ts";
import { TypecastProvider } from "./typecast.ts";

const KEYS = {
	typecast: "tc-FAKE-key-0001",
	elevenlabs: "el-FAKE-key-0002",
	openrouter: "or-FAKE-key-0003",
	gemini: "gm-FAKE-key-0004",
};
const ALL_SECRETS = Object.values(KEYS);

let api: FakeApi;
let dir: string;
// no test reads the real keychain: the service name is one nothing uses
process.env.FISHCUT_KEYCHAIN_SERVICE = "fishcut-test-nothing-here";

beforeAll(() => {
	api = startFakeApi(KEYS);
	dir = mkdtempSync(join(tmpdir(), "v2-remote."));
});
afterAll(() => {
	api.stop();
	rmSync(dir, { recursive: true, force: true });
});

const catalog = ModelCatalog.shipped();
const reader = (name: string) =>
	({
		TYPECAST_API_KEY: KEYS.typecast,
		ELEVENLABS_API_KEY: KEYS.elevenlabs,
		OPENROUTER_API_KEY: KEYS.openrouter,
		GEMINI_API_KEY: KEYS.gemini,
	})[name];
const options = (extra: object = {}) => ({
	keys: reader,
	baseUrl: api.url,
	...extra,
});
const ctx = (extra: Partial<RunContext> = {}): RunContext => ({
	workDir: dir,
	allowPaid: true,
	...extra,
});
const model = (id: string) => {
	const m = catalog.get(id);
	if (!m) throw new Error(id);
	return m;
};
const line = (key: string, text: string) => ({
	key,
	text,
	out: join(dir, `${key}.wav`),
});
const voice = { mode: "preset" as const, name: "tc_fake_voice" };
const fail = async (p: Promise<unknown>): Promise<ProviderError> => {
	try {
		await p;
	} catch (e) {
		return e as ProviderError;
	}
	throw new Error("expected a failure");
};

describe("Typecast", () => {
	test("one request per line, with the key in X-API-KEY, and a wav file per line", async () => {
		api.requests.length = 0;
		const p = new TypecastProvider(options());
		const progress: string[] = [];
		const out = await p.synthesize(
			{
				model: model("typecast-ssfm-v31"),
				voice,
				language: "ko",
				lines: [line("t1", "안녕하세요"), line("t2", "두 번째 줄")],
			},
			ctx({ progress: (_f, m) => void progress.push(m ?? "") }),
		);
		expect(out.lines.map((l) => l.key)).toEqual(["t1", "t2"]);
		for (const l of out.lines)
			expect(readFileSync(l.path).subarray(0, 4).toString()).toBe("RIFF");
		expect(api.requests.map((r) => r.path)).toEqual([
			"/v1/text-to-speech",
			"/v1/text-to-speech",
		]);
		expect(api.requests.every((r) => r.authorized)).toBe(true);
		expect(api.requests[0]?.body).toEqual({
			voice_id: "tc_fake_voice",
			text: "안녕하세요",
			model: "ssfm-v31",
			language: "kor",
			output: { audio_format: "wav" },
		});
		expect(progress.length).toBe(3);
	});
});

describe("ElevenLabs", () => {
	test("the voice id is in the path, PCM comes back as a 24 kHz wav", async () => {
		api.requests.length = 0;
		const p = new ElevenLabsProvider(options());
		const out = await p.synthesize(
			{
				model: model("elevenlabs-multilingual-v2"),
				voice: { mode: "preset", name: "VoiceId123" },
				language: "en",
				lines: [line("e1", "Hello there")],
			},
			ctx(),
		);
		const wav = readFileSync(out.lines[0]?.path ?? "");
		expect(wav.subarray(0, 4).toString()).toBe("RIFF");
		expect(wav.readUInt32LE(24)).toBe(24000);
		expect(api.requests[0]?.path).toBe("/v1/text-to-speech/VoiceId123");
		expect(api.requests[0]?.query).toBe("?output_format=pcm_24000");
		expect(api.requests[0]?.body).toEqual({
			text: "Hello there",
			model_id: "eleven_multilingual_v2",
			language_code: "en",
		});
	});
});

describe("OpenRouter", () => {
	test("the key is a Bearer token and the first image is written to the file", async () => {
		api.requests.length = 0;
		const out = join(dir, "image.bin");
		const r = await new OpenRouterProvider(options()).generate(
			{
				model: model("openrouter-seedream-4-5"),
				prompt: "a red panda",
				out,
			},
			ctx(),
		);
		expect(r.bytes).toBeGreaterThan(50);
		expect(readFileSync(out).subarray(1, 4).toString()).toBe("PNG");
		expect(api.requests[0]).toMatchObject({
			path: "/api/v1/images",
			authorized: true,
			body: { model: "bytedance-seed/seedream-4.5", prompt: "a red panda" },
		});
	});

	test("an answer without an image is a bad_result that is not repeated", async () => {
		api.mode = "bad_json";
		api.requests.length = 0;
		const e = await fail(
			new OpenRouterProvider(options()).generate(
				{
					model: model("openrouter-gpt-image-2"),
					prompt: "x",
					out: join(dir, "b.bin"),
				},
				ctx(),
			),
		);
		api.mode = "ok";
		expect(e.code).toBe("bad_result");
		expect(e.retryable).toBe(false);
		expect(api.requests.length).toBe(1);
	});
});

describe("Gemini image", () => {
	const gemini = () => model("gemini-nano-banana-3");
	const draw = (p: GeminiImageProvider, name: string, extra = ctx()) =>
		p.generate(
			{ model: gemini(), prompt: "a red panda", out: join(dir, name) },
			extra,
		);

	test("the key goes in a header only, the request is not stored, and the image is written to the file", async () => {
		api.requests.length = 0;
		const out = join(dir, "gemini.bin");
		const r = await draw(new GeminiImageProvider(options()), "gemini.bin");
		expect(r.bytes).toBeGreaterThan(50);
		expect(readFileSync(out).subarray(1, 4).toString()).toBe("PNG");
		expect(api.requests).toHaveLength(1);
		expect(api.requests[0]).toMatchObject({
			path: "/v1beta/interactions",
			authorized: true,
			query: "",
			revision: "2026-05-20",
			body: {
				model: "gemini-nano-banana-3",
				input: [{ type: "text", text: "a red panda" }],
				store: false,
				generation_config: { thinking_level: "minimal" },
				response_format: { type: "image", image_size: "1K" },
			},
		});
	});

	test("the catalog prices one image and the model is never a default", () => {
		expect(gemini().price).toMatchObject({ unit: "image", usd: 0.0336 });
		expect(gemini().default_for).toEqual([]);
		expect(gemini().params.api_model).toBe("gemini-nano-banana-3");
	});

	test("without a key it says which key, calls nothing, and does not crash", async () => {
		api.requests.length = 0;
		const none = new GeminiImageProvider(options({ keys: () => undefined }));
		const e = await fail(draw(none, "g-nokey.bin"));
		expect(e.code).toBe("key_missing");
		expect(e.message).toContain("GEMINI_API_KEY");
		expect(api.requests).toHaveLength(0);
		const state = await none.available();
		expect(state.ok).toBe(false);
		expect(state.reason).toContain("GEMINI_API_KEY");
	});

	test("a job that did not allow a paid call is refused before any call", async () => {
		api.requests.length = 0;
		const e = await fail(
			draw(
				new GeminiImageProvider(options()),
				"g-unpaid.bin",
				ctx({ allowPaid: false }),
			),
		);
		expect(e.code).toBe("paid_call_not_allowed");
		expect(api.requests).toHaveLength(0);
	});

	test("a key Google does not know (answered with 400) is a rejected key, and the echo of it is not shown", async () => {
		const e = await fail(
			draw(
				new GeminiImageProvider(options({ keys: () => "wrong-SECRET-77" })),
				"g-wrong.bin",
			),
		);
		expect(e.code).toBe("key_rejected");
		expect(e.retryable).toBe(false);
		expect(e.message).toContain("GEMINI_API_KEY");
		expect(e.message).not.toContain("wrong-SECRET-77");
	});

	test("an answer in words and without an image (a refusal) says what the service said and is not repeated", async () => {
		api.mode = "text_only";
		api.requests.length = 0;
		const e = await fail(
			draw(new GeminiImageProvider(options()), "g-text.bin"),
		);
		api.mode = "ok";
		expect(e.code).toBe("bad_result");
		expect(e.retryable).toBe(false);
		expect(e.message).toContain("I can't make that picture");
		expect(api.requests).toHaveLength(1);
		expect(existsSync(join(dir, "g-text.bin"))).toBe(false);
	});

	test("an empty answer and an unfinished interaction are a bad_result that is not repeated", async () => {
		for (const mode of ["empty", "failed", "bad_json"] as const) {
			api.mode = mode;
			api.requests.length = 0;
			const e = await fail(
				draw(new GeminiImageProvider(options()), `g-${mode}.bin`),
			);
			expect(e.code).toBe("bad_result");
			expect(e.retryable).toBe(false);
			expect(api.requests).toHaveLength(1);
			expect(existsSync(join(dir, `g-${mode}.bin`))).toBe(false);
		}
		api.mode = "ok";
	});

	test("no credits, rate limiting and a server error are told apart", async () => {
		const codes: Record<string, [string, boolean]> = {
			credits: ["credits", false],
			rate_limit: ["rate_limited", true],
			server_error: ["billing_unknown", false],
		};
		for (const [mode, [code, retryable]] of Object.entries(codes)) {
			api.mode = mode as "credits";
			const e = await fail(
				draw(new GeminiImageProvider(options()), `g-${mode}.bin`),
			);
			expect(e.code).toBe(code);
			expect(e.retryable).toBe(retryable);
		}
		api.mode = "ok";
	});

	test("an empty prompt is refused before any call", async () => {
		api.requests.length = 0;
		const e = await fail(
			new GeminiImageProvider(options()).generate(
				{ model: gemini(), prompt: "  ", out: join(dir, "g-empty.bin") },
				ctx(),
			),
		);
		expect(e.code).toBe("bad_request");
		expect(api.requests).toHaveLength(0);
	});
});

describe("refused before any call", () => {
	const tts = (p: TypecastProvider, extra: object = {}) =>
		p.synthesize(
			{
				model: model("typecast-ssfm-v31"),
				voice,
				language: "ko",
				lines: [line("g", "한 줄")],
				...extra,
			},
			ctx(),
		);

	test("a paid provider does not call unless the job allowed it", async () => {
		api.requests.length = 0;
		const e = await fail(
			new TypecastProvider(options()).synthesize(
				{
					model: model("typecast-ssfm-v31"),
					voice,
					language: "ko",
					lines: [line("g", "x")],
				},
				{ workDir: dir },
			),
		);
		expect(e.code).toBe("paid_call_not_allowed");
		expect(api.requests.length).toBe(0);
	});

	test("a missing key says its NAME, not available(), and no request goes out", async () => {
		api.requests.length = 0;
		const p = new ElevenLabsProvider(options({ keys: () => undefined }));
		expect(p.keyPresent()).toBe(false);
		const a = await p.available();
		expect(a.ok).toBe(false);
		expect(a.reason).toContain("ELEVENLABS_API_KEY");
		const e = await fail(
			p.synthesize(
				{
					model: model("elevenlabs-flash-v2-5"),
					voice: { mode: "preset", name: "v1" },
					language: "en",
					lines: [line("m", "x")],
				},
				ctx(),
			),
		);
		expect(e.code).toBe("key_missing");
		expect(e.message).toContain("ELEVENLABS_API_KEY");
		expect(api.requests.length).toBe(0);
	});

	test("a clone or design voice, a long line and a language with no code are refused", async () => {
		api.requests.length = 0;
		const p = new TypecastProvider(options());
		expect(
			(await fail(tts(p, { voice: { mode: "clone", name: "mine" } }))).code,
		).toBe("unsupported_voice_mode");
		expect(
			(await fail(tts(p, { lines: [line("l", "가".repeat(2001))] }))).code,
		).toBe("bad_request");
		expect((await fail(tts(p, { language: "fr" }))).code).toBe(
			"unsupported_language",
		);
		expect(api.requests.length).toBe(0);
	});

	test("FISHCUT_API_FAKE_ONLY=1 refuses an address that is not this machine, before fetch", async () => {
		let fetched = 0;
		const p = new TypecastProvider({
			keys: reader,
			env: { FISHCUT_API_FAKE_ONLY: "1" },
			fetch: (async () => {
				fetched++;
				return new Response("");
			}) as unknown as typeof fetch,
		});
		const e = await fail(tts(p));
		expect(e.code).toBe("real_call_blocked");
		expect(fetched).toBe(0);
	});
});

describe("failures are told apart", () => {
	const run = (m: "credits" | "rate_limit" | "server_error", key?: string) => {
		api.mode = m;
		api.requests.length = 0;
		return fail(
			new TypecastProvider(options(key ? { keys: () => key } : {})).synthesize(
				{
					model: model("typecast-ssfm-v31"),
					voice,
					language: "ko",
					lines: [line("f", "한 줄")],
				},
				ctx(),
			),
		).finally(() => {
			api.mode = "ok";
		});
	};

	test("no credits is final", async () => {
		const e = await run("credits");
		expect([e.code, e.retryable]).toEqual(["credits", false]);
	});
	test("rate limiting may be tried again", async () => {
		const e = await run("rate_limit");
		expect([e.code, e.retryable]).toEqual(["rate_limited", true]);
	});
	test("a server error may have been billed: not retryable, and called once", async () => {
		const e = await run("server_error");
		expect([e.code, e.retryable]).toEqual(["billing_unknown", false]);
		expect(e.message).toContain("not repeated");
		expect(api.requests.length).toBe(1);
	});
	test("a key the service rejects is final and the echo of it is scrubbed", async () => {
		const wrong = "wrong-SECRET-value";
		const e = await run("credits", wrong).catch((x) => x);
		api.mode = "ok";
		const bad = await fail(
			new TypecastProvider(options({ keys: () => wrong })).synthesize(
				{
					model: model("typecast-ssfm-v31"),
					voice,
					language: "ko",
					lines: [line("w", "x")],
				},
				ctx(),
			),
		);
		expect(bad.code).toBe("key_rejected");
		expect(bad.message).toContain("TYPECAST_API_KEY");
		expect(bad.message).not.toContain(wrong);
		expect(bad.message).toContain("[key]");
		expect(String(e.message)).not.toContain(wrong);
	});
});

describe("no code path prints a key value", () => {
	test("not to the console, stdout or stderr, nor into an error, a notice, a status, a listing or a description", async () => {
		const seen: string[] = [];
		const realOut = process.stdout.write.bind(process.stdout);
		const realErr = process.stderr.write.bind(process.stderr);
		const keep = (chunk: unknown) => {
			seen.push(String(chunk));
			return true;
		};
		process.stdout.write = keep;
		process.stderr.write = keep;
		const consoleCalls: unknown[][] = [];
		const methods = ["log", "info", "warn", "error", "debug"] as const;
		const originals = methods.map((m) => console[m]);
		for (const m of methods)
			console[m] = (...a: unknown[]) => void consoleCalls.push(a);
		const text: string[] = [];
		try {
			const notices: string[] = [];
			const c = ctx({
				notice: (m) => void notices.push(m),
				progress: (_f, m) => void notices.push(m ?? ""),
			});
			const providers = [
				new TypecastProvider(options()),
				new ElevenLabsProvider(options()),
				new OpenRouterProvider(options()),
				new GeminiImageProvider(options()),
			];
			// success, every failure mode and every refusal, for each provider
			for (const mode of [
				"ok",
				"credits",
				"rate_limit",
				"server_error",
				"bad_json",
			] as const) {
				api.mode = mode;
				for (const p of providers) {
					try {
						if (
							p instanceof OpenRouterProvider ||
							p instanceof GeminiImageProvider
						)
							await p.generate(
								{
									model: model(
										p instanceof GeminiImageProvider
											? "gemini-nano-banana-3"
											: "openrouter-gpt-image-2",
									),
									prompt: "x",
									out: join(dir, "p.bin"),
								},
								c,
							);
						else
							await p.synthesize(
								{
									model: model(
										p.id === "typecast"
											? "typecast-ssfm-v31"
											: "elevenlabs-flash-v2-5",
									),
									voice: { mode: "preset", name: "voiceX1" },
									language: "ko",
									lines: [line("p", "한 줄")],
								},
								c,
							);
					} catch (e) {
						text.push(String((e as Error).message), JSON.stringify(e));
					}
					text.push(
						JSON.stringify(p.describe()),
						JSON.stringify(await p.available()),
					);
				}
			}
			api.mode = "ok";
			// a server that rejects the key and echoes it back
			const wrong = new TypecastProvider(
				options({ keys: () => "echoed-SECRET-9" }),
			);
			try {
				await wrong.synthesize(
					{
						model: model("typecast-ssfm-v31"),
						voice,
						language: "ko",
						lines: [line("q", "x")],
					},
					c,
				);
			} catch (e) {
				text.push(String((e as Error).message));
				expect(String((e as Error).message)).not.toContain("echoed-SECRET-9");
			}
			text.push(...notices);
			// listings and statuses carry names and presence only
			const set = createDefaultProviders();
			text.push(JSON.stringify(listModels(set)));
			process.env.TYPECAST_API_KEY = KEYS.typecast;
			text.push(JSON.stringify(keyStatuses()));
			delete process.env.TYPECAST_API_KEY;
		} finally {
			process.stdout.write = realOut;
			process.stderr.write = realErr;
			methods.forEach((m, i) => {
				console[m] = originals[i] as never;
			});
			api.mode = "ok";
		}
		const everything = [
			...seen,
			...text,
			...consoleCalls.map((a) => JSON.stringify(a)),
		].join("\n");
		for (const secret of ALL_SECRETS) expect(everything).not.toContain(secret);
		expect(everything.length).toBeGreaterThan(100);
	});

	test("the written clip files do not hold a key either", () => {
		for (const name of ["t1", "t2", "e1"]) {
			const file = join(dir, `${name}.wav`);
			if (!existsSync(file)) continue;
			const bytes = readFileSync(file).toString("latin1");
			for (const secret of ALL_SECRETS) expect(bytes).not.toContain(secret);
		}
	});

	test("scrubSecrets replaces the plain, URL-encoded and base64 forms", () => {
		const s = "ab c/d=";
		const text = `${s} ${encodeURIComponent(s)} ${Buffer.from(s).toString("base64")}`;
		expect(scrubSecrets(text, [s])).toBe("[key] [key] [key]");
	});
});

describe("the catalog", () => {
	test("an API model is never a default, so an existing project keeps its voice", () => {
		const set = createDefaultProviders();
		for (const m of set.catalog.list())
			if (set.registry.get(m.served_by) instanceof ApiProvider)
				expect(m.default_for).toEqual([]);
		for (const cap of ["text_to_speech", "alignment"])
			for (const lang of ["ko", "en"]) {
				const d = set.catalog.defaultFor(cap, lang);
				if (d) expect(set.registry.get(d.served_by)?.runs).toBe("local");
			}
	});

	test("the model list says where each runs, its state, the key's name and the last success", () => {
		const set = createDefaultProviders();
		const env = process.env.TYPECAST_API_KEY;
		delete process.env.TYPECAST_API_KEY;
		const list = listModels(set, (id) =>
			id === "typecast-ssfm-v31" ? "2026-11-10T00:00:00.000Z" : undefined,
		);
		if (env !== undefined) process.env.TYPECAST_API_KEY = env;
		const typecast = list.find((m) => m.id === "typecast-ssfm-v31");
		expect(typecast).toMatchObject({
			runs: "api",
			provider: "typecast",
			state: "key_missing",
			key_name: "TYPECAST_API_KEY",
			last_success_at: "2026-11-10T00:00:00.000Z",
		});
		// its state follows the files on this machine (listing.test.ts)
		expect(list.find((m) => m.id === "supertonic-3")).toMatchObject({
			runs: "local",
			key_name: null,
			last_success_at: null,
		});
		const orphan = new ModelCatalog([
			{
				id: "orphan",
				capability: "text_to_speech",
				served_by: "nobody",
				label: "x",
				languages: ["ko"],
				default_for: [],
				params: {},
			},
		]);
		expect(
			listModels({ registry: set.registry, catalog: orphan })[0]?.state,
		).toBe("unsupported");
	});
});

describe("where a key is read from", () => {
	test("the environment variable of the same name is the fallback, names and presence only", () => {
		const env = {
			TYPECAST_API_KEY: "env-FAKE-value",
			FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
		};
		const statuses = keyStatuses(env);
		expect(statuses.find((s) => s.name === "TYPECAST_API_KEY")).toEqual({
			name: "TYPECAST_API_KEY",
			label: "Typecast",
			present: true,
			source: "environment",
		});
		expect(statuses.find((s) => s.name === "ELEVENLABS_API_KEY")?.present).toBe(
			false,
		);
		expect(JSON.stringify(statuses)).not.toContain("env-FAKE-value");
		expect(statuses.map((s) => s.name)).toContain("OPENROUTER_API_KEY");
	});

	test.skipIf(process.platform !== "darwin")(
		"the keychain is read first, and the keychain item wins over the environment variable",
		() => {
			const service = `fishcut-test-${crypto.randomUUID()}`;
			const add = Bun.spawnSync(
				[
					"security",
					"add-generic-password",
					"-s",
					service,
					"-a",
					"GIPHY_API_KEY",
					"-w",
					"keychain-FAKE-value",
				],
				{ stdout: "ignore", stderr: "ignore" },
			);
			if (add.exitCode !== 0) return; // a locked or unavailable keychain: nothing to prove here
			try {
				const env = {
					GIPHY_API_KEY: "env-FAKE-value",
					FISHCUT_KEYCHAIN_SERVICE: service,
				};
				expect(createKeyReader(env)("GIPHY_API_KEY")).toBe(
					"keychain-FAKE-value",
				);
				expect(keySource("GIPHY_API_KEY", env)).toBe("keychain");
				expect(
					keyStatuses(env).find((s) => s.name === "GIPHY_API_KEY")?.source,
				).toBe("keychain");
			} finally {
				Bun.spawnSync(
					[
						"security",
						"delete-generic-password",
						"-s",
						service,
						"-a",
						"GIPHY_API_KEY",
					],
					{
						stdout: "ignore",
						stderr: "ignore",
					},
				);
			}
		},
	);
});
