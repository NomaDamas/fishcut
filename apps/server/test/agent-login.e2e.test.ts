// Connecting a model from a terminal (#2590): the real CLI as a process against a daemon in this one, whose account
// sign-in and OpenAI are stand-ins. Pi's folder is a temporary one, so no sign-in or key of a developer takes part.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	CLI_MAIN,
	cleanup,
	cli,
	REPO,
	tempDir,
} from "../../cli/test/helpers.ts";
import { Daemon } from "../src/daemon.ts";
import type { PiSignInLogin } from "../src/pi-sign-in.ts";

const ADDRESS =
	"https://auth.openai.com/api/accounts/authorize?agent_name_hint=Fishcut&state=the-state";
const root = tempDir();
const dataDir = join(root, "data");
const pi = join(root, "pi");
const AUTH = join(pi, "auth.json");
const SET = { PI_CODING_AGENT_DIR: pi, PI_OFFLINE: "1" } as const;
const saved = Object.fromEntries(
	Object.keys(SET).map((name) => [name, process.env[name]]),
);

/** The services whose sign-in is a code: one asks to type it, the other's address holds it. */
const CODES: Readonly<Record<string, [url: string, code?: string]>> = {
	"github-copilot": ["https://github.com/login/device", "GHUB-1234"],
	xai: ["https://accounts.x.ai/oauth2/device?user_code=XAI1-2345", "XAI1-2345"],
};

let person:
	| { agree(more?: object): void; refuse(): void; signal: AbortSignal }
	| undefined;
const login: PiSignInLogin = ({ provider, signal, onAddress }) =>
	new Promise((resolve, reject) => {
		signal.addEventListener("abort", () =>
			reject(new Error("Login cancelled")),
		);
		person = {
			signal,
			agree(more = {}) {
				writeFileSync(
					AUTH,
					JSON.stringify({
						[provider]: {
							type: "oauth",
							access: "secret-access",
							refresh: "secret-refresh",
							expires: 4102444800000,
							clientId: "issued",
							...more,
						},
					}),
				);
				resolve();
			},
			refuse: () =>
				reject(new Error("ChatGPT authorization failed: access_denied")),
		};
		const [url, code] = CODES[provider] ?? [ADDRESS];
		if (!slow) onAddress(url, code);
	});
/** Set: a sign-in has started and does not have its address yet. */
let slow = false;
let openAIAnswers = true;

let daemon: Daemon;
let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
	Object.assign(process.env, SET);
	mkdirSync(join(root, "web"));
	server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req) =>
			new URL(req.url).pathname === "/api/tags"
				? Response.json({ models: [{ name: "llama3:8b" }] })
				: new Response("", { status: 404 }),
	});
	daemon = new Daemon({
		dataDir,
		webDir: join(root, "web"),
		channelSync: { auto: false },
		piConnections: {
			login,
			fetch: async (url, init) => {
				if (url.startsWith("http://127.0.0.1:")) return fetch(url, init);
				if (!openAIAnswers) throw new Error("offline");
				return Response.json({
					revocation_endpoint: "https://auth.openai.com/oauth/revoke",
				});
			},
		},
	});
	daemon.start();
});
beforeEach(() => {
	rmSync(pi, { recursive: true, force: true });
	mkdirSync(pi);
	person = undefined;
	slow = false;
	openAIAnswers = true;
});
afterAll(async () => {
	await daemon.stop();
	server.stop(true);
	for (const [name, value] of Object.entries(saved))
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	cleanup(root);
});

const providers = (...args: string[]) =>
	cli(dataDir, ["agent", "providers", ...args]);
/** Waits until a sign-in after `before` has given its address. */
async function asked(before?: typeof person) {
	const deadline = Date.now() + 15_000;
	while (!person || person === before) {
		if (Date.now() > deadline) throw new Error("no sign-in was started");
		await Bun.sleep(10);
	}
	return person;
}
const signIn = async () => {
	const res = await fetch("http://localhost/api/agent/sign-in", {
		unix: daemon.socketPath,
	});
	return (await res.json()).sign_in as { id: string; status: string };
};

test("login prints the address to open and does not wait by itself, and asked again it goes on", async () => {
	const plain = await providers("login", "openai");
	expect(plain.code, plain.stderr).toBe(0);
	expect(plain.stdout).toContain(ADDRESS);
	expect(plain.stdout).toContain("agent providers login openai --wait");
	const first = person;
	const json = await providers("login", "openai", "--json");
	expect(json.json).toMatchObject({
		ok: true,
		sign_in: { provider: "openai", status: "waiting", url: ADDRESS },
	});
	expect(plain.stdout).toContain(`sign-in ${json.json.sign_in.id}\n`);
	expect(person).toBe(first);
	expect(first?.signal.aborted).toBe(false);
});

test("login prints the code of a service that gives one, and what it is for", async () => {
	const typed = (await providers("login", "github-copilot")).stdout;
	expect(typed).toContain("https://github.com/login/device\n");
	expect(typed).toContain("it asks for this code: GHUB-1234\n");
	// any browser will do: nothing comes back to a port of this computer
	expect(typed).not.toContain("on this computer");
	const turnsOn = "also turns on the models your account has not turned on";
	expect(typed).toContain(turnsOn);
	const shown = (await providers("login", "xai")).stdout;
	expect(shown).toContain("device?user_code=XAI1-2345\n");
	expect(shown).toContain(
		"say yes only when the page shows this code: XAI1-2345\n",
	);
	expect(shown).not.toContain(turnsOn);
	const json = await providers("login", "github-copilot", "--json");
	expect(json.json.sign_in).toMatchObject({
		user_code: "GHUB-1234",
		needs_code: true,
	});
});

test("--wait ends with the connection, whose models are there at once", async () => {
	const running = providers("login", "openai", "--wait", "--json");
	(await asked()).agree();
	const done = await running;
	expect(done.code, done.stderr).toBe(0);
	expect(done.stderr).toContain(ADDRESS);
	expect(done.json).toMatchObject({
		ok: true,
		sign_in: { provider: "openai", status: "connected" },
	});
	expect(done.stdout).not.toContain(ADDRESS);
	const listed = await providers("list", "--json");
	expect(
		listed.json.providers.find((p: { id: string }) => p.id === "openai"),
	).toMatchObject({ configured: true, auth_kind: "subscription" });
	expect(listed.stdout.includes("secret-")).toBe(false);
	// an organization can turn every model off
	for (const [ids, said, count] of [
		[["gpt-6-sol"], "makes one of its models the default", "1 model"],
		[[], "this account has no model to use", "0 models"],
	] as const) {
		const before = person;
		const copilot = providers("login", "github-copilot", "--wait");
		(await asked(before)).agree({ availableModelIds: ids });
		const { code, stdout, stderr } = await copilot;
		expect(code, stderr).toBe(0);
		expect(stdout).toContain(`connected github-copilot`);
		expect(stdout).toContain(said);
		expect((await providers("list")).stdout).toContain(
			`signed in, uses your plan, ${count}\n`,
		);
	}
}, 20_000);

test("--wait fails when the person refuses, and when someone else ends or replaces the sign-in", async () => {
	const endings: [string, () => unknown][] = [
		["sign_in_refused", () => person?.refuse()],
		["sign_in_canceled", () => daemonRequest("DELETE")],
		["sign_in_replaced", () => daemonRequest("POST")],
	];
	for (const [code, end] of endings) {
		const before = person;
		const running = providers("login", "openai", "--wait", "--json");
		await asked(before);
		// after the CLI has its answer: it only then looks at how it goes
		await Bun.sleep(300);
		await end();
		const failed = await running;
		expect(failed.code).not.toBe(0);
		expect(failed.stdout + failed.stderr).toContain(code);
	}
}, 30_000);
const daemonRequest = (method: string) =>
	fetch("http://localhost/api/agent/sign-in", {
		method,
		...(method === "POST" ? { body: JSON.stringify({ provider: "xai" }) } : {}),
		unix: daemon.socketPath,
	});

test("a sign-in canceled before it had an address is a failure, not an address to open", async () => {
	slow = true;
	for (const flag of ["--json", "--wait"]) {
		const before = person;
		const running = providers("login", "openai", flag);
		await asked(before);
		await daemonRequest("DELETE");
		const failed = await running;
		expect(failed.code, flag).not.toBe(0);
		expect(failed.stdout + failed.stderr).not.toContain("undefined");
	}
}, 20_000);

const waiting = () =>
	Bun.spawn(
		[
			"bun",
			CLI_MAIN,
			"--data-dir",
			dataDir,
			"agent",
			"providers",
			"login",
			"openai",
			"--wait",
		],
		{
			cwd: REPO,
			env: { ...process.env, FISHCUT_SOCKET: daemon.socketPath },
			stdout: "pipe",
			stderr: "pipe",
		},
	);

// Ctrl-C, a program that ends it, a terminal window that is closed
test.each([
	["SIGINT", 130],
	["SIGTERM", 143],
	["SIGHUP", 129],
] as const)(
	"leaving --wait with %s cancels the sign-in, so its port is free again",
	async (signal, code) => {
		const child = waiting();
		const reader = child.stderr.getReader();
		const decoder = new TextDecoder();
		let said = "";
		while (!said.includes(ADDRESS)) {
			const { value, done } = await reader.read();
			if (done) throw new Error(`the CLI ended early: ${said}`);
			said += decoder.decode(value, { stream: true });
		}
		child.kill(signal);
		expect(await child.exited).toBe(code);
		// it ended by itself, after the daemon had answered
		expect(child.signalCode).toBeNull();
		expect((await signIn()).status).toBe("canceled");
	},
	20_000,
);

test("leaving before the sign-in has an address cancels it too", async () => {
	slow = true;
	const child = waiting();
	const { signal } = await asked();
	child.kill("SIGINT");
	expect(await child.exited).toBe(130);
	expect(child.signalCode).toBeNull();
	expect(signal.aborted).toBe(true);
}, 20_000);

test("a provider without a sign-in in Fishcut is refused", async () => {
	const refused = await providers("login", "anthropic", "--json");
	expect(refused.code).not.toBe(0);
	expect(refused.stdout + refused.stderr).toContain(
		"agent_sign_in_unsupported",
	);
	expect(person).toBeUndefined();
	const usage = await providers("login");
	expect(usage.code).not.toBe(0);
	expect(usage.stderr).toContain("login <ID> [--wait]");
});

test("register finds the models of a server from its address", async () => {
	const base = `http://127.0.0.1:${server.port}`;
	const added = await providers(
		"register",
		"my-server",
		"--params",
		JSON.stringify({ base_url: base, discover_models: true }),
		"--json",
	);
	expect(added.code, added.stderr).toBe(0);
	expect(
		added.json.providers.find((p: { id: string }) => p.id === "my-server"),
	).toMatchObject({
		base_url: `${base}/v1`,
		configured: true,
		built_in: false,
		models: [{ id: "llama3:8b" }],
	});
	const gone = await providers(
		"register",
		"my-server",
		"--params",
		'{"base_url":"http://127.0.0.1:9","discover_models":true}',
		"--json",
	);
	expect(gone.code).not.toBe(0);
	expect(gone.stdout + gone.stderr).toContain("agent_provider_unreachable");
});

test("remove, and a key in place of the sign-in, say whether OpenAI confirmed its end", async () => {
	const ways = [
		["remove", "openai"],
		["register", "openai", "--params", '{"api_key":"sk-own"}'],
	];
	for (const way of ways)
		for (const answers of [true, false]) {
			openAIAnswers = answers;
			person = undefined;
			const running = providers("login", "openai", "--wait");
			(await asked()).agree();
			expect((await running).stdout).toContain("connected openai");
			const left = await providers(...way);
			expect(left.code, left.stderr).toBe(0);
			expect(left.stderr.includes("did not confirm"), way[0]).toBe(!answers);
			expect(existsSync(AUTH) ? readFileSync(AUTH, "utf8") : "").not.toContain(
				"secret-",
			);
		}
	const key = await providers("remove", "openai", "--json");
	expect(key.json.ok).toBe(true);
	expect(key.json).not.toHaveProperty("revoked");
}, 40_000);

test("the terminal chat without a model names commands the CLI has", async () => {
	const chat = Bun.spawn(
		[
			"bun",
			"-e",
			'process.exit(await (await import("./apps/cli/src/chat.ts")).chat())',
		],
		{
			cwd: REPO,
			env: {
				...process.env,
				FISHCUT_SOCKET: daemon.socketPath,
				FISHCUT_DATA_DIR: dataDir,
				FISHCUT_CLI_NAME: "fishcut",
			},
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const said = await new Response(chat.stderr).text();
	expect(await chat.exited).toBe(1);
	expect(said).toContain("fishcut agent providers login openai --wait");
	expect(said).toContain("fishcut agent providers register my-server --params");
	// only the JSON names the services that are not connected yet
	expect(said).toContain("fishcut agent providers list --json");
	const { stdout: help } = await cli(dataDir, ["--help"]);
	for (const command of ["login <ID>", "register <ID>", "list"])
		expect(help).toContain(`agent providers ${command}`);
	expect(help).toContain("discover_models");
}, 20_000);
