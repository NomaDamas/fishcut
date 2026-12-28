// Adding a server without naming its models, and removing a connection (#2590), over the daemon's own routes with Pi's
// real runtime. Pi's folder is a temporary one, the servers are this test's own, and OpenAI is a function that notes what
// it was asked.
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxProvider,
	InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { PiAgentProvider } from "@fishcut/core/agent";
import { Daemon } from "../src/daemon.ts";
import { PiAgentHost } from "../src/pi-agent.ts";
import type { ConnectionFetch } from "../src/pi-connection-fetch.ts";

const root = mkdtempSync(join("/tmp", "fc-connect."));
const pi = join(root, "pi");
const MODELS = join(pi, "models.json");
const AUTH = join(pi, "auth.json");
const SET = {
	PI_CODING_AGENT_DIR: pi,
	PI_OFFLINE: "1",
	FISHCUT_TEST_SERVER_KEY: "env-key",
} as const;
const saved = Object.fromEntries(
	Object.keys(SET).map((name) => [name, process.env[name]]),
);

/** The server a person adds: its list, the key it wants, what it was asked, and where conversations were sent. */
const llm = {
	list: { data: [{ id: "qwen3:8b" }] } as unknown,
	key: undefined as string | undefined,
	asked: [] as (string | null)[],
	talks: [] as string[],
};
/** OpenAI's sign-in host. */
const openai = {
	endpoint: "https://auth.openai.com/oauth/revoke",
	answer: () => new Response(null, { status: 200 }),
	asked: [] as { url: string; body?: Record<string, string>; auth: unknown }[],
};
const outside: ConnectionFetch = async (url, init) => {
	if (url.startsWith("http://127.0.0.1:")) return fetch(url, init);
	const sent = init?.body as URLSearchParams | undefined;
	openai.asked.push({
		url,
		...(sent ? { body: Object.fromEntries(sent) } : {}),
		// what is on this computer at that moment
		auth: readJson(AUTH),
	});
	return url.endsWith("/.well-known/openid-configuration")
		? Response.json({ revocation_endpoint: openai.endpoint })
		: openai.answer();
};
const readJson = (path: string) =>
	existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
const stored = () =>
	[MODELS, AUTH].map((path) =>
		existsSync(path) ? readFileSync(path, "utf8") : undefined,
	);

let server: ReturnType<typeof Bun.serve>;
let daemon: Daemon;
beforeAll(() => {
	Object.assign(process.env, SET);
	mkdirSync(join(root, "web"));
	server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			const { pathname } = new URL(req.url);
			if (req.method === "POST") {
				llm.talks.push(pathname);
				return new Response("{}", { status: 404 });
			}
			const key = req.headers.get("authorization");
			llm.asked.push(key);
			if (llm.key && key !== `Bearer ${llm.key}`)
				return new Response("", { status: 401 });
			return pathname === "/v1/models"
				? Response.json(llm.list)
				: new Response("", { status: 404 });
		},
	});
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		webDir: join(root, "web"),
		gitSha: "test",
		channelSync: { auto: false },
		piConnections: { fetch: outside },
	});
	daemon.start();
});
beforeEach(() => {
	rmSync(pi, { recursive: true, force: true });
	mkdirSync(pi);
	llm.list = { data: [{ id: "qwen3:8b" }] };
	llm.key = undefined;
	llm.asked = [];
	llm.talks = [];
	openai.asked = [];
	openai.endpoint = "https://auth.openai.com/oauth/revoke";
	openai.answer = () => new Response(null, { status: 200 });
});
afterAll(async () => {
	await daemon.stop();
	server.stop(true);
	for (const [name, value] of Object.entries(saved))
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	rmSync(root, { recursive: true, force: true });
});

const PROVIDERS = "/api/agent/providers";
async function ask(method: string, path: string, body?: unknown) {
	const res = await fetch(`http://localhost${path}`, {
		method,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
		unix: daemon.socketPath,
	});
	return {
		status: res.status,
		body: (await res.json()) as {
			providers?: PiAgentProvider[];
			catalog?: { models: { id: string }[]; model: string | null };
			revoked?: boolean;
			error?: { code: string; message: string };
		},
	};
}
const register = (body: unknown) => ask("POST", PROVIDERS, body);
const address = () => `http://127.0.0.1:${server.port}`;
/** Adds the test's server the way the settings screen does. */
const add = (more: object = {}) =>
	register({
		id: "home-server",
		name: "집 서버",
		base_url: address(),
		discover_models: true,
		...more,
	});
const home = () => readJson(MODELS)?.providers["home-server"];

test("a server needs its address alone: it is connected, and its models can be used at once", async () => {
	const added = await add();
	expect(added.status).toBe(200);
	expect(
		added.body.providers?.find((provider) => provider.id === "home-server"),
	).toMatchObject({
		name: "집 서버",
		base_url: `${address()}/v1`,
		configured: true,
		built_in: false,
		auth_kind: "api_key",
		connect: ["api_key"],
		models: [{ id: "qwen3:8b", label: "qwen3:8b", api: "openai-completions" }],
	});
	expect(added.body.catalog?.models.map((model) => model.id)).toContain(
		"home-server/qwen3:8b",
	);
	expect(home()).toEqual({
		name: "집 서버",
		baseUrl: `${address()}/v1`,
		api: "openai-completions",
		models: [
			{
				id: "qwen3:8b",
				name: "qwen3:8b",
				input: ["text"],
				contextWindow: 128_000,
				maxTokens: 16_384,
			},
		],
		// Pi does not use a server that has no key at all
		apiKey: "not-needed",
	});
	expect(readJson(AUTH)?.["home-server"]).toBeUndefined();
	expect(new Set(llm.asked)).toEqual(new Set([null]));
});

test("looking again adds and drops models, and keeps what the person set for the others", async () => {
	await add();
	const config = readJson(MODELS);
	const [model] = config.providers["home-server"].models;
	Object.assign(model, { contextWindow: 40_000, reasoning: true });
	config.providers["home-server"].models.push({ id: "gone" });
	writeFileSync(MODELS, JSON.stringify(config));
	llm.list = { data: [{ id: "new" }, { id: "qwen3:8b" }] };
	llm.asked = [];
	const again = await register({ id: "home-server", discover_models: true });
	expect(again.status).toBe(200);
	expect(home().models).toEqual([
		expect.objectContaining({ id: "new", contextWindow: 128_000 }),
		expect.objectContaining({
			id: "qwen3:8b",
			contextWindow: 40_000,
			reasoning: true,
		}),
	]);
	expect(home()).toMatchObject({ name: "집 서버", apiKey: "not-needed" });
	// the stand-in key is Pi's need, not the server's
	expect(llm.asked).toEqual([null]);
});

test("a server keeps its address when its API is not one of OpenAI's, and conversations reach it", async () => {
	const base = address();
	const v1 = `${base}/v1`;
	const claude = { api: "anthropic-messages" };
	const models = [{ id: "gone" }];
	// what is stored, what is sent, the address after, and where a conversation then goes
	const cases: [object | undefined, object, string, string][] = [
		[{ baseUrl: base, ...claude, models }, {}, base, "/v1/messages"],
		// its address typed again, and typed the way the OpenAI APIs have it
		[
			{ baseUrl: base, ...claude, models },
			{ base_url: base },
			base,
			"/v1/messages",
		],
		[
			{ baseUrl: base, ...claude, models },
			{ base_url: v1 },
			base,
			"/v1/messages",
		],
		// only its models name the API, and a new one gets it too
		[
			{ baseUrl: base, models: [{ id: "gone", ...claude }] },
			{},
			base,
			"/v1/messages",
		],
		[{ baseUrl: base, ...claude }, {}, base, "/v1/messages"],
		// new, moved from another place, or with an address that never worked
		[undefined, { base_url: base, ...claude }, base, "/v1/messages"],
		[
			{ baseUrl: "http://127.0.0.1:9", ...claude, models },
			{ base_url: base },
			base,
			"/v1/messages",
		],
		[
			{ baseUrl: v1, ...claude, models },
			{ base_url: base },
			base,
			"/v1/messages",
		],
		// the OpenAI APIs are where the list is
		[
			{ baseUrl: base, api: "openai-responses", models },
			{},
			v1,
			"/v1/responses",
		],
		[
			{ baseUrl: v1, api: "openai-completions", models },
			{ base_url: base },
			v1,
			"/v1/chat/completions",
		],
		[undefined, { base_url: base }, v1, "/v1/chat/completions"],
	];
	for (const [entry, sent, after, talk] of cases) {
		const what = JSON.stringify([entry, sent]);
		writeFileSync(
			MODELS,
			JSON.stringify({
				providers: entry
					? { "home-server": { apiKey: "not-needed", ...entry } }
					: {},
			}),
		);
		const looked = await register({
			id: "home-server",
			discover_models: true,
			...sent,
		});
		expect(looked.status, what).toBe(200);
		expect(home().baseUrl, what).toBe(after);
		expect(home().models, what).toMatchObject([{ id: "qwen3:8b" }]);
		const runtime = await ModelRuntime.create({ allowModelNetwork: false });
		const model = runtime.getModel("home-server", "qwen3:8b");
		if (!model) throw new Error(`no model after ${what}`);
		llm.talks = [];
		await runtime.completeSimple(
			model,
			{ messages: [{ role: "user", content: "hi", timestamp: 0 }] },
			{ maxRetries: 0 },
		);
		expect(llm.talks, what).toEqual([talk]);
	}
});

test("a real key wins over the stand-in, is asked with later, and can be taken away", async () => {
	await add();
	llm.key = "real-key";
	const refused = await register({ id: "home-server", discover_models: true });
	expect(refused.body.error?.code).toBe("agent_provider_key_refused");
	const keyed = await register({ id: "home-server", api_key: "real-key" });
	expect(keyed.status).toBe(200);
	expect(home().apiKey).toBeUndefined();
	expect(readJson(AUTH)["home-server"]).toEqual({
		type: "api_key",
		key: "real-key",
	});
	llm.asked = [];
	expect(
		(await register({ id: "home-server", discover_models: true })).status,
	).toBe(200);
	expect(llm.asked).toEqual(["Bearer real-key"]);
	expect(home().apiKey).toBeUndefined();

	llm.key = undefined;
	llm.asked = [];
	const cleared = await register({
		id: "home-server",
		clear_api_key: true,
		discover_models: true,
	});
	expect(cleared.status).toBe(200);
	expect(llm.asked).toEqual([null]);
	expect(home().apiKey).toBe("not-needed");
	expect(readJson(AUTH)["home-server"]).toBeUndefined();
	expect(JSON.stringify([keyed, cleared]).includes("real-key")).toBe(false);
});

test("a key given with a new server is stored in auth.json only, and is asked with", async () => {
	llm.key = "real-key";
	expect((await add({ api_key: "real-key" })).status).toBe(200);
	expect(new Set(llm.asked)).toEqual(new Set(["Bearer real-key"]));
	expect(home().apiKey).toBeUndefined();
	expect(readJson(AUTH)["home-server"].key).toBe("real-key");
});

test("a stored key that Pi reads from the environment is read by Pi, not by us", async () => {
	const key = "$FISHCUT_TEST_SERVER_KEY";
	const named = await register({
		id: "home-server",
		base_url: `${address()}/v1`,
		api: "openai-completions",
		api_key: key,
		models: [{ id: "typed" }],
	});
	expect(named.status).toBe(200);
	const again = await register({ id: "home-server", discover_models: true });
	expect(again.status).toBe(200);
	expect(llm.asked).toEqual(["Bearer env-key"]);
	expect(readJson(AUTH)["home-server"].key).toBe(key);
	expect(home().models.map((model: { id: string }) => model.id)).toEqual([
		"qwen3:8b",
	]);
});

test("nothing is written when the models are not found or the request is wrong", async () => {
	await add();
	const before = stored();
	const wrong = async (body: object, code: string, asks: boolean) => {
		llm.asked = [];
		const refused = await register(body);
		expect(refused.body.error?.code).toBe(code);
		expect(refused.status).toBe(code === "bad_params" ? 400 : 422);
		expect(refused.body.error?.message).toMatch(/[가-힣]/);
		expect(stored()).toEqual(before);
		expect(llm.asked.length > 0).toBe(asks);
	};
	const other = { id: "other", base_url: address(), discover_models: true };
	llm.key = "real-key";
	await wrong(other, "agent_provider_key_refused", true);
	await wrong(
		{ ...other, api_key: "wrong-key" },
		"agent_provider_key_refused",
		true,
	);
	llm.key = undefined;
	llm.list = { data: [] };
	await wrong(other, "agent_provider_no_models", true);
	await wrong(
		{ id: "home-server", discover_models: true },
		"agent_provider_no_models",
		true,
	);
	await wrong(
		{ ...other, base_url: "http://127.0.0.1:9" },
		"agent_provider_unreachable",
		false,
	);
	// a key Pi would expand is not expanded here, and is not sent as it is either
	for (const api_key of [
		"!cat secret",
		"$FISHCUT_TEST_SERVER_KEY",
		"a-$" + "{FISHCUT_TEST_SERVER_KEY}",
		"a$$b",
	])
		await wrong({ ...other, api_key }, "bad_params", false);
	await wrong({ ...other, models: [{ id: "m" }] }, "bad_params", false);
	await wrong({ ...other, discover_models: "yes" }, "bad_params", false);
	await wrong({ id: "other", discover_models: true }, "bad_params", false);
	await wrong({ ...other, id: "openai" }, "bad_params", false);
	await wrong({ id: "other", base_url: address() }, "bad_params", false);
	await wrong({ ...other, discover_models: false }, "bad_params", false);
});

/** What Pi itself says is wrong with the two files, as its CLI shows at every start. */
const piSays = async () =>
	(await ModelRuntime.create({ allowModelNetwork: false })).getError();

test("a key for a service Pi ships is stored in auth.json alone, and Pi has nothing to say about it", async () => {
	// a person's own file: rewriting it would lose the comment
	const own = `{ // mine
  "providers": {"home-server": {"baseUrl": "${address()}/v1", "api": "openai-completions",
    "apiKey": "not-needed", "models": [{"id": "qwen3:8b"}]}}}`;
	for (const before of [undefined, own]) {
		if (before) writeFileSync(MODELS, before);
		for (const [key, auth] of [
			[{ api_key: "typed" }, { anthropic: { type: "api_key", key: "typed" } }],
			[{ clear_api_key: true }, {}],
		] as const) {
			const saved = await register({ id: "anthropic", ...key });
			expect(saved.status).toBe(200);
			expect(stored()[0]).toBe(before);
			expect(readJson(AUTH)).toEqual(auth);
			expect(await piSays()).toBeUndefined();
		}
	}
	// the empty entry of an earlier version goes away with the next key
	writeFileSync(MODELS, '{"providers": {"anthropic": {}}}');
	expect(await piSays()).toContain('Provider "anthropic"');
	expect((await register({ id: "anthropic", api_key: "typed" })).status).toBe(
		200,
	);
	expect(readJson(MODELS)).toEqual({ providers: {} });
	expect(await piSays()).toBeUndefined();
});

test("a registration Pi reports an error about is refused, and both files stay as they were", async () => {
	const refused = async (body: object) => {
		const before = [...stored(), await piSays()];
		const answer = await register(body);
		expect(answer.status).toBe(422);
		expect(answer.body.error?.code).toBe("agent_provider_invalid");
		expect([...stored(), await piSays()]).toEqual(before);
	};
	await add();
	writeFileSync(AUTH, JSON.stringify({ groq: { type: "api_key", key: "k" } }));
	// Pi takes no entry that says a name only
	await refused({ id: "anthropic", name: "Mine" });
	await refused({ id: "anthropic", name: "Mine", api_key: "typed" });
	// Pi would read nothing at all from the file, so every other server would be gone too
	const wrong = { id: "gpt-x", compat: { supportsStore: "yes" } };
	await refused({ id: "openai", models: [wrong] });

	// an error about another provider is not the fault of this registration: not one that was there before, and not one
	// that Pi only sees now that it can read the file again
	const config = readJson(MODELS);
	const [model] = config.providers["home-server"].models;
	for (const contextWindow of [1000, "wrong"]) {
		config.providers.groq = {};
		model.contextWindow = contextWindow;
		writeFileSync(MODELS, JSON.stringify(config));
		expect((await piSays())?.includes('Provider "groq"')).toBe(
			contextWindow === 1000,
		);
		const fine = await register({ id: "home-server", models: [{ id: "m" }] });
		expect(fine.status).toBe(200);
		expect(home().models).toEqual([{ id: "m" }]);
		expect(await piSays()).toContain('Provider "groq"');
	}
});

test("a change waits for the token refresh of a conversation that began before the last change", async () => {
	const memory = () =>
		ModelRuntime.create({
			credentials: new InMemoryCredentialStore(),
			modelsPath: null,
			refreshOnCreate: false,
		});
	const fake = fauxProvider({ provider: "fixture", models: [{ id: "m" }] });
	const old = await memory();
	old.registerNativeProvider(fake.provider);
	await old.setRuntimeApiKey("fixture", "fixture-only");
	await old.refresh({ allowNetwork: false, providers: ["fixture"] });
	const talk = Promise.withResolvers<void>();
	fake.setResponses([
		async () => {
			await talk.promise;
			return fauxAssistantMessage("done");
		},
	]);
	const runtimes = [old];
	const host = new PiAgentHost(
		join(root, "old-conversation"),
		async () => runtimes.shift() ?? (await memory()),
	);
	try {
		await host.prompt("a", { text: "hi", model: "fixture/m" }, []);
		expect(host.isRunning("a")).toBe(true);
		const [groq, xai] = [
			{ type: "api_key", key: "g" },
			{ type: "api_key", key: "x" },
		];
		writeFileSync(AUTH, JSON.stringify({ groq, xai }));
		await host.removeProvider("groq");
		const refresh = Promise.withResolvers<void>();
		spyOn(old, "settleCredentialWrites").mockReturnValue(refresh.promise);
		const change = host.removeProvider("xai");
		await Bun.sleep(50);
		expect(readJson(AUTH)).toEqual({ xai });
		refresh.resolve();
		await change;
		expect(readJson(AUTH)).toEqual({});
	} finally {
		talk.resolve();
		await host.dispose();
	}
});

const NEVER = 4102444800000; // 2100-01-01: no refresh is due
const signedIn = (more: object = {}) => ({
	type: "oauth",
	access: "secret-access",
	refresh: "secret-refresh",
	expires: NEVER,
	...more,
});
const remove = async (id: string, credential: unknown) => {
	writeFileSync(AUTH, JSON.stringify({ [id]: credential }));
	const answer = await ask("DELETE", `${PROVIDERS}/${id}`);
	expect(answer.status).toBe(200);
	expect(readJson(AUTH)[id]).toBeUndefined();
	expect(JSON.stringify(answer.body).includes("secret-")).toBe(false);
	return answer.body;
};

test("removing a ChatGPT sign-in deletes it here first, then ends it at OpenAI", async () => {
	const answer = await remove("openai", signedIn({ clientId: "issued" }));
	expect(answer.revoked).toBe(true);
	expect(openai.asked).toEqual([
		{
			url: "https://auth.openai.com/.well-known/openid-configuration",
			auth: {},
		},
		{
			url: "https://auth.openai.com/oauth/revoke",
			body: {
				token: "secret-refresh",
				token_type_hint: "refresh_token",
				client_id: "issued",
			},
			auth: {},
		},
	]);
});

test("a key typed over a ChatGPT sign-in takes its place and ends it at OpenAI", async () => {
	writeFileSync(
		AUTH,
		JSON.stringify({ openai: signedIn({ clientId: "issued" }) }),
	);
	const answer = await register({ id: "openai", api_key: "typed" });
	expect(answer.status).toBe(200);
	expect(answer.body.revoked).toBe(true);
	expect(answer.body.providers?.find((p) => p.id === "openai")).toMatchObject({
		configured: true,
		auth_kind: "api_key",
	});
	expect(readJson(AUTH).openai).toEqual({ type: "api_key", key: "typed" });
	expect(openai.asked.at(-1)?.body?.token).toBe("secret-refresh");
	openai.asked = [];
	// a key over a key ends nothing
	const again = await register({ id: "openai", api_key: "another" });
	expect(again.body).not.toHaveProperty("revoked");
	expect(openai.asked).toEqual([]);
});

test("an OpenAI API key profile can coexist with the ChatGPT subscription profile", async () => {
	writeFileSync(
		AUTH,
		JSON.stringify({ openai: signedIn({ clientId: "issued" }) }),
	);
	const answer = await register({ id: "openai-api", api_key: "typed" });
	expect(answer.status).toBe(200);
	expect(readJson(AUTH)).toMatchObject({
		openai: { type: "oauth" },
		"openai-api": { type: "api_key", key: "typed" },
	});
	expect(answer.body.providers?.find((p) => p.id === "openai")).toMatchObject({
		configured: true,
		auth_kind: "subscription",
	});
	expect(
		answer.body.providers?.find((p) => p.id === "openai-api"),
	).toMatchObject({
		name: "OpenAI API",
		configured: true,
		auth_kind: "api_key",
		built_in: true,
	});
	expect(readJson(MODELS).providers["openai-api"]).toMatchObject({
		name: "OpenAI API",
		baseUrl: "https://api.openai.com/v1",
		api: "openai-responses",
	});
	const apiModels = readJson(MODELS).providers["openai-api"].models as {
		id: string;
		inputLimits?: Record<string, unknown>;
	}[];
	expect(apiModels.find((model) => model.id === "chat-latest")).toMatchObject({
		contextWindow: 400_000,
		maxTokens: 128_000,
		cost: { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 0 },
	});
	const gpt5 = apiModels.find((model) => model.id === "gpt-5");
	if (!gpt5) throw new Error("gpt-5 was not copied to the API profile");
	expect(gpt5).toMatchObject({ thinkingLevelMap: { high: "high" } });
	expect(gpt5.inputLimits).toMatchObject({ maxRequestBytes: 536870912 });
});

test("an OpenAI API key profile does not inherit a custom ChatGPT address", async () => {
	writeFileSync(
		MODELS,
		JSON.stringify({
			providers: {
				openai: { baseUrl: "https://proxy.example.com/v1" },
			},
		}),
	);
	const answer = await register({ id: "openai-api", api_key: "typed" });
	expect(answer.status).toBe(200);
	expect(readJson(MODELS).providers["openai-api"]).toMatchObject({
		baseUrl: "https://api.openai.com/v1",
	});
});

test("the OpenAI API profile rejects a custom address", async () => {
	const answer = await register({
		id: "openai-api",
		base_url: "https://proxy.example.com/v1",
		api_key: "typed",
	});
	expect(answer.status).toBe(400);
	expect(answer.body.error?.message).toContain("공식 API 프로필");
});

test("the model list names each provider and says when the ChatGPT plan pays", async () => {
	const providers = async (credential: unknown) => {
		writeFileSync(AUTH, JSON.stringify({ openai: credential }));
		const { body } = await ask("GET", "/api/agent/models");
		return (body as { providers?: Record<string, unknown> }).providers;
	};
	expect((await providers(signedIn({ clientId: "issued" })))?.openai).toEqual({
		name: "OpenAI",
		chatgpt_plan: true,
	});
	expect((await providers({ type: "api_key", key: "typed" }))?.openai).toEqual({
		name: "OpenAI",
	});
});

test("the connection stays removed when OpenAI cannot be asked, and the answer says so", async () => {
	const session = signedIn({ clientId: "issued" });
	openai.answer = () => new Response("secret-refresh?", { status: 503 });
	expect((await remove("openai", session)).revoked).toBe(false);
	openai.answer = () => {
		throw new Error("offline");
	};
	expect((await remove("openai", session)).revoked).toBe(false);
	// asked once each time
	expect(openai.asked.filter((asked) => asked.body)).toHaveLength(2);
});

test("the token goes to OpenAI's sign-in host only", async () => {
	for (const endpoint of [
		"https://auth.openai.com.example.com/revoke",
		"https://auth.openai.com@example.com/revoke",
		"https://auth.openai.com:8443/revoke",
		"http://auth.openai.com/revoke",
		"not an address",
	]) {
		openai.asked = [];
		openai.endpoint = endpoint;
		expect(
			(await remove("openai", signedIn({ clientId: "issued" }))).revoked,
		).toBe(false);
		expect(openai.asked.map((asked) => asked.url)).toEqual([
			"https://auth.openai.com/.well-known/openid-configuration",
		]);
	}
});

test("nothing is asked when there is no ChatGPT sign-in to end", async () => {
	for (const [id, credential] of [
		["openai", { type: "api_key", key: "typed" }],
		["openai", signedIn()],
		["anthropic", signedIn({ clientId: "issued" })],
	] as const)
		expect(await remove(id, credential)).not.toHaveProperty("revoked");
	expect(openai.asked).toEqual([]);
});
