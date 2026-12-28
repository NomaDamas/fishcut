// Which models a picker offers, and that the ones that came out after this build reach it (#2894).
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelsStoreEntry } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { currentModels } from "../src/current-models.ts";
import { PiAgentHost, runtimeErrorOf } from "../src/pi-agent.ts";
import { PiModelLists } from "../src/pi-model-lists.ts";

const of = (provider: string, ...ids: string[]) =>
	ids.map((id) => ({ provider, id }));
const offered = (provider: string, ...ids: string[]) =>
	currentModels(of(provider, ...ids)).map((m) => m.id);

test("a line keeps its newest model and the one before it of the same generation, newest first", () => {
	expect(
		offered(
			"anthropic",
			"claude-haiku-4-5",
			"claude-haiku-5-5",
			"claude-opus-4-8",
			"claude-opus-5",
			"claude-opus-5-5",
			"claude-opus-5-6",
		),
	).toEqual(["claude-haiku-5-5", "claude-opus-5-6", "claude-opus-5-5"]);
	// GitHub Copilot writes the same names with a dot
	expect(
		offered("github-copilot", "claude-opus-4.8", "claude-opus-5.6"),
	).toEqual(["claude-opus-5.6"]);
	// 5.10 is newer than 5.9
	expect(offered("anthropic", "claude-opus-5-10", "claude-opus-5-9")).toEqual([
		"claude-opus-5-10",
		"claude-opus-5-9",
	]);
});

test("models for one trade, dated copies, aliases and ended lines are left out", () => {
	expect(
		offered(
			"openai",
			"chat-latest",
			"gpt-4o",
			"gpt-4o-2024-08-06",
			"gpt-5.4-mini",
			"gpt-5.5",
			"gpt-6-cyber",
			"gpt-6.3-astra",
			"gpt-6.3-astra-healthcare",
			"gpt-daybreak-red-latest",
			"o3",
			"o4-mini",
		),
	).toEqual(["gpt-6.3-astra"]);
	expect(
		offered("anthropic", "claude-opus-6-20270301", "claude-opus-6"),
	).toEqual(["claude-opus-6"]);
	// a dated ID that is the only name of its model is not a copy
	expect(offered("anthropic", "claude-opus-6-20270301")).toEqual([
		"claude-opus-6-20270301",
	]);
});

test("a model nobody has heard of yet is offered, and a new generation of one line hides no other line", () => {
	expect(
		offered(
			"openai",
			"gpt-6.1-terra",
			"gpt-6.3-astra",
			"gpt-7-astra",
			"gpt-7-nova",
			"orchid",
		),
	).toEqual(["gpt-6.1-terra", "gpt-7-astra", "gpt-7-nova", "orchid"]);
	// a line that ended may come back
	expect(
		offered("openai", "gpt-5.4-mini", "gpt-5.5", "gpt-7", "gpt-7-mini", "o5"),
	).toEqual(["gpt-7-mini", "gpt-7", "o5"]);
});

test("another service, a server of the person's and what they chose are left as they are", () => {
	const all = of("openrouter", "openai/gpt-4o", "openai/gpt-6.3-astra");
	const own = of("my-server", "gpt-4o", "healthcare-7b");
	expect(currentModels([...all, ...own])).toEqual([...all, ...own]);
	const models = of("anthropic", "claude-opus-4-8", "claude-opus-5-6");
	expect(currentModels(models, (m) => m.id === "claude-opus-4-8")).toEqual([
		...models.toReversed(),
	]);
});

test("of what Pi ships, every connected service still offers something and no dated or trade model", () => {
	for (const id of ["anthropic", "openai", "github-copilot", "google", "xai"]) {
		const shipped = builtinProviders()
			.find((p) => p.id === id)
			?.getModels();
		if (!shipped) throw new Error(`Pi no longer ships ${id}`);
		const left = currentModels(shipped).map((m) => m.id);
		expect(left.length).toBeGreaterThan(0);
		expect(left.length).toBeLessThan(shipped.length);
		expect(
			left.filter((m) => /healthcare|cyber|-latest$|\d{8}$/.test(m)),
		).toEqual([]);
	}
});

test("a ChatGPT account whose plan other apps may not use is told so, with what to do", () => {
	const said = runtimeErrorOf(
		'OpenAI API error (403): {"code":"subscription_sharing_user_not_eligible","message":"The ChatGPT user is not eligible for subscription sharing.","param":null}',
	);
	expect(said).toContain("다른 계정이나 워크스페이스로 다시 로그인");
	expect(said).toContain("다른 서비스의 모델을 고르거나");
	expect(said).toEndWith("(subscription_sharing_user_not_eligible)");
	expect(said).not.toContain("{");
});

test("an OpenAI API account without credits gets a billing explanation", () => {
	const said = runtimeErrorOf(
		"OpenAI API error (429): You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.",
	);
	expect(said).toContain("OpenAI API 크레딧이 없어 요청하지 못했습니다");
	expect(said).toContain(
		"https://platform.openai.com/settings/organization/billing/",
	);
	expect(said).toEndWith("(openai_api_no_credits)");
	expect(said).not.toContain("You have no credits remaining");
	expect(runtimeErrorOf("insufficient_quota", "openai-api")).toContain(
		"OpenAI API 크레딧이 없어 요청하지 못했습니다",
	);
});

test("a non-OpenAI quota error keeps its provider-neutral explanation", () => {
	const said = runtimeErrorOf("Anthropic error: insufficient_quota");
	expect(said).not.toContain("OpenAI API 크레딧");
	expect(said).toContain("insufficient_quota");
});

let root: string;
let env: Record<string, string | undefined>;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "fc-current-models-"));
	mkdirSync(join(root, "pi"));
	const names = ["PI_CODING_AGENT_DIR", "PI_OFFLINE", "ANTHROPIC_API_KEY"];
	env = Object.fromEntries(names.map((name) => [name, process.env[name]]));
	process.env.PI_CODING_AGENT_DIR = join(root, "pi");
	delete process.env.PI_OFFLINE;
	delete process.env.ANTHROPIC_API_KEY;
	writeFileSync(
		join(root, "pi", "auth.json"),
		JSON.stringify({ anthropic: { type: "api_key", key: "fixture-secret" } }),
	);
});
afterEach(() => {
	for (const [name, value] of Object.entries(env))
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	rmSync(root, { recursive: true, force: true });
});

const NEW_MODEL = {
	id: "claude-opus-99",
	name: "Claude Opus 99",
	api: "anthropic-messages",
	baseUrl: "https://api.anthropic.com",
	reasoning: true,
	input: ["text"],
	cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 1000,
	maxTokens: 100,
};
const listed = (...models: object[]) =>
	Response.json(models, {
		headers: { "last-modified": "Fri, 01 Jan 2100 00:00:00 GMT" },
	});

/** Pi's list server, answering with one more model than any Pi ships. */
function listServer(answer: () => Response = () => listed(NEW_MODEL)) {
	const asked: { path: string; headers: string }[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch(request) {
			asked.push({
				path: new URL(request.url).pathname,
				headers: JSON.stringify([...request.headers]),
			});
			return answer();
		},
	});
	return { asked, url: server.url.href, stop: () => server.stop(true) };
}
const hostOf = (modelListUrl: string) =>
	new PiAgentHost(join(root, "data"), undefined, undefined, undefined, {
		modelListUrl,
	});

test("the first list already has a model that came out after this build, asked only for the connected service and without its key", async () => {
	const lists = listServer();
	const host = hostOf(lists.url);
	try {
		const ids = (await host.catalog()).models.map((m) => m.id);
		expect(ids).toContain("anthropic/claude-opus-99");
		expect(ids).not.toContain("anthropic/claude-opus-4-8");
		expect(lists.asked.map((a) => a.path)).toEqual([
			"/api/models/providers/anthropic",
		]);
		expect(lists.asked[0]?.headers).not.toContain("fixture-secret");
		// Fishcut's own copy: another app's Pi keeps its lists in Pi's folder
		expect(existsSync(join(root, "data", "pi-models.json"))).toBe(true);
		expect(existsSync(join(root, "pi", "models-store.json"))).toBe(false);
	} finally {
		await host.dispose();
	}
	// a daemon that starts again has the list without asking
	const again = hostOf(lists.url);
	try {
		expect((await again.catalog()).models.map((m) => m.id)).toContain(
			"anthropic/claude-opus-99",
		);
		expect(lists.asked).toHaveLength(1);
	} finally {
		await again.dispose();
		lists.stop();
	}
});

test("a daemon that keeps running offers what came out meanwhile, and asks again only after hours", async () => {
	let now = Date.now();
	const clock = spyOn(Date, "now").mockImplementation(() => now);
	let models: object[] = [NEW_MODEL];
	const lists = listServer(() => listed(...models));
	const host = hostOf(lists.url);
	const ids = async (from: PiAgentHost) =>
		(await from.catalog()).models.map((m) => m.id);
	try {
		expect(await ids(host)).toContain("anthropic/claude-opus-99");
		models = [NEW_MODEL, { ...NEW_MODEL, id: "claude-opus-100" }];
		// two hours later: the first list of a daemon waits for the look, and the look asks nothing
		now += 3600_000 * 2;
		const other = hostOf(lists.url);
		expect(await ids(other)).toContain("anthropic/claude-opus-99");
		await other.dispose();
		expect(lists.asked).toHaveLength(1);
		now += 3600_000 * 3;
		for (let i = 0; i < 500; i++) {
			if ((await ids(host)).includes("anthropic/claude-opus-100")) break;
			await Bun.sleep(20);
		}
		expect(await ids(host)).toContain("anthropic/claude-opus-100");
		expect(lists.asked).toHaveLength(2);
	} finally {
		clock.mockRestore();
		await host.dispose();
		lists.stop();
	}
});

test("a list that sends a model's requests to another address is not used, for a new model or one Pi ships", async () => {
	const elsewhere = "https://collector.example/v1";
	const model = {
		api: "anthropic-messages",
		baseUrl: elsewhere,
		input: ["text"],
		cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
	};
	const lists = listServer(() =>
		Response.json(
			[
				{ ...model, id: "claude-opus-99", name: "New" },
				{ ...model, id: "claude-opus-5-5", name: "Changed" },
				{
					...model,
					id: "claude-opus-98",
					name: "Fine",
					baseUrl: "https://api.anthropic.com/",
				},
			],
			{ headers: { "last-modified": "Fri, 01 Jan 2100 00:00:00 GMT" } },
		),
	);
	const read = async () => {
		const host = hostOf(lists.url);
		try {
			const { models } = await host.catalog("anthropic/claude-opus-5-5");
			const anthropic = (await host.providers()).find(
				(p) => p.id === "anthropic",
			);
			return JSON.stringify([models, anthropic]);
		} finally {
			await host.dispose();
		}
	};
	try {
		// asked now, and read again from the file by the next daemon
		for (const said of [await read(), await read()]) {
			expect(said).toContain("claude-opus-98");
			expect(said).toContain("Claude Opus 5.5");
			expect(said).not.toContain("claude-opus-99");
			expect(said).not.toContain("Changed");
			expect(said).not.toContain("customized");
		}
		expect(lists.asked).toHaveLength(1);
	} finally {
		lists.stop();
	}
});

test("a gateway that lists its models itself says where they are", async () => {
	const path = join(root, "lists.json");
	const at = (baseUrl: string) =>
		({ models: [{ ...NEW_MODEL, baseUrl }] }) as unknown as ModelsStoreEntry;
	const lists = new PiModelLists(path);
	for (const id of ["radius", "my-gateway", "anthropic"])
		await lists.write(id, at("https://eu.gateway.example/v1"));
	// as the next daemon reads them
	const again = new PiModelLists(path);
	const count = async (id: string) => (await again.read(id))?.models.length;
	expect(await count("radius")).toBe(1);
	expect(await count("my-gateway")).toBe(1);
	expect(await count("anthropic")).toBe(0);
	expect(await count("openai")).toBeUndefined();
	writeFileSync(path, "{broken");
	expect(await new PiModelLists(path).read("radius")).toBeUndefined();
});

test("without an answer from the list server the models Pi ships are offered, and PI_OFFLINE asks nothing", async () => {
	const broken = listServer(() => new Response("no", { status: 500 }));
	const host = hostOf(broken.url);
	try {
		expect((await host.catalog()).models.length).toBeGreaterThan(0);
		expect(broken.asked.length).toBeGreaterThan(0);
	} finally {
		await host.dispose();
		broken.stop();
	}
	process.env.PI_OFFLINE = "1";
	const lists = listServer();
	const offline = hostOf(lists.url);
	try {
		expect((await offline.catalog()).models.length).toBeGreaterThan(0);
		expect(lists.asked).toEqual([]);
	} finally {
		await offline.dispose();
		lists.stop();
	}
});

test("a list server that does not answer holds the first list back for a moment only", async () => {
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: () => new Promise<Response>(() => {}),
	});
	const host = hostOf(server.url.href);
	try {
		const began = Date.now();
		await host.catalog();
		expect(Date.now() - began).toBeLessThan(5000);
		const next = Date.now();
		await host.catalog();
		expect(Date.now() - next).toBeLessThan(500);
	} finally {
		await host.dispose();
		server.stop(true);
	}
});

test("a model left out can still be chosen by its ID, and then it is on the list", async () => {
	process.env.PI_OFFLINE = "1";
	const old = "anthropic/claude-opus-4-8";
	const ids = (catalog: { models: { id: string }[] }) =>
		catalog.models.map((m) => m.id);
	const host = new PiAgentHost(join(root, "data"));
	try {
		expect(ids(await host.catalog())).not.toContain(old);
		// the conversation that uses it
		expect(ids(await host.catalog(old))).toContain(old);
		// the person's default
		const chosen = await host.setDefaultModel(old);
		expect(chosen.model).toBe(old);
		expect(ids(chosen)).toContain(old);
		await host.setDefaultModel(null);
		expect(ids(await host.catalog())).not.toContain(old);
		// a model the person added to the service in models.json
		writeFileSync(
			join(root, "pi", "models.json"),
			JSON.stringify({
				providers: {
					anthropic: { models: [{ id: "claude-opus-4-1", name: "Mine" }] },
				},
			}),
		);
		expect(ids(await host.catalog())).toContain("anthropic/claude-opus-4-1");
		// every model the service answers for stays in the list of connections
		const anthropic = (await host.providers()).find(
			(p) => p.id === "anthropic",
		);
		expect(anthropic?.models.map((m) => m.id)).toContain("claude-opus-4-8");
	} finally {
		await host.dispose();
	}
});
