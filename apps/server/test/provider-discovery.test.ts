import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	createDefaultProviders,
	ElevenLabsProvider,
	loadProviders,
	ModelCatalog,
	PROVIDER_SETTINGS_ENV,
	Provider,
	ProviderRegistry,
	type ProviderSet,
	QwenTtsProvider,
	StableAudioProvider,
	TypecastProvider,
} from "@fishcut/core/providers";
import stableAudioRuntime from "../../../packages/core/providers/audio/stable-audio-runtime.json" with {
	type: "json",
};
import { Daemon } from "../src/daemon.ts";
import { ProviderDiscoveryService } from "../src/provider-discovery.ts";
import { providerRoute } from "../src/provider-routes.ts";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync("/tmp/fc-discover-test.");
	dirs.push(d);
	return d;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function elevenSet(provider: ElevenLabsProvider): ProviderSet {
	return {
		registry: new ProviderRegistry().register(provider),
		catalog: new ModelCatalog(
			ModelCatalog.shipped()
				.list()
				.filter((m) => m.served_by === "elevenlabs"),
		),
	};
}
describe("discovery daemon cache", () => {
	test("GET does no metadata calls; refresh dedupes, failure keeps own stale list, key change clears account data", async () => {
		let key = "account-a";
		let fail = false;
		let count = 0;
		const fetcher: typeof fetch = Object.assign(
			async (input: RequestInfo | URL) => {
				count++;
				if (fail) throw new Error("network down");
				return String(input).includes("/models")
					? Response.json([{ model_id: "fresh", can_do_text_to_speech: true }])
					: Response.json({
							voices: [
								{
									voice_id: key === "account-a" ? "voice-A" : "voice-B",
									name: "Voice",
								},
							],
							has_more: false,
						});
			},
			{ preconnect: fetch.preconnect },
		);
		const p = new ElevenLabsProvider({
			keys: () => key || undefined,
			fetch: fetcher,
		});
		const service = new ProviderDiscoveryService(elevenSet(p), tmp());
		expect(service.list()[0]?.connection).toBe("unchecked");
		expect(count).toBe(0);
		const [a, b] = await Promise.all([
			service.refresh(p.id),
			service.refresh(p.id),
		]);
		expect(count).toBe(2);
		expect(a).toEqual(b);
		expect(a.source).toBe("live");
		fail = true;
		const stale = await service.refresh(p.id);
		expect(stale.stale).toBe(true);
		expect(stale.models).toEqual(a.models);
		key = "account-b";
		expect(JSON.stringify(service.get(p.id))).not.toContain("voice-A");
		expect(service.get(p.id).checked_at).toBeNull();
		key = "";
		// the page opens the dialog of the key a provider is missing by this name (#2589)
		expect(service.get(p.id)).toMatchObject({
			connection: "key_missing",
			key_name: "ELEVENLABS_API_KEY",
		});
	});
	test("in-flight old credential response cannot replace new account state", async () => {
		let key = "old-key";
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => (release = r));
		const fetcher: typeof fetch = Object.assign(
			async (input: RequestInfo | URL) => {
				await gate;
				return String(input).includes("/models")
					? Response.json([
							{ model_id: "old-account-model", can_do_text_to_speech: true },
						])
					: Response.json({ voices: [], has_more: false });
			},
			{ preconnect: fetch.preconnect },
		);
		const p = new ElevenLabsProvider({ keys: () => key, fetch: fetcher });
		const service = new ProviderDiscoveryService(elevenSet(p), tmp());
		const pending = service.refresh(p.id);
		key = "new-key";
		release();
		const result = await pending;
		expect(result.checked_at).toBeNull();
		expect(JSON.stringify(result)).not.toContain("old-account-model");
		expect(service.get(p.id).source).toBe("catalog");
	});
	test("config route accepts only folder-capable models, preserves state on rejection and allows clear", async () => {
		const service = new ProviderDiscoveryService(
			createDefaultProviders(),
			tmp(),
		);
		const folder = tmp();
		const put = (provider: string, paths: Record<string, string>) =>
			providerRoute(
				"PUT",
				["api", "providers", provider, "config"],
				async () => ({ model_paths: paths }),
				service,
			);
		await put("mlx-qwen3-tts", { "qwen3-tts-customvoice-1.7b": folder });
		const saved = readFileSync(service.file, "utf8");
		const before = service.get("hyperframes");
		await expect(put("hyperframes", { hyperframes: folder })).rejects.toThrow(
			"폴더 지정을 지원하지 않습니다",
		);
		expect(readFileSync(service.file, "utf8")).toBe(saved);
		expect(service.get("hyperframes")).toEqual(before);
		expect(service.get("hyperframes").models[0]?.supported).toBe(true);
		expect(
			service.get("mlx-qwen3-tts").config.model_paths[
				"qwen3-tts-customvoice-1.7b"
			],
		).toBe(folder);
		await put("mlx-qwen3-tts", {});
		expect(service.get("mlx-qwen3-tts").config.model_paths).toEqual({});
		await put("hyperframes", {});
		expect(service.get("hyperframes").config.model_paths).toEqual({});
	});

	test("explicit local model folder persists; selected model is readable by a fresh worker registry", async () => {
		const dir = tmp();
		for (const f of [
			"config.json",
			"tokenizer_config.json",
			"model.safetensors",
		])
			writeFileSync(
				join(dir, f),
				f === "config.json"
					? JSON.stringify({
							model_type: "qwen3_tts",
							tts_model_type: "custom_voice",
							tts_model_size: "1b7",
							tokenizer_type: "qwen3_tts_tokenizer_12hz",
						})
					: "fixture",
			);
		const p = new QwenTtsProvider();
		const model = ModelCatalog.shipped()
			.list()
			.find((m) => m.served_by === p.id);
		if (!model) throw new Error("fixture model missing");
		const set = {
			registry: new ProviderRegistry().register(p),
			catalog: new ModelCatalog([model]),
		};
		const data = tmp();
		const service = new ProviderDiscoveryService(set, data);
		service.configure(p.id, { [model.id]: dir });
		await service.refresh(p.id);
		const selected = service.select(p.id, model.id, {});
		const fresh = loadProviders({
			FISHCUT_KEY_STORE: "memory",
			[PROVIDER_SETTINGS_ENV]: service.file,
		});
		expect(fresh.catalog.get(selected.id)?.params.local_path).toBe(dir);
		expect(JSON.stringify(selected)).not.toContain(dir);
		expect(readFileSync(service.file, "utf8")).toContain(dir);
		expect(() => service.configure(p.id, { unknown: dir })).toThrow();
		expect(() =>
			service.select(p.id, model.id, { unsupported: "x" }),
		).toThrow();
	});
});

test("public selection endpoint survives daemon restart and actual image worker sends selected model/options", async () => {
	const data = tmp();
	const project = join(data, "project");
	const requests: { method: string; path: string; body?: unknown }[] = [];
	const png = readFileSync(
		join(
			import.meta.dir,
			"../../../scripts/proof/fixtures/templates/what-if--fullscreen/reference/0008.png",
		),
	);
	const fake = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const path = new URL(req.url).pathname;
			requests.push({
				method: req.method,
				path,
				...(req.method === "POST" ? { body: await req.json() } : {}),
			});
			if (path === "/api/v1/images/models")
				return Response.json({
					data: [
						{
							id: "test/new-image",
							name: "New image",
							supported_parameters: {
								resolution: { type: "enum", values: ["1K", "2K"] },
							},
						},
					],
				});
			if (path === "/api/v1/images")
				return Response.json({ data: [{ b64_json: png.toString("base64") }] });
			return new Response("not found", { status: 404 });
		},
	});
	const names = [
		"FISHCUT_KEY_STORE",
		"FISHCUT_API_FAKE_ONLY",
		"FISHCUT_API_BASE_OPENROUTER",
		"OPENROUTER_API_KEY",
	];
	const old = Object.fromEntries(names.map((n) => [n, process.env[n]]));
	Object.assign(process.env, {
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
		FISHCUT_API_BASE_OPENROUTER: `http://127.0.0.1:${fake.port}`,
		OPENROUTER_API_KEY: "fake-discovery-key",
	});
	let daemon = new Daemon({ dataDir: data });
	const call = async (
		path: string,
		body?: unknown,
		method = body === undefined ? "GET" : "POST",
	) => {
		const r = await fetch(`http://localhost${path}`, {
			unix: daemon.socketPath,
			method,
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		const answer = await r.json();
		if (!r.ok) throw new Error(JSON.stringify(answer));
		return answer;
	};
	try {
		daemon.start();
		const providerIds = (await call("/api/providers")).providers
			.map((provider: { id: string }) => provider.id)
			.sort();
		expect(providerIds).toEqual(
			createDefaultProviders()
				.registry.list()
				.map((provider) => provider.id)
				.sort(),
		);
		expect(providerIds).toContain("fal-video");
		expect(providerIds).toContain("comfyui");
		expect(requests).toHaveLength(0);
		const refreshed = await call("/api/providers/openrouter/refresh", {});
		const chosen = refreshed.provider.models[0];
		const selected = await call("/api/providers/openrouter/models/select", {
			id: chosen.id,
			options: { resolution: "2K" },
		});
		expect(requests.every((r) => r.method === "GET")).toBe(true);
		await daemon.stop();
		daemon = new Daemon({ dataDir: data });
		daemon.start();
		const opened = await call("/api/projects/open", {
			path: project,
			create: true,
			name: "discovery",
		});
		const submitted = await call(`/api/projects/${opened.project.id}/jobs`, {
			type: "image.generate",
			params: { model: selected.model.id, prompt: "fixture image" },
		});
		const finished = await call(`/api/jobs/${submitted.job.id}?wait=20`);
		expect(finished.job.status).toBe("done");
		expect(requests.find((r) => r.method === "POST")?.body).toEqual({
			model: "test/new-image",
			prompt: "fixture image",
			resolution: "2K",
		});
		const doc = JSON.parse(
			readFileSync(join(project, "document.json"), "utf8"),
		);
		expect(doc.assets[0].provenance.params.model).toBe(selected.model.id);
		expect(doc.assets[0].provenance.params.options).toEqual({
			resolution: "2K",
		});
		expect(JSON.stringify(doc)).not.toContain("fake-discovery-key");
	} finally {
		await daemon.stop();
		fake.stop(true);
		for (const n of names) {
			if (old[n] === undefined) delete process.env[n];
			else process.env[n] = old[n];
		}
	}
});

test("ensure hydrates Typecast via real HTTP once per TTL, preserves stale success, isolates accounts and uses selected voice", async () => {
	let key: string | undefined = "fixture-account-a";
	let now = 1000000;
	let fail = false;
	let empty = false;
	let gets = 0;
	const spoken: unknown[] = [];
	const server = Bun.serve({
		port: 0,
		async fetch(req) {
			if (req.method === "POST") {
				spoken.push(await req.json());
				return new Response("fake-wav");
			}
			gets++;
			if (fail) return new Response("error", { status: 503 });
			return Response.json(
				empty
					? []
					: [
							{
								voice_id:
									req.headers.get("X-API-KEY") === "fixture-account-a"
										? "tc_a"
										: "tc_b",
								voice_name: { kor: "이름", eng: "Name" },
								models: [{ version: "ssfm-v31" }],
							},
						],
			);
		},
	});
	try {
		const provider = new TypecastProvider({
			keys: () => key,
			baseUrl: server.url.origin,
		});
		const set = {
			registry: new ProviderRegistry().register(provider),
			catalog: new ModelCatalog(
				ModelCatalog.shipped()
					.forCapability("text_to_speech")
					.filter((m) => m.served_by === "typecast"),
			),
		};
		const dir = tmp();
		const service = new ProviderDiscoveryService(set, dir, () => now);
		expect(service.list()[0]?.models.map((m) => m.provider_model_id)).toEqual([
			"ssfm-v31",
		]);
		const [a, b] = await Promise.all([
			service.ensure("typecast"),
			service.ensure("typecast"),
		]);
		expect(gets).toBe(1);
		expect(a).toEqual(b);
		const cached = await service.ensure("typecast");
		expect(cached.source).toBe("cache");
		expect(gets).toBe(1);
		const model = a.models[0];
		if (!model) throw new Error("missing model");
		const selected = service.select("typecast", model.id, {});
		expect(selected.provider).toBe("typecast");
		expect(selected.provider_model_id).toBe("ssfm-v31");
		expect(selected.discovery_latest).toBe(true);
		const entry = set.catalog.get(selected.id);
		if (!entry) throw new Error("missing selected model");
		const voice = model.options[0]?.values?.[0]?.id;
		if (!voice) throw new Error("missing voice");
		await provider.synthesize(
			{
				model: entry,
				voice: { mode: "preset", name: voice },
				language: "ko",
				lines: [{ key: "a", text: "test", out: join(dir, "test.wav") }],
			},
			{ workDir: dir, allowPaid: true },
		);
		expect(spoken).toEqual([
			{
				voice_id: "tc_a",
				text: "test",
				model: "ssfm-v31",
				language: "kor",
				output: { audio_format: "wav" },
			},
		]);
		fail = true;
		now += 300000;
		const stale = await service.ensure("typecast");
		expect(gets).toBe(2);
		expect(stale.stale).toBe(true);
		expect(stale.checked_at).toBe(a.checked_at);
		expect(stale.models).toEqual(a.models);
		await service.ensure("typecast");
		expect(gets).toBe(2);
		fail = false;
		key = "fixture-account-b";
		const accountB = await service.ensure("typecast");
		expect(gets).toBe(3);
		expect(JSON.stringify(accountB)).not.toContain("tc_a");
		empty = true;
		now += 300000;
		const noVoices = await service.ensure("typecast");
		expect(noVoices.models[0]?.options[0]?.values).toEqual([]);
		expect(noVoices.stale).toBe(false);
		expect(noVoices.complete).toBe(true);
		key = undefined;
		const count = gets;
		const absent = await providerRoute(
			"GET",
			["api", "providers", "typecast"],
			async () => ({}),
			service,
		);
		expect(
			(absent?.provider as { connection: string } | undefined)?.connection,
		).toBe("key_missing");
		expect(gets).toBe(count);
		expect(JSON.stringify(absent)).not.toContain("tc_b");
	} finally {
		server.stop(true);
	}
});

test("ensure ignores late old-account response after the new account finished", async () => {
	let key = "a";
	let release: () => void = () => {};
	const gate = new Promise<void>((r) => (release = r));
	const provider = new TypecastProvider({
		keys: () => key,
		fetch: Object.assign(
			async (_input: RequestInfo | URL, init?: RequestInit) => {
				const account = new Headers(init?.headers).get("X-API-KEY");
				if (account === "a") await gate;
				return Response.json([
					{
						voice_id: `tc_${account}`,
						voice_name: { kor: "이름", eng: "Name" },
						models: [{ version: "ssfm-v31" }],
					},
				]);
			},
			{ preconnect: fetch.preconnect },
		),
	});
	const service = new ProviderDiscoveryService(
		{
			registry: new ProviderRegistry().register(provider),
			catalog: ModelCatalog.shipped(),
		},
		tmp(),
	);
	const old = service.ensure("typecast");
	key = "b";
	const fresh = await service.ensure("typecast");
	release();
	await old;
	expect(service.get("typecast").models).toEqual(fresh.models);
	expect(JSON.stringify(service.get("typecast"))).not.toContain("tc_a");
});

test("selected model retains instruction capability without changing execution params", () => {
	class Fixture extends Provider {
		readonly id = "instruct-fixture";
		readonly label = "Fixture";
		readonly runs = "local" as const;
		readonly capabilities = ["text_to_speech"];
	}
	const shipped = ModelCatalog.shipped().get("qwen3-tts-customvoice-1.7b");
	if (!shipped) throw new Error("missing fixture source");
	const model = { ...shipped, served_by: "instruct-fixture" };
	const set = {
		registry: new ProviderRegistry().register(new Fixture()),
		catalog: new ModelCatalog([model]),
	};
	const service = new ProviderDiscoveryService(set, tmp());
	expect(service.get("instruct-fixture").models[0]?.supports_instruct).toBe(
		true,
	);
	const selected = service.select("instruct-fixture", model.id, {});
	expect(selected.supports_instruct).toBe(true);
	expect(set.catalog.get(selected.id)?.supports_instruct).toBe(true);
	expect(set.catalog.get(selected.id)?.params).toEqual(model.params);
});

test("Stable Audio selected installation and Python survive fresh worker loading without environment overrides", async () => {
	const runtime = tmp();
	const python = join(tmp(), "installed-python");
	for (const file of [
		...stableAudioRuntime.scripts,
		...stableAudioRuntime.weights,
	]) {
		const path = join(runtime, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "fixture");
	}
	writeFileSync(python, "fixture-python");
	const provider = new StableAudioProvider({
		env: { FISHCUT_STABLE_AUDIO_PYTHON: python },
	});
	const model = ModelCatalog.shipped().get("stable-audio-3-medium-music");
	if (!model) throw new Error("missing model");
	const set = {
		registry: new ProviderRegistry().register(provider),
		catalog: new ModelCatalog([model]),
	};
	const service = new ProviderDiscoveryService(set, tmp());
	service.configure(provider.id, { [model.id]: runtime });
	await service.ensure(provider.id);
	const selected = service.select(provider.id, model.id, {
		duration_seconds: 1,
		seed: 7,
	});
	const fresh = loadProviders({ [PROVIDER_SETTINGS_ENV]: service.file });
	const loaded = fresh.catalog.get(selected.id);
	if (!loaded) throw new Error("selected missing");
	expect(loaded.params.local_path).toBe(runtime);
	expect(loaded.params.local_python).toBe(python);
	expect(loaded.params.discovery_options).toEqual({
		duration_seconds: 1,
		seed: 7,
	});
	expect(
		new StableAudioProvider({ env: {} }).inspectModel(loaded).availability,
	).toBe("installed");
	expect(JSON.stringify(selected)).not.toContain(runtime);
	expect(JSON.stringify(selected)).not.toContain(python);
});

describe("server-type providers (#1231)", () => {
	test("only ComfyUI says it needs a server a person starts; the list marks it without calling it", async () => {
		const service = new ProviderDiscoveryService(
			createDefaultProviders(),
			tmp(),
		);
		const rows = service.list();
		expect(rows.filter((r) => r.needs_server).map((r) => r.id)).toEqual([
			"comfyui",
		]);
		// the list is the catalog view: nothing was asked of any server
		expect(rows.find((r) => r.id === "comfyui")?.connection).toBe("unchecked");
	});
});
