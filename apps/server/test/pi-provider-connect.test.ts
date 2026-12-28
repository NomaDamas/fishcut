// The fields that say how a Pi provider is connected (#2590), read from the real SDK. The SDK runs in its own Bun
// process with an isolated HOME and Pi agent directory, and `fetch` throws: no key or account of a developer takes
// part, and an OAuth credential that is not about to expire asks no service.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiAgentProvider } from "@fishcut/core/agent";
import {
	NO_SIGN_IN,
	NOT_ONE_KEY,
	SIGN_IN_PROVIDERS,
} from "../src/pi-provider-connect.ts";

const NEVER = 4102444800000; // 2100-01-01
const oauth = { type: "oauth", access: "a", refresh: "r", expires: NEVER };

function isolated<T>(script: string, files: Record<string, unknown> = {}): T {
	const home = mkdtempSync(join(tmpdir(), "fc-pi-connect-"));
	try {
		mkdirSync(join(home, "pi"));
		for (const [name, value] of Object.entries(files))
			writeFileSync(join(home, "pi", name), JSON.stringify(value));
		const run = Bun.spawnSync(
			[
				process.execPath,
				"-e",
				`globalThis.fetch=()=>{throw Error("offline")};\n${script}`,
			],
			{
				// the SDK packages resolve from the server's own folder
				cwd: join(import.meta.dir, ".."),
				env: {
					HOME: home,
					PI_CODING_AGENT_DIR: join(home, "pi"),
					PI_OFFLINE: "1",
					PATH: process.env.PATH,
				},
			},
		);
		expect(run.exitCode, run.stderr.toString()).toBe(0);
		return JSON.parse(run.stdout.toString().trim().split("\n").pop() ?? "");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

test("the providers that one typed key does not connect are the ones the SDK says", () => {
	const found = isolated<{ id: string; prompts: number; models: number }[]>(`
const {builtinProviders}=await import("@earendil-works/pi-ai/providers/all");
const out=[];
for(const provider of builtinProviders()){
	let prompts=0;
	await provider.auth.apiKey?.login?.({
		signal:new AbortController().signal,
		notify(){},
		prompt:async(question)=>{prompts++;return question.type==="select"?question.options[0].id:"typed";},
	});
	out.push({id:provider.id,prompts,models:provider.getModels().length});
}
console.log(JSON.stringify(out));
`);
	expect(found.length).toBeGreaterThan(30);
	const asksMore = found.filter((p) => p.prompts !== 1).map((p) => p.id);
	// one key is typed, and there is still no model to talk to
	const noModel = found.filter((p) => p.models === 0).map((p) => p.id);
	expect(noModel).toEqual(["typesafe"]);
	expect([...NOT_ONE_KEY].sort()).toEqual(
		[...asksMore, ...noModel, "azure"].sort(),
	);
});

test("azure is left out because its key alone has no address to call", () => {
	const said = isolated<{ keyOnly: string; withAddress: string }>(`
const {builtinProviders}=await import("@earendil-works/pi-ai/providers/all");
const azure=builtinProviders().find((provider)=>provider.id==="azure");
const ask=async(model)=>{
	const stream=azure.streamSimple(model,{messages:[{role:"user",content:"hi",timestamp:0}]},{apiKey:"typed",maxRetries:0});
	return (await stream.result()).errorMessage;
};
const [model]=azure.getModels();
console.log(JSON.stringify({keyOnly:await ask(model),withAddress:await ask({...model,baseUrl:"https://example.openai.azure.com"})}));
`);
	expect(said.keyOnly).toContain("base URL is required");
	expect(said.withAddress).not.toContain("base URL is required");
});

test("the list says what each credential is and how Fishcut connects the provider", () => {
	const providers = isolated<PiAgentProvider[]>(
		`
const {PiAgentHost}=await import("./src/pi-agent.ts");
const host=new PiAgentHost(process.env.HOME+"/data");
console.log(JSON.stringify(await host.providers()));
`,
		{
			"auth.json": {
				anthropic: oauth,
				openrouter: oauth,
				groq: { type: "api_key", key: "never-returned" },
				"typed-server": { type: "api_key", key: "never-returned" },
			},
			"models.json": {
				providers: Object.fromEntries(
					["typed-server", "keyed-server", "bare-server"].map((id) => [
						id,
						{
							baseUrl: "http://127.0.0.1:9/v1",
							api: "openai-completions",
							...(id === "keyed-server" ? { apiKey: "never-returned" } : {}),
							models: [{ id: "m1" }],
						},
					]),
				),
			},
		},
	);
	expect(JSON.stringify(providers)).not.toContain("never-returned");
	const fields = (id: string) => {
		const provider = providers.find((p) => p.id === id);
		if (!provider) throw new Error(`${id} is not listed`);
		const { built_in, configured, auth_kind, connect } = provider;
		return { built_in, configured, auth_kind, connect };
	};
	// a sign-in the person made in Pi stays connected, and Fishcut still offers none of its own for it
	expect(fields("anthropic")).toEqual({
		built_in: true,
		configured: true,
		auth_kind: "subscription",
		connect: ["api_key"],
	});
	expect(fields("openrouter")).toMatchObject({
		configured: true,
		auth_kind: "account",
	});
	expect(fields("groq")).toMatchObject({
		built_in: true,
		configured: true,
		auth_kind: "api_key",
		connect: ["api_key"],
	});
	expect(fields("openai")).toEqual({
		built_in: true,
		configured: false,
		auth_kind: undefined,
		connect: ["sign_in", "api_key"],
	});
	expect(fields("openai-codex").connect).toEqual([]);
	expect(fields("google-vertex").connect).toEqual([]);
	for (const id of ["typed-server", "keyed-server"])
		expect(fields(id)).toEqual({
			built_in: false,
			configured: true,
			auth_kind: "api_key",
			connect: ["api_key"],
		});
	expect(fields("bare-server")).toEqual({
		built_in: false,
		configured: false,
		auth_kind: undefined,
		connect: ["api_key"],
	});
	// the fields of before are all still there
	expect(providers.find((p) => p.id === "typed-server")).toMatchObject({
		name: "typed-server",
		base_url: "http://127.0.0.1:9/v1",
		auth_source: "stored",
		models: [
			{ id: "m1", label: "m1", api: "openai-completions", reasoning: false },
		],
	});
});

test("the list says when the person's models.json changes a provider Pi ships, and when that sends its requests elsewhere", () => {
	const PROXY = "https://proxy.example.com/v1";
	const of = (id: string, entry: object) =>
		JSON.stringify({ providers: { [id]: entry } });
	// the provider, the whole models.json, and what its row says
	const cases: [id: string, file: string, customized: string | null][] = [
		["openai", '{"providers":{}}', null],
		["openai", of("openai", {}), null],
		["openai", of("openai", { baseUrl: PROXY }), "address"],
		[
			"openai",
			of("openai", { baseUrl: "https://API.openai.com/v1/" }),
			"settings",
		],
		["openai", of("openai", { headers: { "x-team": "a" } }), "settings"],
		// Pi does not take this entry, and removing the provider still deletes it
		["openai", of("openai", { name: "Mine" }), "settings"],
		["openai", of("openai", { models: [{ id: "gpt-x" }] }), "settings"],
		[
			"openai",
			of("openai", { models: [{ id: "gpt-x", baseUrl: PROXY }] }),
			"address",
		],
		["openai", `{"providers":{"openai":{"baseUrl":"${PROXY}",},}}`, "address"],
		// larger than Fishcut reads, not than Pi does
		["openai", `${of("openai", { baseUrl: PROXY })}<PAD>`, "address"],
		["openai", "not JSON", null],
		// these two have no address of their own, or one that is no URL yet
		["azure", of("azure", { headers: { "x-team": "a" } }), "settings"],
		["azure", of("azure", { baseUrl: PROXY }), "address"],
		[
			"google-vertex",
			of("google-vertex", { headers: { "x-team": "a" } }),
			"settings",
		],
		// the list another app's Pi downloaded knows another address; the person changed nothing
		["groq", '{"providers":{}}', null],
		[
			"mine",
			of("mine", {
				baseUrl: PROXY,
				api: "openai-completions",
				apiKey: "k",
				models: [{ id: "m1" }],
			}),
			null,
		],
	];
	const said = isolated<{ customized: string | null; models: string[] }[]>(
		`
import {writeFileSync} from "node:fs";
import {PiAgentHost} from "./src/pi-agent.ts";
const out=[];
for(const [id,file] of ${JSON.stringify(cases)}){
	writeFileSync(process.env.PI_CODING_AGENT_DIR+"/models.json",file.replace("<PAD>"," ".repeat(1e6)));
	const host=new PiAgentHost(process.env.HOME+"/data");
	const {customized=null,models}=(await host.providers()).find((p)=>p.id===id);
	out.push({customized,models:models.map((m)=>m.id)});
	await host.dispose();
}
console.log(JSON.stringify(out));
`,
		{
			"models-store.json": {
				groq: {
					lastModified: NEVER,
					checkedAt: NEVER,
					models: [
						{
							id: "from-pis-newer-list",
							name: "New",
							api: "openai-completions",
							provider: "groq",
							baseUrl: "https://new.example.com/v1",
							input: ["text"],
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						},
					],
				},
			},
		},
	);
	expect(said.map(({ customized }, i) => [cases[i]?.[1], customized])).toEqual(
		cases.map(([, file, customized]) => [file, customized]),
	);
	// Fishcut keeps lists of its own and takes no address from them (#2894)
	const groq = said[cases.findIndex(([id]) => id === "groq")]?.models;
	expect(groq?.length).toBeGreaterThan(0);
	expect(groq).not.toContain("from-pis-newer-list");
});

test("every subscription the SDK signs in to is on one of the two lists, and Anthropic's is never offered (#2794)", () => {
	const sdk = isolated<{ id: string; models: string[] }[]>(`
const {builtinProviders}=await import("@earendil-works/pi-ai/providers/all");
console.log(JSON.stringify(builtinProviders()
	.filter((provider)=>provider.auth.oauth?.isSubscription)
	.map((provider)=>({id:provider.id,models:provider.getModels().map((model)=>model.id)}))));
`);
	expect(sdk.map((p) => p.id).sort()).toEqual(
		[...SIGN_IN_PROVIDERS, ...NO_SIGN_IN].sort(),
	);
	expect(NO_SIGN_IN.has("anthropic")).toBe(true);
	// the ChatGPT plan is offered once, by the way that has all of its models
	const models = (id: string) => sdk.find((p) => p.id === id)?.models ?? [];
	expect(models("openai-codex").length).toBeGreaterThan(0);
	expect(models("openai")).toEqual(
		expect.arrayContaining(models("openai-codex")),
	);
});

test("a custom openai-api provider is not reclassified as Fishcut's OpenAI API", () => {
	const providers = isolated<PiAgentProvider[]>(
		`
const {PiAgentHost}=await import("./src/pi-agent.ts");
const host=new PiAgentHost(process.env.HOME+"/data");
console.log(JSON.stringify(await host.providers()));
`,
		{
			"models.json": {
				providers: {
					"openai-api": {
						name: "Custom Gateway",
						baseUrl: "http://127.0.0.1:9/v1",
						api: "openai-completions",
						models: [{ id: "custom-model" }],
					},
				},
			},
		},
	);
	expect(providers.find((p) => p.id === "openai-api")).toMatchObject({
		name: "Custom Gateway",
		built_in: false,
		base_url: "http://127.0.0.1:9/v1",
	});
});
