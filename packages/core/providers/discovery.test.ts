import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ModelCatalog } from "./catalog.ts";
import type { DiscoveryContext } from "./discovery-types.ts";
import { hasWeights, registeredCloneVoices } from "./local-discovery.ts";
import type { RunContext } from "./provider.ts";
import { DemucsProvider } from "./reference/demucs.ts";
import { ElevenLabsProvider } from "./remote/elevenlabs.ts";
import { OpenRouterProvider } from "./remote/openrouter.ts";
import { TypecastProvider } from "./remote/typecast.ts";
import { QwenTtsProvider, SupertonicProvider } from "./speech/local-speech.ts";

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync("/tmp/fc-discovery.");
	dirs.push(d);
	return d;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const ctx = (provider: string): DiscoveryContext => ({
	models: ModelCatalog.shipped()
		.list()
		.filter((m) => m.served_by === provider),
	config: { model_paths: {} },
	signal: AbortSignal.timeout(1000),
});
describe("provider metadata discovery", () => {
	test("ElevenLabs GET-only pagination preserves voices/languages and marks non-TTS unsupported", async () => {
		const calls: string[] = [];
		const fetcher: typeof fetch = Object.assign(
			async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
				const url = String(input);
				calls.push(url);
				expect(init?.method).toBe("GET");
				if (url.includes("/v1/models"))
					return Response.json([
						{
							model_id: "new-tts",
							name: "New",
							can_do_text_to_speech: true,
							languages: [{ language_id: "ko" }],
						},
						{ model_id: "conversion", can_do_text_to_speech: false },
					]);
				if (url.includes("next_page_token"))
					return Response.json({
						voices: [
							{ voice_id: "v2", name: "Second", labels: { language: "en" } },
						],
						has_more: false,
					});
				return Response.json({
					voices: [
						{ voice_id: "v1", name: "First", labels: { language: "ko" } },
					],
					has_more: true,
					next_page_token: "next",
				});
			},
			{ preconnect: fetch.preconnect },
		);
		const p = new ElevenLabsProvider({
			keys: () => "test-key",
			baseUrl: "http://127.0.0.1:1234",
			fetch: fetcher,
			env: { FISHCUT_API_FAKE_ONLY: "1" },
		});
		const result = await p.discover(ctx("elevenlabs"));
		expect(calls).toHaveLength(3);
		expect(result.models[0]?.options[0]?.values).toEqual([
			{ id: "v1", label: "First", languages: ["ko"] },
			{ id: "v2", label: "Second", languages: ["en"] },
		]);
		expect(result.models[1]?.supported).toBe(false);
		expect(result.models[0]?.entry?.params.api_model).toBe("new-tts");
		expect(result.models[0]?.entry?.default_for).toEqual([]);
	});
	test("rate limits preserve retry delay and never echo keys", async () => {
		const fetcher: typeof fetch = Object.assign(
			async () =>
				new Response("secret-test-key", {
					status: 429,
					headers: { "retry-after": "30" },
				}),
			{ preconnect: fetch.preconnect },
		);
		const p = new ElevenLabsProvider({
			keys: () => "secret-test-key",
			fetch: fetcher,
		});
		try {
			await p.discover(ctx("elevenlabs"));
			throw new Error("expected rejection");
		} catch (error) {
			expect((error as { code: string }).code).toBe("rate_limited");
			expect((error as { retryAfter: string }).retryAfter).toBe("30");
			expect(String(error)).not.toContain("secret-test-key");
		}
	});
	test("metadata 401, malformed schema, timeout and unsafe retry header are bounded non-generation failures", async () => {
		for (const scenario of ["auth", "schema", "timeout", "header"] as const) {
			const controller = new AbortController();
			if (scenario === "timeout") controller.abort();
			const calls: string[] = [];
			const fetcher: typeof fetch = Object.assign(
				async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
					calls.push(String(input));
					expect(init?.method).toBe("GET");
					if (scenario === "timeout") throw new Error("key-secret");
					return scenario === "auth"
						? new Response("key-secret", { status: 401 })
						: scenario === "header"
							? new Response("key-secret", {
									status: 429,
									headers: { "retry-after": "key-secret" },
								})
							: Response.json({ unexpected: true });
				},
				{ preconnect: fetch.preconnect },
			);
			const p = new ElevenLabsProvider({
				keys: () => "key-secret",
				fetch: fetcher,
			});
			const error = await p
				.discover({ ...ctx("elevenlabs"), signal: controller.signal })
				.then(
					() => null,
					(caught: unknown) => caught,
				);
			expect(error).not.toBeNull();
			expect(String(error)).not.toContain("key-secret");
			if (scenario === "header") {
				expect((error as { code: string }).code).toBe("rate_limited");
				expect((error as { retryable?: boolean }).retryable).toBe(true);
				expect((error as { retryAfter?: string }).retryAfter).toBeUndefined();
			}
			if (scenario === "auth")
				expect((error as { code: string }).code).toBe("key_rejected");
			if (scenario === "timeout")
				expect((error as { code: string }).code).toBe("timeout");
			if (scenario === "schema")
				expect(String(error)).toContain("invalid metadata list");
			expect(calls).toHaveLength(1);
		}
	});
	test("Typecast real metadata lists latest compatible model and localized names without generation", async () => {
		const calls: string[] = [];
		const fetcher: typeof fetch = Object.assign(
			async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
				calls.push(String(input));
				expect(init?.method).toBe("GET");
				return Response.json([
					{
						voice_id: "tc_a",
						voice_name: { kor: "대진", eng: "Daejin" },
						models: [{ version: "ssfm-v31" }],
					},
					{
						voice_id: "tc_old",
						voice_name: { kor: "이전", eng: "Old" },
						models: [{ version: "ssfm-v21" }],
					},
				]);
			},
			{ preconnect: fetch.preconnect },
		);
		// No fake-only flag: this exercises the production metadata path with an injected transport.
		const p = new TypecastProvider({ keys: () => "fake", fetch: fetcher });
		const result = await p.discover(ctx("typecast"));
		expect(result.connection).toBe("connected");
		expect(result.models.map((m) => m.provider_model_id)).toEqual(["ssfm-v31"]);
		expect(result.models[0]?.options[0]?.values).toEqual([
			{ id: "tc_a", label: "대진 / Daejin" },
		]);
		expect(calls).toEqual(["https://api.typecast.ai/v3/voices?model=ssfm-v31"]);
		expect(ModelCatalog.shipped().get("typecast-ssfm-v21")).toBeDefined();
	});

	test("long voice lists preserve pagination incompleteness and cursor", async () => {
		let page = 0;
		const fetcher: typeof fetch = Object.assign(
			async (input: Parameters<typeof fetch>[0]) =>
				String(input).includes("/models")
					? Response.json([{ model_id: "tts", can_do_text_to_speech: true }])
					: Response.json({
							voices: [{ voice_id: `voice-${++page}` }],
							has_more: true,
							next_page_token: `page-${page}`,
						}),
			{ preconnect: fetch.preconnect },
		);
		const p = new ElevenLabsProvider({ keys: () => "fake", fetch: fetcher });
		const result = await p.discover(ctx("elevenlabs"));
		expect(result.complete).toBe(false);
		expect(result.next_cursor).toBe("page-20");
		expect(result.models[0]?.options[0]?.values).toHaveLength(20);
	});
	test("registered clone voices require both reference files and expose only names", () => {
		const dir = temp();
		mkdirSync(join(dir, "complete"));
		mkdirSync(join(dir, "partial"));
		writeFileSync(join(dir, "complete/ref.wav"), "fixture");
		writeFileSync(join(dir, "complete/ref.txt"), "words");
		writeFileSync(join(dir, "partial/ref.txt"), "words");
		expect(registeredCloneVoices({ TTS_VOICE_DIR: dir })).toEqual([
			{ id: "complete", label: "complete" },
		]);
	});

	test("Image API metadata enables only supported raster options", async () => {
		const fetcher: typeof fetch = Object.assign(
			async () =>
				Response.json({
					data: [
						{
							id: "vendor/new-image",
							name: "New",
							supported_parameters: {
								resolution: { type: "enum", values: ["1K", "2K"] },
								output_format: { type: "enum", values: ["png", "svg"] },
								new_unhandled: { type: "enum", values: ["x"] },
							},
						},
					],
				}),
			{ preconnect: fetch.preconnect },
		);
		const p = new OpenRouterProvider({ keys: () => "test", fetch: fetcher });
		const result = await p.discover(ctx("openrouter"));
		expect(result.models[0]?.provider_model_id).toBe("vendor/new-image");
		expect(result.models[0]?.folder_configurable).toBe(false);
		expect(
			result.models[0]?.options.find((x) => x.id === "output_format")?.values,
		).toEqual([{ id: "png", label: "png" }]);
		expect(
			result.models[0]?.options.find((x) => x.id === "new_unhandled")
				?.executable,
		).toBe(false);
	});
	test("model directory alone is not installed; every indexed weight shard is required", () => {
		const d = temp();
		const model = ctx("mlx-qwen3-tts").models[0];
		if (!model) throw new Error("fixture missing");
		const p = new QwenTtsProvider();
		expect(p.inspectModel(model, d).folder_configurable).toBe(true);
		expect(p.inspectModel(model, d).availability).toBe("missing");
		writeFileSync(
			join(d, "config.json"),
			JSON.stringify({
				model_type: "qwen3_tts",
				tts_model_type: "custom_voice",
				tts_model_size: "1b7",
				tokenizer_type: "qwen3_tts_tokenizer_12hz",
			}),
		);
		writeFileSync(join(d, "tokenizer_config.json"), "{}");
		writeFileSync(
			join(d, "model.safetensors.index.json"),
			JSON.stringify({
				weight_map: {
					a: "model-1-of-2.safetensors",
					b: "model-2-of-2.safetensors",
				},
			}),
		);
		writeFileSync(join(d, "model-1-of-2.safetensors"), "fixture");
		expect(hasWeights(d)).toBe(false);
		writeFileSync(join(d, "model-2-of-2.safetensors"), "fixture");
		expect(p.inspectModel(model, d).availability).toBe("installed");
		expect(p.inspectModel(model, d).entry?.params.local_path).toBe(d);
		writeFileSync(
			join(d, "config.json"),
			JSON.stringify({
				model_type: "qwen3_tts",
				tts_model_type: "base",
				tts_model_size: "1b7",
				tokenizer_type: "qwen3_tts_tokenizer_12hz",
			}),
		);
		expect(p.inspectModel(model, d).supported).toBe(false);
		writeFileSync(
			join(d, "config.json"),
			JSON.stringify({ model_type: "another_architecture" }),
		);
		expect(p.inspectModel(model, d).supported).toBe(false);
	});
	test("Qwen synthesis adapter forwards an explicitly selected local folder, not its remote repo", async () => {
		const d = temp();
		writeFileSync(
			join(d, "config.json"),
			JSON.stringify({
				model_type: "qwen3_tts",
				tts_model_type: "custom_voice",
				tts_model_size: "1b7",
				tokenizer_type: "qwen3_tts_tokenizer_12hz",
			}),
		);
		writeFileSync(join(d, "tokenizer_config.json"), "{}");
		writeFileSync(join(d, "model.safetensors"), "fixture");
		let request: object | undefined;
		class RecordingQwen extends QwenTtsProvider {
			protected override async exchange<T>(
				_name: string,
				body: object,
				_ctx: RunContext,
			): Promise<T> {
				request = body;
				return { lines: [] } as T;
			}
		}
		const provider = new RecordingQwen();
		const base = ctx("mlx-qwen3-tts").models[0];
		if (!base) throw new Error("fixture missing");
		const selected = provider.inspectModel(base, d).entry;
		if (!selected) throw new Error("selection failed");
		await provider.synthesize(
			{
				model: selected,
				voice: { mode: "preset", name: "Vivian" },
				language: "en",
				lines: [],
			},
			{ workDir: temp() },
		);
		expect((request as { repo: string }).repo).toBe(d);
	});

	test("Demucs requires the weight signatures named by its model bag", () => {
		const d = temp();
		const model = ctx("demucs").models[0];
		if (!model) throw new Error("fixture missing");
		const p = new DemucsProvider();
		writeFileSync(join(d, "htdemucs.yaml"), "models: ['955717e8']\n");
		writeFileSync(join(d, "unrelated.safetensors"), "fixture");
		expect(p.inspectModel(model, d).availability).toBe("missing");
		writeFileSync(join(d, "955717e8.safetensors"), "fixture");
		expect(p.inspectModel(model, d).availability).toBe("installed");
		writeFileSync(join(d, "htdemucs.yaml"), "not a model bag");
		expect(p.inspectModel(model, d).supported).toBe(false);
	});

	test("Supertonic explicit folder follows pinned required files without loading model", () => {
		const d = temp();
		const model = ctx("supertonic").models[0];
		if (!model) throw new Error("fixture missing");
		const p = new SupertonicProvider({ HOME: temp() });
		mkdirSync(join(d, "onnx"));
		mkdirSync(join(d, "voice_styles"));
		for (const f of [
			"tts.json",
			"unicode_indexer.json",
			"duration_predictor.onnx",
			"text_encoder.onnx",
			"vector_estimator.onnx",
			"vocoder.onnx",
		])
			writeFileSync(
				join(d, "onnx", f),
				f === "tts.json"
					? JSON.stringify({
							tts_version: "v1.7.3",
							split: "opensource-multilingual",
							ttl: {},
							ae: {},
							dp: {},
						})
					: "fixture",
			);
		expect(p.inspectModel(model, d).availability).toBe("missing");
		for (const v of model.voices ?? [])
			writeFileSync(join(d, "voice_styles", `${v.id}.json`), "{}");
		expect(p.inspectModel(model, d).availability).toBe("installed");
	});
});

test("ElevenLabs does not cross account identities between paginated requests", async () => {
	let key = "old";
	let calls = 0;
	const provider = new ElevenLabsProvider({
		keys: () => key,
		fetch: Object.assign(
			async (input: Parameters<typeof fetch>[0]) => {
				calls++;
				if (String(input).includes("/models"))
					return Response.json([
						{ model_id: "model", name: "Model", can_do_text_to_speech: true },
					]);
				key = "new";
				return Response.json({
					voices: [{ voice_id: "old-voice", name: "Old" }],
					has_more: true,
					next_page_token: "next",
				});
			},
			{ preconnect: fetch.preconnect },
		),
	});
	await expect(provider.discover(ctx("elevenlabs"))).rejects.toMatchObject({
		code: "credentials_changed",
	});
	expect(calls).toBe(2);
});

test("Typecast malformed metadata fails rather than looking like an empty voice catalog", async () => {
	const p = new TypecastProvider({
		keys: () => "fake",
		fetch: Object.assign(async () => Response.json({ error: "not voices" }), {
			preconnect: fetch.preconnect,
		}),
	});
	await expect(p.discover(ctx("typecast"))).rejects.toThrow(
		"invalid metadata list",
	);
});

test("Typecast metadata test mode refuses a real service before transport", async () => {
	let calls = 0;
	const p = new TypecastProvider({
		keys: () => "fixture",
		env: { FISHCUT_API_FAKE_ONLY: "1" },
		fetch: Object.assign(
			async () => {
				calls++;
				return Response.json([]);
			},
			{ preconnect: fetch.preconnect },
		),
	});
	await expect(p.discover(ctx("typecast"))).rejects.toMatchObject({
		code: "real_call_blocked",
	});
	expect(calls).toBe(0);
});

test("ElevenLabs missing pagination flag and repeated cursor fail explicitly", async () => {
	for (const repeat of [false, true]) {
		const p = new ElevenLabsProvider({
			keys: () => "fixture",
			fetch: Object.assign(
				async (input: Parameters<typeof fetch>[0]) =>
					String(input).includes("/models")
						? Response.json([
								{ model_id: "model", can_do_text_to_speech: true },
							])
						: Response.json(
								repeat
									? { voices: [], has_more: true, next_page_token: "same" }
									: { voices: [] },
							),
				{ preconnect: fetch.preconnect },
			),
		});
		await expect(p.discover(ctx("elevenlabs"))).rejects.toMatchObject({
			code: repeat ? "incomplete_metadata" : "bad_metadata",
		});
	}
});
