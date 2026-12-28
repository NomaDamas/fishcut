// What the daemon asks a server for when the person adds it without naming models (#2590), against servers of this test
// on 127.0.0.1. What it then writes for Pi is in pi-connections.test.ts.
import { afterEach, expect, spyOn, test } from "bun:test";
import { ApiError } from "../src/errors.ts";
import { connectionFetch } from "../src/pi-connection-fetch.ts";
import { findServerModels } from "../src/pi-server-models.ts";

type Reply = (path: string) => Response | undefined;
const servers: { stop(): unknown }[] = [];
afterEach(async () => {
	for (const server of servers.splice(0)) await server.stop();
});

/** A server that answers with `reply` and 404 for the rest, and notes what it was asked. */
function serve(reply: Reply) {
	const asked: { path: string; key: string | null }[] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			const path = new URL(req.url).pathname;
			asked.push({ path, key: req.headers.get("authorization") });
			return reply(path) ?? new Response("not here", { status: 404 });
		},
	});
	servers.push({ stop: () => server.stop(true) });
	return { origin: `http://127.0.0.1:${server.port}`, asked };
}
const at =
	(place: string, body: unknown): Reply =>
	(path) =>
		path === place ? Response.json(body) : undefined;
const find = (baseUrl: string, apiKey?: string) =>
	findServerModels({ baseUrl, ...(apiKey ? { apiKey } : {}) }, connectionFetch);
const refusal = async (work: Promise<unknown>) => {
	const error = await work.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	if (!(error instanceof ApiError)) throw new Error("it was not refused");
	return {
		status: error.status,
		code: error.body.code,
		message: error.body.message,
	};
};
const CHAT = { data: [{ id: "qwen3:8b" }] };

test("an address that has the list is kept as it was given, without its last slash", async () => {
	const { origin, asked } = serve(at("/v1/models", CHAT));
	const found = await find(`${origin}/v1/`);
	expect(found).toEqual({
		baseUrl: `${origin}/v1`,
		models: [
			{
				id: "qwen3:8b",
				name: "qwen3:8b",
				input: ["text"],
				contextWindow: 128_000,
				maxTokens: 16_384,
			},
		],
	});
	expect(asked).toEqual([{ path: "/v1/models", key: null }]);
});

test("a bare address is asked for /models, then /v1/models", async () => {
	// some servers answer an unknown address with 200 and a page or an error object
	for (const page of [
		() => new Response("<!doctype html><title>UI</title>"),
		() => Response.json({ error: "Unexpected endpoint" }),
		() => new Response("no", { status: 500 }),
	]) {
		const { origin, asked } = serve((path) =>
			path === "/v1/models" ? Response.json(CHAT) : page(),
		);
		expect((await find(origin)).baseUrl).toBe(`${origin}/v1`);
		expect(asked.map((a) => a.path)).toEqual(["/models", "/v1/models"]);
	}
	// a path of the person's own stays in front
	const behind = serve(at("/llm/v1/models", CHAT));
	expect((await find(`${behind.origin}/llm`)).baseUrl).toBe(
		`${behind.origin}/llm/v1`,
	);
});

test("Ollama's own list is asked last, and conversations go to its /v1", async () => {
	const { origin, asked } = serve(
		at("/api/tags", {
			models: [
				{ name: "llama3:8b", model: "llama3:8b", size: 1 },
				{ name: "nomic-embed-text:latest", model: "nomic-embed-text:latest" },
			],
		}),
	);
	for (const given of [origin, `${origin}/v1`]) {
		const found = await find(given);
		expect(found.baseUrl).toBe(`${origin}/v1`);
		expect(found.models.map((m) => m.id)).toEqual(["llama3:8b"]);
	}
	expect(asked.map((a) => a.path)).toEqual([
		"/models",
		"/v1/models",
		"/api/tags",
		"/v1/models",
		"/api/tags",
	]);
});

test("only chat models are taken, with the context the server says when it makes sense", async () => {
	const { origin } = serve(
		at("/v1/models", {
			data: [
				{ id: "openrouter-like", context_length: 200_000 },
				{ id: "vllm-like", max_model_len: 32_768 },
				{ id: "lmstudio-like", max_context_length: 8_192 },
				{ id: "odd-context", context_length: -1 },
				{ id: "text-context", context_length: "4096" },
				{ id: "gpt-4o-mini-tts" },
				{ id: "tts-1" },
				{ id: "whisper-large-v3" },
				{ id: "text-embedding-3-small" },
				{ id: "bge-reranker-v2" },
				{ id: "omni-moderation-latest" },
				{ id: "wattson-7b" },
				{ id: "vllm-like" },
				{ id: "" },
				{ id: 7 },
				{ id: "a".repeat(257) },
				{ id: "line\nbreak" },
				null,
			],
		}),
	);
	const { models } = await find(`${origin}/v1`);
	expect(models.map((m) => [m.id, m.contextWindow, m.maxTokens])).toEqual([
		["openrouter-like", 200_000, 16_384],
		["vllm-like", 32_768, 16_384],
		// never more than half of the window
		["lmstudio-like", 8_192, 4_096],
		["odd-context", 128_000, 16_384],
		["text-context", 128_000, 16_384],
		["wattson-7b", 128_000, 16_384],
	]);
});

test("a long list is cut at 500 models, and an answer over 2 MiB is not read", async () => {
	const many = Array.from({ length: 900 }, (_, i) => ({ id: `m${i}` }));
	const long = serve(at("/v1/models", { data: many }));
	expect((await find(`${long.origin}/v1`)).models).toHaveLength(500);
	const huge = serve(
		at("/v1/models", { data: [{ id: "m", note: "x".repeat(2 ** 21) }] }),
	);
	expect(await refusal(find(`${huge.origin}/v1`))).toMatchObject({
		code: "agent_provider_no_models",
	});
});

test("the key goes to the given server only: a redirect is not followed", async () => {
	const other = serve(at("/v1/models", CHAT));
	const { origin, asked } = serve(() =>
		Response.redirect(`${other.origin}/v1/models`, 307),
	);
	expect(await refusal(find(origin, "typed-key"))).toMatchObject({
		status: 422,
		code: "agent_provider_no_models",
	});
	expect(asked).toEqual(
		["/models", "/v1/models", "/api/tags"].map((path) => ({
			path,
			key: "Bearer typed-key",
		})),
	);
	expect(other.asked).toEqual([]);
});

test("a server that wants another key, or any key, says so", async () => {
	for (const status of [401, 403]) {
		const { origin } = serve(() => new Response("typed-key?", { status }));
		const wrong = await refusal(find(origin, "typed-key"));
		expect(wrong).toMatchObject({
			status: 422,
			code: "agent_provider_key_refused",
			message: "서버가 API 키를 받아들이지 않았습니다. 키를 확인해 주세요.",
		});
		expect(await refusal(find(origin))).toMatchObject({
			code: "agent_provider_key_refused",
			message: "이 서버는 API 키가 필요합니다. 키를 넣고 다시 시도하세요.",
		});
	}
	// the web page in front wants a sign-in, the list does not
	const front = serve((path) =>
		path === "/v1/models"
			? Response.json(CHAT)
			: new Response("sign in", { status: 401 }),
	);
	expect((await find(front.origin, "typed-key")).models).toHaveLength(1);
});

test("a server without a chat model, and one that does not answer, are told apart", async () => {
	for (const list of [
		{ data: [] },
		{ models: [] },
		{ data: [{ id: "text-embedding-3-small" }] },
	]) {
		// its other addresses want a key: the empty list is still what there is to say
		const { origin } = serve((path) =>
			path === "/v1/models"
				? Response.json(list)
				: new Response("", { status: 401 }),
		);
		expect(await refusal(find(origin))).toMatchObject({
			status: 422,
			code: "agent_provider_no_models",
		});
	}
	const gone = serve(() => undefined);
	await servers.pop()?.stop();
	const silent = await refusal(find(gone.origin));
	expect(silent).toMatchObject({
		status: 422,
		code: "agent_provider_unreachable",
	});
	expect(silent.message).toMatch(/^서버에 연결하지 못했습니다\(\w+\)\. /);
});

test("each request may take 5 seconds, and a test never calls another computer", async () => {
	const { origin } = serve(() => undefined);
	const timeout = spyOn(AbortSignal, "timeout");
	const saved = process.env.FISHCUT_API_FAKE_ONLY;
	try {
		await refusal(find(origin));
		expect(timeout.mock.calls).toEqual([[5_000], [5_000], [5_000]]);
		process.env.FISHCUT_API_FAKE_ONLY = "1";
		expect(await refusal(find("https://models.example.com"))).toMatchObject({
			code: "agent_provider_unreachable",
		});
	} finally {
		timeout.mockRestore();
		if (saved === undefined) delete process.env.FISHCUT_API_FAKE_ONLY;
		else process.env.FISHCUT_API_FAKE_ONLY = saved;
	}
});
