// This computer's Claude Code as Fishcut finds, connects and starts it (#2826), over the daemon's own routes with Pi's
// real runtime. The program is a stand-in (fake-claude.ts) and Pi's folder a temporary one: no network and no account.
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import {
	type ClaudeCodeStatus,
	PI_CLAUDE_NOT_USED,
	type PiAgentCatalog,
	type PiAgentProvider,
	type PiAgentState,
} from "@fishcut/core/agent";
import {
	accountOf,
	ClaudeCode,
	claudeEnv,
	claudeLineOf,
	newEnough,
	OLDEST_CLAUDE_CODE,
} from "../src/claude-code.ts";
import { Daemon } from "../src/daemon.ts";
import { PiAgentHost } from "../src/pi-agent.ts";
import {
	listProductionGuides,
	readProductionGuide,
} from "../src/pi-production-guide.ts";
import { installFakeClaude } from "./fake-claude.ts";

const root = mkdtempSync(join("/tmp", "fc-claude-code."));
const pi = join(root, "pi");
const data = join(root, "data");
const claude = installFakeClaude(root);
// Pi also takes a key and a Claude account's token from these; the developer's own must not decide a test
const SET: Record<string, string | undefined> = {
	PI_CODING_AGENT_DIR: pi,
	PI_OFFLINE: "1",
	ANTHROPIC_API_KEY: undefined,
	ANTHROPIC_OAUTH_TOKEN: undefined,
};
const before = Object.fromEntries(
	Object.keys(SET).map((name) => [name, process.env[name]]),
);
const setEnv = (values: Record<string, string | undefined>) => {
	for (const [name, value] of Object.entries(values))
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
};
setEnv(SET);
mkdirSync(join(root, "web"));
const claudeCode = { offered: true, env: claude.env };
const daemon = new Daemon({
	dataDir: data,
	socket: join(root, "d.sock"),
	webDir: join(root, "web"),
	gitSha: "test",
	channelSync: { auto: false },
	piConnections: { claudeCode },
});
daemon.start();
const { token } = JSON.parse(readFileSync(join(data, "daemon.json"), "utf8"));
const { project } = daemon.projects.open(join(root, "video"), {
	create: true,
	name: "video",
});
afterAll(async () => {
	await daemon.stop();
	setEnv(before);
	rmSync(root, { recursive: true, force: true });
});

/** The start of what a Claude account gives out as a token. */
const ACCOUNT_TOKEN = ["sk", "ant", "oat01", "fixture"].join("-");
const API_KEY = ["sk", "ant", "api03", "fixture"].join("-");
const piHas = (credential: object | undefined, model?: string) => {
	rmSync(pi, { recursive: true, force: true });
	mkdirSync(pi);
	if (credential)
		writeFileSync(
			join(pi, "auth.json"),
			JSON.stringify({ anthropic: credential }),
		);
	if (model)
		writeFileSync(
			join(pi, "settings.json"),
			JSON.stringify({ defaultProvider: "anthropic", defaultModel: model }),
		);
};
const SIGN_IN = {
	type: "oauth",
	access: ACCOUNT_TOKEN,
	refresh: "fixture",
	expires: Date.now() + 3_600_000,
};

beforeEach(async () => {
	claude.set({});
	piHas(undefined);
	await ask("DELETE", CONNECTION);
	rmSync(join(data, "agent-model.json"), { force: true });
});

interface Answer {
	claude_code?: ClaudeCodeStatus;
	providers?: PiAgentProvider[];
	catalog?: PiAgentCatalog;
	agent?: PiAgentState;
	models?: PiAgentCatalog["models"];
	default_model?: string | null;
	error?: { code: string; message: string };
}
const send = async (res: Response) => ({
	status: res.status,
	body: (await res.json()) as Answer,
});
const init = (method: string, body: unknown) => ({
	method,
	...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
/** The Unix socket: the CLI, and the app's settings through it. */
const ask = async (method: string, path: string, body?: unknown) =>
	send(
		await fetch(`http://localhost${path}`, {
			...init(method, body),
			unix: daemon.socketPath,
		}),
	);
/** A window on this computer, or with `from` a request that came through a proxy. */
const page = async (
	method: string,
	path: string,
	body?: unknown,
	from?: string,
) =>
	send(
		await fetch(daemon.url + path, {
			...init(method, body),
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				...(from ? { "x-forwarded-for": from } : {}),
			},
		}),
	);
const PROVIDERS = "/api/agent/providers";
const CONNECTION = `${PROVIDERS}/claude-code`;
const STATUS = "/api/agent/claude-code";
const TALK = `/api/projects/${project.id}/agent`;
const ELSEWHERE = "100.64.0.11";
const connect = () => ask("POST", PROVIDERS, { id: "claude-code" });
const ids = (models: readonly { id: string }[] | undefined) =>
	(models ?? []).map(({ id }) => id);
const LINES = ["fable", "opus", "sonnet", "haiku"].map(
	(line) => `claude-code/${line}`,
);
const provider = async (id: string) =>
	(await ask("GET", PROVIDERS)).body.providers?.find((one) => one.id === id);

describe("the program", () => {
	test("gets the person's folders, network and ways to sign in, and nothing else of the daemon's", () => {
		const kept = {
			HOME: "/home/someone",
			LANG: "ko_KR.UTF-8",
			LC_ALL: "ko_KR.UTF-8",
			HTTPS_PROXY: "http://127.0.0.1:8080",
			no_proxy: "localhost",
			NODE_EXTRA_CA_CERTS: "/etc/ca.pem",
			CLAUDE_CONFIG_DIR: "/home/someone/claude",
			CLAUDE_CODE_USE_BEDROCK: "1",
			AWS_REGION: "us-east-1",
			ANTHROPIC_API_KEY: "fixture",
		};
		const env = claudeEnv(
			{
				...kept,
				PATH: "/opt/tools:relative",
				// keys of other services, and a daemon that was itself started from Claude Code
				OPENAI_API_KEY: "other",
				FISHCUT_DATA_DIR: "/elsewhere",
				CLAUDECODE: "1",
				CLAUDE_CODE_SESSION_ID: "session",
				CLAUDE_CODE_ENTRYPOINT: "cli",
				CLAUDE_CODE_SSE_PORT: "1234",
				NODE_OPTIONS: "--require /tmp/x.js",
				DYLD_INSERT_LIBRARIES: "/tmp/x.dylib",
				BASH_ENV: "/tmp/x.sh",
			},
			"/opt/claude/bin/claude",
		);
		expect(env).toEqual({
			...kept,
			TERM: "dumb",
			PATH: "/opt/claude/bin:/opt/tools:/usr/bin:/bin:/usr/sbin:/sbin",
		});
	});

	test("is new enough from the first version that blocks a tool nobody decided about", () => {
		for (const version of [
			OLDEST_CLAUDE_CODE,
			"2.1.358",
			"2.1.1000",
			"2.2.0",
			"3.0.0",
		])
			expect(newEnough(version), version).toBe(true);
		for (const version of ["2.1.294", "2.0.999", "1.9.9", "0.2.301"])
			expect(newEnough(version), version).toBe(false);
	});

	test("is told of by its plan or its cloud, never by who it is", () => {
		const signedIn = { authMethod: "claude.ai", apiProvider: "firstParty" };
		const named: [object, ReturnType<typeof accountOf>][] = [
			[
				{ ...signedIn, subscriptionType: "max" },
				{ kind: "subscription", name: "Claude Max" },
			],
			// a plan it does not name, or names in a way nobody knows
			[signedIn, { kind: "subscription", name: "Claude 계정" }],
			[
				{ ...signedIn, subscriptionType: "someone@example.test" },
				{ kind: "subscription", name: "Claude 계정" },
			],
			[
				{ authMethod: "api_key", apiProvider: "firstParty" },
				{ kind: "api_key", name: "API 키" },
			],
			[
				{ authMethod: "third_party", apiProvider: "bedrock" },
				{ kind: "cloud", name: "Amazon Bedrock" },
			],
			[
				{ authMethod: "third_party", apiProvider: "new-cloud" },
				{ kind: "cloud", name: "클라우드 공급자" },
			],
		];
		for (const [said, account] of named)
			expect(accountOf(said as Record<string, unknown>)).toEqual(account);
	});

	test("starts with its own instructions, tools and rules, and with no way around Fishcut's decisions", async () => {
		const run = (await new ClaudeCode(data, claudeCode).ready()).command({
			model: "opus",
			effort: "high",
			session: { id: "0b9d7c1e-3f2a-4c5d-8e6f-7a8b9c0d1e2f", resume: true },
			tools: ["Bash", "Read"],
			hookSocket: "/tmp/hook.sock",
			pluginDir: "/tmp/plugin",
			note: "NOTE",
		});
		expect(run.program).toBe(join(claude.folder, "claude"));
		const { args } = run;
		const after = (flag: string) => args[args.indexOf(flag) + 1];
		// its own words stay whole: Fishcut only adds to them
		expect(args).not.toContain("--system-prompt");
		expect(after("--append-system-prompt")).toBe("NOTE");
		expect(after("--resume")).toBe("0b9d7c1e-3f2a-4c5d-8e6f-7a8b9c0d1e2f");
		expect(after("--tools")).toBe("Bash,Read");
		// what the person keeps for their own use of it, and anything that skips the questions, stays out
		expect(after("--setting-sources")).toBe("");
		expect(args).toContain("--strict-mcp-config");
		expect(after("--permission-mode")).toBe("default");
		expect(after("--permission-prompts")).toBe("none");
		for (const word of args)
			expect(word).not.toMatch(/dangerously|bypassPermissions/);
		const { hooks, switchModelsOnFlag, bashOutputMaxChars } = JSON.parse(
			after("--settings") ?? "",
		);
		expect(hooks.PreToolUse).toHaveLength(1);
		const [{ matcher, hooks: asks }] = hooks.PreToolUse;
		expect(matcher).toBeUndefined();
		expect(asks).toEqual([
			expect.objectContaining({
				command: "/usr/bin/curl",
				args: expect.arrayContaining(["--unix-socket", "/tmp/hook.sock"]),
				onFailure: "block",
			}),
		]);
		// a request Anthropic turns down goes to no other model
		expect(switchModelsOnFlag).toBe(false);
		// a page of a guide comes whole, not as a file to read in more calls
		for (const { topic } of listProductionGuides())
			expect(
				JSON.stringify(readProductionGuide({ topic })).length,
				topic,
			).toBeLessThan(bashOutputMaxChars);
		expect(run.env).toMatchObject({
			CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: "1",
			CLAUDE_AGENT_SDK_CLIENT_APP: `fishcut/${
				JSON.parse(
					readFileSync(
						join(import.meta.dir, "../../desktop/package.json"),
						"utf8",
					),
				).version
			}`,
		});
		// nothing here keeps it from updating itself
		expect(Object.keys(run.env).join()).not.toMatch(/UPDATE/i);
	});
});

describe("its state", () => {
	const status = async () => (await page("GET", STATUS)).body.claude_code;

	test("is what the person has to do first, and is looked at again on every read", async () => {
		claude.set({ version: "2.1.210" });
		expect(await status()).toMatchObject({
			state: "old",
			version: "2.1.210",
			needs: OLDEST_CLAUDE_CODE,
			connected: false,
		});
		claude.set({ auth: { loggedIn: false } });
		expect(await status()).toMatchObject({ state: "signed_out" });
		claude.set({});
		const ready = await status();
		expect(ready).toMatchObject({
			state: "ready",
			account: { kind: "subscription", name: "Claude Max" },
		});
		// the stand-in tells an address and an organization, as the real one does
		expect(JSON.stringify(ready)).not.toMatch(/example/i);
	});

	// the two folders every installer may use are looked in as well
	test.skipIf(
		["/opt/homebrew/bin", "/usr/local/bin"].some((folder) =>
			existsSync(join(folder, "claude")),
		),
	)("is missing without the program", async () => {
		const nowhere = new ClaudeCode(data, {
			offered: true,
			env: { PATH: "/usr/bin:/bin", HOME: join(root, "nobody") },
		});
		expect(await nowhere.status()).toEqual({
			state: "missing",
			needs: OLDEST_CLAUDE_CODE,
			connected: false,
		});
		// installed where an app opened from the Finder does not look by itself
		const bin = join(root, "somebody/.local/bin");
		mkdirSync(bin, { recursive: true });
		writeFileSync(
			join(bin, "claude"),
			readFileSync(join(claude.folder, "claude")),
			{ mode: 0o755 },
		);
		const there = new ClaudeCode(data, {
			offered: true,
			env: { PATH: "/usr/bin:/bin", HOME: join(root, "somebody") },
		});
		expect(await there.status()).toMatchObject({ state: "ready" });
	});

	test("is read on this computer only", async () => {
		expect((await ask("GET", STATUS)).status).toBe(200);
		const elsewhere = await page("GET", STATUS, undefined, ELSEWHERE);
		expect(elsewhere.status).toBe(403);
		expect(elsewhere.body.error?.code).toBe("remote_route_forbidden");
	});
});

describe("connecting it", () => {
	test("waits for a Claude Code that can answer, then offers its models", async () => {
		for (const [state, code] of [
			[{ version: "2.1.210" }, "claude_code_old"],
			[{ auth: { loggedIn: false } }, "claude_code_signed_out"],
		] as const) {
			claude.set(state);
			const refused = await connect();
			expect(refused.status).toBe(409);
			expect(refused.body.error?.code).toBe(code);
			expect((await provider("claude-code"))?.configured).toBe(false);
		}
		claude.set({});
		expect(ids((await ask("GET", "/api/agent/models")).body.models)).toEqual(
			[],
		);
		const connected = await connect();
		expect(connected.status).toBe(200);
		expect(ids(connected.body.catalog?.models)).toEqual(LINES);
		expect(connected.body.catalog).toMatchObject({
			// nothing else could answer, so it does from now on
			default_model: "claude-code/fable",
			model: "claude-code/fable",
			available_thinking_levels: ["low", "medium", "high", "xhigh", "max"],
			providers: {
				"claude-code": { name: "Claude, 이 컴퓨터의 Claude Code로 실행" },
			},
		});
		expect(await provider("claude-code")).toMatchObject({
			name: "Claude Code",
			configured: true,
			connect: ["claude_code"],
			claude_code: { state: "ready", account: { name: "Claude Max" } },
		});
		// Pi's own files have nothing of it
		expect(readFileSync(join(pi, "auth.json"), "utf8")).toBe("{}");
		expect(existsSync(join(pi, "models.json"))).toBe(false);
	});

	test("takes no key and no address: there is nothing of its sign-in to hand over", async () => {
		for (const more of [
			{ api_key: API_KEY },
			{ base_url: "https://gateway.example.test/v1" },
			{ clear_api_key: false },
		]) {
			const refused = await ask("POST", PROVIDERS, {
				id: "claude-code",
				...more,
			});
			expect(refused.status).toBe(400);
			expect((await provider("claude-code"))?.configured).toBe(false);
		}
	});

	test("is ended without touching its sign-in, and a sign-out shows on the row", async () => {
		await connect();
		claude.set({ auth: { loggedIn: false } });
		expect((await provider("claude-code"))?.claude_code?.state).toBe(
			"signed_out",
		);
		claude.set({});
		const removed = await ask("DELETE", CONNECTION);
		expect(removed.status).toBe(200);
		expect(ids(removed.body.catalog?.models)).toEqual([]);
		expect((await provider("claude-code"))?.configured).toBe(false);
		// the program was only ever asked about itself
		expect(claude.runs()).toEqual([]);
	});

	test("goes on in a new daemon, and counts for nothing in a build that does not run it", async () => {
		await connect();
		const again = new PiAgentHost(data, undefined, undefined, undefined, {
			claudeCode,
		});
		expect(ids((await again.catalog()).models)).toEqual(LINES);
		await again.dispose();
		const without = new PiAgentHost(data, undefined, undefined, undefined, {
			claudeCode: { ...claudeCode, offered: false },
		});
		try {
			expect(ids((await without.catalog()).models)).toEqual([]);
			expect(
				(await without.providers()).some(({ id }) => id === "claude-code"),
			).toBe(false);
			const refused = { body: { code: "claude_code_unavailable" } };
			await expect(without.claudeCode()).rejects.toMatchObject(refused);
			await expect(
				without.registerProvider({ id: "claude-code" }),
			).rejects.toMatchObject(refused);
		} finally {
			await without.dispose();
		}
	});
});

/** A video whose conversation an earlier daemon left with a model of its own. */
async function videoWith(model: string): Promise<string> {
	const { project: video } = daemon.projects.open(join(root, model), {
		create: true,
		name: "video",
	});
	const earlier = new PiAgentHost(data);
	await earlier.betweenTurns(video.id, "default", (journal) => {
		journal.appendMessage({ role: "user", content: "질문", timestamp: 1 });
		journal.appendMessage(fauxAssistantMessage("답"));
		journal.appendCustomEntry("fishcut-model-selection", model);
	});
	await earlier.dispose();
	return `/api/projects/${video.id}/agent`;
}

describe("Pi's own way to Claude", () => {
	const model = "claude-opus-4-8";
	const offered = async () =>
		ids((await ask("GET", "/api/agent/models")).body.models).some((id) =>
			id.startsWith("anthropic/"),
		);
	/** Whether a new conversation and one of a video are told that Pi's sign-in is not used. */
	const told = async () => {
		const { body } = await page("GET", "/api/agent/models");
		const { agent } = (await page("GET", TALK)).body;
		return [body, agent].map((at) => Object(at).claude_sign_in_not_used);
	};

	test("is not used with a Claude account, however Pi got it", async () => {
		for (const [how, credential, env] of [
			["its sign-in", SIGN_IN, undefined],
			[
				"a token as the key",
				{ type: "api_key", key: ACCOUNT_TOKEN },
				undefined,
			],
			["a token in the environment", undefined, ACCOUNT_TOKEN],
		] as const) {
			piHas(credential, model);
			setEnv({ ANTHROPIC_OAUTH_TOKEN: env });
			try {
				expect(await offered(), how).toBe(false);
				expect(await told(), how).toEqual([true, true]);
				expect(await provider("anthropic"), how).toMatchObject({
					configured: true,
					not_used: true,
					models: [],
				});
				const prompt = await page("POST", `${TALK}/prompt`, {
					text: "안녕",
					model: `anthropic/${model}`,
				});
				// refused with why: nothing was sent and the words are not in the conversation
				expect(prompt.body.error?.message, how).toStartWith(PI_CLAUDE_NOT_USED);
				expect((await page("GET", TALK)).body.agent?.messages, how).toEqual([]);
			} finally {
				setEnv({ ANTHROPIC_OAUTH_TOKEN: undefined });
			}
		}
	});

	test("is named as the reason when the default was its model, and only then", async () => {
		piHas(SIGN_IN, model);
		// two: a single one would be taken for the default
		const local = {
			baseUrl: "http://127.0.0.1:9/v1",
			api: "openai-completions",
			apiKey: "fixture",
			models: [{ id: "one" }, { id: "two" }],
		};
		writeFileSync(
			join(pi, "models.json"),
			JSON.stringify({ providers: { local } }),
		);
		const refusal = async (body: object) =>
			(await page("POST", `${TALK}/prompt`, { text: "안녕", ...body })).body
				.error?.message;
		const choose = "사용 가능한 모델을 선택해 주세요.";
		// a command in a terminal has no note over its prompt
		expect(await refusal({ unattended: true })).toBe(
			`${PI_CLAUDE_NOT_USED} ${choose}`,
		);
		expect(await refusal({ model: "local/three" })).toBe(choose);
	});

	test("is not renewed once it ran out, also not while newer model lists are asked for (#2894)", async () => {
		piHas({ ...SIGN_IN, expires: 1 }, model);
		const kept = readFileSync(join(pi, "auth.json"), "utf8");
		const asked: string[] = [];
		const lists = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch(request) {
				asked.push(new URL(request.url).pathname);
				return new Response("none", { status: 404 });
			},
		});
		const real = globalThis.fetch;
		const others: string[] = [];
		const watch = spyOn(globalThis, "fetch").mockImplementation((async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.startsWith(lists.url.href)) return real(input, init);
			others.push(url);
			return new Response("no", { status: 400 });
		}) as typeof fetch);
		setEnv({ PI_OFFLINE: undefined });
		const host = new PiAgentHost(
			join(root, "ran-out"),
			undefined,
			undefined,
			undefined,
			{ claudeCode, modelListUrl: lists.url.href },
		);
		try {
			expect((await host.catalog()).claude_sign_in_not_used).toBe(true);
			expect(
				(await host.providers()).find(({ id }) => id === "anthropic"),
			).toMatchObject({ not_used: true });
			// Pi's own server is asked for the names of the models, and nobody for anything with the sign-in
			expect(asked).toEqual(["/api/models/providers/anthropic"]);
			expect(others).toEqual([]);
			expect(readFileSync(join(pi, "auth.json"), "utf8")).toBe(kept);
		} finally {
			setEnv({ PI_OFFLINE: SET.PI_OFFLINE });
			watch.mockRestore();
			await host.dispose();
			lists.stop(true);
		}
	});

	test("stays as it was with an API key", async () => {
		piHas({ type: "api_key", key: API_KEY }, model);
		expect(await offered()).toBe(true);
		expect(await told()).toEqual([undefined, undefined]);
		const row = await provider("anthropic");
		expect(row).toMatchObject({ configured: true, auth_kind: "api_key" });
		expect(row).not.toHaveProperty("not_used");
		expect(row?.models.length).toBeGreaterThan(0);
		// and connecting Claude Code leaves the default where it was
		expect((await page("GET", STATUS)).body.claude_code).not.toHaveProperty(
			"becomes_default",
		);
		const connected = (await connect()).body.catalog;
		expect(connected).toMatchObject({
			default_model: null,
			model: `anthropic/${model}`,
		});
		expect(ids(connected?.models)).toEqual(expect.arrayContaining(LINES));
	});

	test("gives its place to the Claude Code the person connects, line for line", async () => {
		piHas(SIGN_IN, model);
		expect(
			(await page("GET", STATUS)).body.claude_code?.becomes_default,
		).toEqual({ model: "Claude Opus", instead_of: "pi_sign_in" });
		// a video whose conversation chose another line goes on with that one
		const video = await videoWith("anthropic/claude-sonnet-4-6");
		expect((await page("GET", video)).body.agent).toMatchObject({
			project_model: "anthropic/claude-sonnet-4-6",
			model: null,
		});
		expect((await connect()).body.catalog?.default_model).toBe(
			"claude-code/opus",
		);
		expect((await page("GET", video)).body.agent).toMatchObject({
			project_model: "claude-code/sonnet",
			model: "claude-code/sonnet",
		});
		expect(await told()).toEqual([undefined, undefined]);
	});

	test("names its line in every way Pi's catalog does", () => {
		for (const [id, line] of [
			["anthropic/claude-fable-5", "fable"],
			["anthropic/claude-opus-4-8", "opus"],
			["anthropic/claude-3-5-haiku-latest", "haiku"],
			["anthropic/claude-3-7-sonnet-20250219", "sonnet"],
			["anthropic/claude-other-9", undefined],
			["openrouter/anthropic/claude-opus-4-8", undefined],
			["claude-code/opus", undefined],
			[null, undefined],
		] as const)
			expect(claudeLineOf(id)?.id, String(id)).toBe(line as string);
	});
});

describe("who may use it", () => {
	const prompt = (body: object, from?: string) =>
		page(
			"POST",
			`${TALK}/prompt`,
			{ text: "say 안녕하세요", model: "claude-code/opus", ...body },
			from,
		);

	test("is offered on this computer only; elsewhere the default stays named, so the screen can say why", async () => {
		await connect();
		for (const path of ["/api/agent/models", TALK]) {
			const here = (await page("GET", path)).body;
			const there = (await page("GET", path, undefined, ELSEWHERE)).body;
			const [mine, theirs] = [here.agent ?? here, there.agent ?? there];
			expect(ids(mine.models), path).toEqual(LINES);
			expect(theirs.models, path).toEqual([]);
			expect(theirs.default_model, path).toBe("claude-code/fable");
			expect(JSON.stringify(theirs), path).not.toContain("이 컴퓨터의");
		}
	});

	test("answers nobody elsewhere and nothing that asks by itself, and starts nothing for them", async () => {
		await connect();
		const elsewhere = await prompt({}, ELSEWHERE);
		expect(elsewhere.status).toBe(409);
		expect(elsewhere.body.error?.code).toBe("claude_code_this_computer");
		// the default is Claude's too, so a request that names no model gets the same answer
		expect(
			(await prompt({ model: undefined }, ELSEWHERE)).body.error?.code,
		).toBe("claude_code_this_computer");
		const alone = await prompt({ unattended: true });
		expect(alone.status).toBe(409);
		expect(alone.body.error?.code).toBe("claude_code_needs_person");
		expect((await page("GET", TALK)).body.agent?.messages).toEqual([]);
		expect(claude.runs()).toEqual([]);
	});

	test("says what to do when it was signed out since, and starts nothing", async () => {
		await connect();
		claude.set({ auth: { loggedIn: false } });
		const refused = await prompt({});
		expect(refused.status).toBe(409);
		expect(refused.body.error).toMatchObject({
			code: "claude_code_signed_out",
			message: expect.stringContaining("claude auth login"),
		});
		expect(claude.runs()).toEqual([]);
	});
});
