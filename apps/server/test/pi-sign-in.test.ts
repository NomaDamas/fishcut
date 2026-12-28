// The account sign-in of a model connection (#2590, #2794). A stand-in for Pi's sign-in gives an address with a secret
// state, or an address and a code, and then does what the test says, so nothing here listens on Pi's callback port or
// reaches a service. Pi's own sign-ins run in pi-sign-in-services.test.ts. Who else may call the routes is in
// remote-access.test.ts and phone-pairing.test.ts.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { programCliName } from "@fishcut/core/addons";
import type { PiAgentSignIn } from "@fishcut/core/agent";
import { recordingBrowser } from "../../../packages/core/publishing/test/recording-browser.ts";
import { Daemon } from "../src/daemon.ts";
import { ApiError } from "../src/errors.ts";
import { NO_SIGN_IN } from "../src/pi-provider-connect.ts";
import { PiSignIn, type PiSignInLogin } from "../src/pi-sign-in.ts";

const STATE = "state-only-the-browser-may-hold";
/** A service whose code the person types, and one whose address holds it. */
const CODE = "CODE-4RTY";
const CODES: Readonly<Record<string, string>> = {
	"github-copilot": "https://github.com/login/device",
	xai: `https://accounts.x.ai/oauth2/device?user_code=${CODE}`,
};
/** What Pi says when its callback port is taken (pi-ai 1.5.2, auth/oauth/openai-chatgpt.js). */
const PORT_TAKEN =
	"Port 1455 is in use, probably by an unfinished login in another pi session or by the Codex CLI. Cancel that login and try again.";

/** Pi's sign-in without Pi. Each login keeps a "callback server" open until it settles. */
class FakePi {
	/** The logins so far, oldest first. */
	readonly logins: {
		url: string;
		signal: AbortSignal;
		/** The person agreed and the credential is stored. */
		agree(): void;
		fail(message: string): void;
	}[] = [];
	open = 0;
	mostOpen = 0;
	/** Set: the next logins fail before they have an address. */
	refuse: string | undefined;
	/** Set: a login that is aborted had just stored its credential. */
	storedAnyway = false;

	readonly login: PiSignInLogin = async ({ provider, signal, onAddress }) => {
		if (this.refuse) throw new Error(this.refuse);
		this.open++;
		this.mostOpen = Math.max(this.mostOpen, this.open);
		try {
			await new Promise<void>((resolve, reject) => {
				signal.addEventListener("abort", () =>
					this.storedAnyway ? resolve() : reject(new Error("Login cancelled")),
				);
				const url =
					CODES[provider] ??
					`https://auth.openai.com/api/accounts/authorize?agent_name_hint=Fishcut&state=${STATE}-${this.logins.length + 1}`;
				this.logins.push({
					url,
					signal,
					agree: resolve,
					fail: (message) => reject(new Error(message)),
				});
				onAddress(url, CODES[provider] && CODE);
			});
		} finally {
			// closing the callback server takes a moment, as Pi's does
			await Bun.sleep(5);
			this.open--;
		}
	};
	get last() {
		const login = this.logins.at(-1);
		if (!login) throw new Error("no sign-in was started");
		return login;
	}
}

const failure = async (work: Promise<unknown>) => {
	try {
		await work;
	} catch (error) {
		if (error instanceof ApiError)
			return { status: error.status, code: error.body.code, said: error };
		throw error;
	}
	throw new Error("nothing failed");
};

describe("one attempt at a time", () => {
	const make = (timeoutMs?: number) => {
		const pi = new FakePi();
		const counted = { stored: 0 };
		const signIn = new PiSignIn(
			pi.login,
			() => counted.stored++,
			async () => {},
			timeoutMs,
		);
		return { pi, signIn, counted };
	};

	test("it waits with an address, ends as connected and forgets the address", async () => {
		const { pi, signIn, counted } = make();
		expect(signIn.last).toBeUndefined();
		const attempt = await signIn.start("openai");
		expect(attempt.status).toBe("waiting");
		expect(attempt.asks).toEqual({ url: pi.last.url });
		expect(counted.stored).toBe(0);
		pi.last.agree();
		await attempt.done;
		expect(signIn.last).toMatchObject({ id: attempt.id, status: "connected" });
		expect(signIn.last?.asks).toBeUndefined();
		// the models Pi can use are read again
		expect(counted.stored).toBe(1);
		// an ended attempt stays as it ended
		expect(await signIn.cancel()).toMatchObject({ status: "connected" });
	});

	test("a failure is told in our words, never in the service's", async () => {
		const secret = "body-with-a-secret";
		for (const [said, code, words] of [
			["ChatGPT authorization failed: access_denied", "sign_in_refused", ""],
			[
				`OpenAI OAuth token request failed (403): {"error":"${secret}"}`,
				"sign_in_failed",
				"HTTP 403",
			],
			[
				"OpenAI OAuth grant did not include chatgpt.tokens.use.direct",
				"sign_in_failed",
				"권한",
			],
			[`ChatGPT authorization failed: ${secret}`, "sign_in_failed", ""],
		] as const) {
			const { pi, signIn, counted } = make();
			const attempt = await signIn.start("openai");
			pi.last.fail(said);
			await attempt.done;
			expect(attempt.status).toBe("failed");
			expect(attempt.error?.code).toBe(code);
			expect(attempt.error?.message).toContain(words);
			expect(attempt.error?.message).toMatch(/[가-힣]/);
			expect(JSON.stringify(attempt)).not.toContain(secret);
			expect(counted.stored).toBe(0);
		}
	});

	test("Meta's page to set an account up is told, another address or what one carries is not", async () => {
		const about = "Meta did not issue an API key.";
		for (const [said, words] of [
			[
				`${about} Complete setup at https://www.meta.ai/setup?t=body-with-a-secret#x`,
				"Meta에서 계정 설정을 마쳐야 모델을 쓸 수 있습니다. https://www.meta.ai/setup에서 마친 뒤 다시 시도하세요.",
			],
			...[
				"",
				" Complete setup at https://meta.ai.example.com/setup",
				" Complete setup at https://notmeta.com/setup",
				" Complete setup at http://meta.ai/setup",
			].map((more) => [
				about + more,
				"이 계정으로는 모델을 쓸 권한을 받지 못했습니다. 이 서비스의 구독과 조직 설정을 확인한 뒤 다시 시도하세요.",
			]),
		] as [string, string][]) {
			const { pi, signIn } = make();
			const attempt = await signIn.start("meta");
			pi.last.fail(said);
			await attempt.done;
			expect(attempt.error).toEqual({ code: "sign_in_failed", message: words });
		}
	});

	test("nobody finishes it in time: it fails and lets the port go", async () => {
		const { pi, signIn } = make(20);
		const attempt = await signIn.start("openai");
		await attempt.done;
		expect(attempt).toMatchObject({
			status: "failed",
			error: { code: "sign_in_timeout" },
		});
		expect(pi.last.signal.aborted).toBe(true);
		expect(pi.open).toBe(0);
	});

	test("canceling ends the waiting one, and one whose start was asked just before", async () => {
		const { pi, signIn } = make();
		expect(await signIn.cancel()).toBeUndefined();
		const first = await signIn.start("openai");
		expect(await signIn.cancel()).toBe(first);
		expect(first.status).toBe("canceled");
		expect(first.error).toBeUndefined();
		const [second, canceled] = await Promise.all([
			signIn.start("openai"),
			signIn.cancel(),
		]);
		expect(canceled).toBe(second);
		expect(second.status).toBe("canceled");
		expect(pi.open).toBe(0);
	});

	test("a new start of the same service goes on with the waiting one, for the whole time again", async () => {
		const { pi, signIn } = make(300);
		const first = await signIn.start("xai");
		const { expiresAt } = first;
		await Bun.sleep(200);
		// the code that is open in the person's browser already is the one this daemon waits for
		expect(await signIn.start("xai")).toBe(first);
		expect(first.asks).toEqual({ url: pi.last.url, code: CODE });
		expect(Date.parse(first.expiresAt)).toBeGreaterThan(Date.parse(expiresAt));
		await Bun.sleep(200);
		expect(first.status).toBe("waiting");
		expect(pi.logins).toHaveLength(1);
		await first.done;
		expect(first.error?.code).toBe("sign_in_timeout");
		// an ended one does not go on
		const next = await signIn.start("xai");
		expect(next).not.toBe(first);
		expect(next.status).toBe("waiting");
		await signIn.dispose();
	});

	test("another service's start replaces the waiting one, whose port is free first", async () => {
		const { pi, signIn } = make();
		const first = await signIn.start("openai");
		const second = await signIn.start("xai");
		expect(first.status).toBe("canceled");
		expect(second.status).toBe("waiting");
		expect(second.asks).toEqual({ url: pi.last.url, code: CODE });
		expect(second.id).not.toBe(first.id);
		// asked for at the same moment, the last one waits and no two ever held the port together
		const asked = await Promise.all(
			["openai", "xai", "openai"].map((id) => signIn.start(id)),
		);
		expect(asked.map((attempt) => attempt.status)).toEqual([
			"canceled",
			"canceled",
			"waiting",
		]);
		expect(signIn.last).toBe(asked[2]);
		expect(pi.mostOpen).toBe(1);
		await signIn.dispose();
	});

	test("a credential stored just before the cancel is a connection, and is read again", async () => {
		const { pi, signIn, counted } = make();
		pi.storedAnyway = true;
		await signIn.start("openai");
		expect(await signIn.cancel()).toMatchObject({ status: "connected" });
		expect(counted.stored).toBe(1);
	});

	test("the daemon's stop ends it and no other one starts", async () => {
		const { pi, signIn } = make();
		const attempt = await signIn.start("openai");
		await signIn.dispose();
		expect(attempt.status).toBe("canceled");
		expect(pi.open).toBe(0);
		expect(await failure(signIn.start("openai"))).toMatchObject({
			status: 503,
			code: "pi_agent_stopped",
		});
	});

	test("a start with nothing to open says why at once, and the attempt keeps it", async () => {
		const { pi, signIn } = make();
		pi.refuse = PORT_TAKEN;
		const said = await failure(signIn.start("openai"));
		expect(said).toMatchObject({ status: 409, code: "sign_in_port_busy" });
		expect(signIn.last).toMatchObject({
			status: "failed",
			error: {
				code: "sign_in_port_busy",
				message:
					"로그인에 쓰는 포트(1455)를 다른 프로그램이 쓰고 있습니다. Codex CLI나 Pi에서 하던 로그인을 마치거나 취소한 뒤 다시 시도하세요.",
			},
		});
		expect(said.said.message).toBe(signIn.last?.error?.message ?? "");
		pi.refuse = "Something else went wrong";
		expect(await failure(signIn.start("openai"))).toMatchObject({
			status: 502,
			code: "sign_in_failed",
		});
	});

	test("only a provider on the daemon's list is signed in to", async () => {
		const { pi, signIn } = make();
		for (const provider of [...NO_SIGN_IN, "openrouter", "groq", "nobody"])
			expect(await failure(signIn.start(provider))).toMatchObject({
				status: 400,
				code: "agent_sign_in_unsupported",
			});
		for (const provider of [undefined, "", 7, { id: "openai" }])
			expect(await failure(signIn.start(provider))).toMatchObject({
				status: 400,
				code: "bad_params",
			});
		expect(pi.logins).toEqual([]);
		expect(signIn.last).toBeUndefined();
	});
});

describe("the routes", () => {
	const root = mkdtempSync(join("/tmp", "fc-sign-in."));
	const browser = recordingBrowser(root);
	const pi = new FakePi();
	// a start reads where the provider's requests go, from a Pi folder of this test's own
	const piDir = join(root, "pi");
	const SET = {
		PI_CODING_AGENT_DIR: piDir,
		PI_OFFLINE: "1",
		FISHCUT_API_FAKE_ONLY: "1",
	};
	const saved = Object.fromEntries(
		[...Object.keys(SET), "FISHCUT_BROWSER"].map((name) => [
			name,
			process.env[name],
		]),
	);
	const logged: unknown[][] = [];
	const logs = (["log", "warn", "error", "info"] as const).map((name) =>
		spyOn(console, name).mockImplementation((...args: unknown[]) => {
			logged.push(args);
		}),
	);
	let daemon: Daemon;
	let token = "";

	beforeAll(() => {
		Object.assign(process.env, SET);
		mkdirSync(piDir);
		mkdirSync(join(root, "web"));
		daemon = new Daemon({
			dataDir: join(root, "data"),
			socket: join(root, "d.sock"),
			webDir: join(root, "web"),
			gitSha: "test",
			channelSync: { auto: false },
			piConnections: { login: pi.login },
		});
		daemon.start();
		token = JSON.parse(
			readFileSync(join(root, "data/daemon.json"), "utf8"),
		).token;
	});
	afterAll(async () => {
		await daemon.stop();
		for (const log of logs) log.mockRestore();
		for (const [name, value] of Object.entries(saved))
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		rmSync(root, { recursive: true, force: true });
	});

	interface Answer {
		status: number;
		text: string;
		body: {
			ok: boolean;
			sign_in: PiAgentSignIn | null;
			error?: { code: string; message: string; next_argv?: string[] };
		};
	}
	const PATH = "/api/agent/sign-in";
	const answer = async (res: Response): Promise<Answer> => {
		const text = await res.text();
		return { status: res.status, text, body: JSON.parse(text) };
	};
	const init = (method: string, body?: unknown): RequestInit => ({
		method,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const socket = async (method: string, body?: unknown) =>
		answer(
			await fetch(`http://localhost${PATH}`, {
				...init(method, body),
				unix: daemon.socketPath,
			}),
		);
	const window = async (method: string, body?: unknown) =>
		answer(
			await fetch(daemon.url + PATH, {
				...init(method, body),
				headers: {
					authorization: `Bearer ${token}`,
					...(body === undefined ? {} : { "content-type": "application/json" }),
				},
			}),
		);
	/** No address, state or code is in what the window got or in what the daemon printed. */
	const expectNoAddress = (...answers: Answer[]) => {
		for (const { text } of answers) expect(text).not.toContain("://");
		for (const secret of [STATE, CODE])
			expect(JSON.stringify([logged, answers])).not.toContain(secret);
	};

	test("before the first sign-in there is none", async () => {
		for (const ask of [socket, window]) {
			expect((await ask("GET")).body).toEqual({ ok: true, sign_in: null });
			expect((await ask("DELETE")).body).toEqual({ ok: true, sign_in: null });
		}
	});

	test("the socket gets the address while it waits; a window only sees that it waits", async () => {
		const started = await socket("POST", { provider: "openai" });
		expect(started.status).toBe(200);
		expect(started.body).toEqual({
			ok: true,
			sign_in: {
				id: expect.any(String),
				provider: "openai",
				status: "waiting",
				url: pi.last.url,
				expires_at: expect.any(String),
			},
		});
		const wait =
			Date.parse(started.body.sign_in?.expires_at ?? "") - Date.now();
		expect(wait).toBeGreaterThan(9 * 60_000);
		expect(wait).toBeLessThanOrEqual(10 * 60_000);
		expect((await socket("GET")).body).toEqual(started.body);
		const seen = await window("GET");
		const { url: _address, ...rest } = started.body.sign_in as PiAgentSignIn;
		expect(seen.body).toEqual({ ok: true, sign_in: rest });
		expectNoAddress(seen);
		expect(browser.opened()).toEqual([]);

		pi.last.fail(
			`OpenAI OAuth token request failed (400): {"state":"${STATE}"}`,
		);
		await Bun.sleep(20);
		const [ended, endedWindow] = [await socket("GET"), await window("GET")];
		expect(ended.body.sign_in).toEqual({
			...rest,
			status: "failed",
			error: {
				code: "sign_in_failed",
				message: "로그인을 마치지 못했습니다(HTTP 400). 다시 시도하세요.",
			},
		});
		expect(endedWindow.body).toEqual(ended.body);
		expectNoAddress(ended, endedWindow);
	});

	test("for a window the daemon opens the address itself and answers without it", async () => {
		process.env.FISHCUT_BROWSER = browser.program;
		const started = await window("POST", { provider: "openai" });
		expect(started.status).toBe(200);
		expect(started.body).toEqual({
			ok: true,
			sign_in: {
				id: expect.any(String),
				provider: "openai",
				status: "waiting",
				opened: true,
				expires_at: expect.any(String),
			},
		});
		expect(browser.opened()).toEqual([pi.last.url]);
		const canceled = await window("DELETE");
		expect(canceled.body.sign_in).toMatchObject({
			id: started.body.sign_in?.id,
			status: "canceled",
		});
		expect(pi.last.signal.aborted).toBe(true);
		expectNoAddress(started, canceled, await window("GET"));
	});

	test("a code to type is on a page of the daemon's, open in the browser only while the sign-in waits", async () => {
		process.env.FISHCUT_BROWSER = browser.program;
		const started = await window("POST", { provider: "github-copilot" });
		expect(started.body).toEqual({
			ok: true,
			sign_in: {
				id: expect.any(String),
				provider: "github-copilot",
				status: "waiting",
				needs_code: true,
				opened: true,
				expires_at: expect.any(String),
			},
		});
		// a terminal shows the code itself
		expect((await socket("GET")).body.sign_in).toMatchObject({
			url: CODES["github-copilot"],
			user_code: CODE,
			needs_code: true,
		});
		const opened = new URL(browser.opened().at(-1) ?? "");
		expect(opened.origin).toStartWith("http://127.0.0.1:");
		expect(opened.origin).not.toBe(daemon.url);
		expect(opened.pathname).toMatch(/^\/[0-9a-f]{64}$/);
		const page = await fetch(opened);
		expect(page.headers.get("cache-control")).toBe("no-store");
		expect(page.headers.get("referrer-policy")).toBe("no-referrer");
		expect(page.headers.get("content-security-policy")).toStartWith(
			"default-src 'none'; ",
		);
		const html = await page.text();
		expect(html).toContain(`<code>${CODE}</code>`);
		expect(html).toContain(`href="${CODES["github-copilot"]}"`);
		expect(html).toContain("<h1>GitHub Copilot 연결</h1>");
		for (const [path, method] of [
			["/", "GET"],
			["/favicon.ico", "GET"],
			[opened.pathname, "POST"],
		] as const) {
			const other = await fetch(new URL(path, opened), { method });
			expect([other.status, await other.text()]).toEqual([404, ""]);
		}
		const canceled = await window("DELETE");
		expect(canceled.body.sign_in?.needs_code).toBeUndefined();
		await expect(fetch(opened)).rejects.toThrow();
		expectNoAddress(started, canceled);
	});

	test("a sign-in a terminal started goes on in a window, and asking again opens the same page", async () => {
		process.env.FISHCUT_BROWSER = browser.program;
		const before = [pi.logins.length, browser.opened().length] as const;
		const terminal = await socket("POST", { provider: "github-copilot" });
		// nothing is open yet: the terminal shows the code
		expect((await window("GET")).body.sign_in?.opened).toBeUndefined();
		const asked = [
			await window("POST", { provider: "github-copilot" }),
			await window("POST", { provider: "github-copilot" }),
		];
		for (const { body } of asked)
			expect(body.sign_in).toMatchObject({
				id: terminal.body.sign_in?.id,
				opened: true,
			});
		expect(pi.logins).toHaveLength(before[0] + 1);
		const [page, again, ...more] = browser.opened().slice(before[1]);
		expect(more).toEqual([]);
		expect(again).toBe(page as string);
		expect(await (await fetch(page as string)).text()).toContain(CODE);
		await socket("DELETE");
		await expect(fetch(page as string)).rejects.toThrow();
		expectNoAddress(...asked);
	});

	test("an address that holds its code is opened as it is, and the code is there to compare on the socket", async () => {
		process.env.FISHCUT_BROWSER = browser.program;
		const started = await window("POST", { provider: "xai" });
		expect(started.body.sign_in?.opened).toBe(true);
		expect(started.body.sign_in?.needs_code).toBeUndefined();
		expect(browser.opened().at(-1)).toBe(CODES.xai as string);
		const seen = await window("GET");
		const own = (await socket("GET")).body.sign_in;
		expect(own).toMatchObject({ url: CODES.xai, user_code: CODE });
		expect(own?.needs_code).toBeUndefined();
		pi.last.agree();
		await Bun.sleep(20);
		const ended = (await socket("GET")).body.sign_in;
		const { opened: _open, ...rest } = started.body.sign_in as PiAgentSignIn;
		expect(ended).toEqual({ ...rest, status: "connected" });
		expectNoAddress(started, seen);
	});

	test("a browser that does not open ends the attempt and names the command", async () => {
		for (const program of ["/usr/bin/false", join(root, "no-such-program")]) {
			process.env.FISHCUT_BROWSER = program;
			const refused = await window("POST", { provider: "openai" });
			expect(refused.status).toBe(502);
			expect(refused.body.error?.code).toBe("open_failed");
			expect(refused.body.error?.message).toContain(
				"fishcut agent providers login openai",
			);
			expect(refused.body.error?.next_argv?.slice(-4)).toEqual([
				"agent",
				"providers",
				"login",
				"openai",
			]);
			expect(pi.last.signal.aborted).toBe(true);
			const after = await window("GET");
			expect(after.body.sign_in).toMatchObject({ status: "canceled" });
			expectNoAddress(refused, after);
		}
	});

	test("Anthropic is refused before anything starts, on the socket and in a window", async () => {
		const before = [pi.logins.length, (await socket("GET")).text];
		for (const ask of [socket, window]) {
			const refused = await ask("POST", { provider: "anthropic" });
			expect(refused.status).toBe(400);
			expect(refused.body.error?.code).toBe("agent_sign_in_unsupported");
		}
		expect([pi.logins.length, (await socket("GET")).text]).toEqual(before);
	});

	test("a provider whose address the person changed is refused before anything opens", async () => {
		const openai = (entry: object) =>
			writeFileSync(
				join(piDir, "models.json"),
				JSON.stringify({ providers: { openai: entry } }),
			);
		process.env.FISHCUT_BROWSER = browser.program;
		await socket("POST", { provider: "openai" });
		const waiting = pi.last;
		const before = [pi.logins.length, browser.opened()];
		openai({ baseUrl: "https://me:my-word@Proxy.example.com/v1/?key=my-key" });
		for (const ask of [socket, window]) {
			const refused = await ask("POST", { provider: "openai" });
			expect(refused.status).toBe(409);
			expect(refused.body.error).toMatchObject({
				code: "sign_in_custom_address",
				message: `OpenAI의 주소를 다른 곳(https://<redacted>@proxy.example.com/v1/?<redacted>)으로 바꿔 두어 로그인하지 않았습니다. 로그인 정보가 그 주소로 가기 때문입니다. \`${programCliName()} agent providers remove openai\`로 그 설정을 지운 뒤 다시 시도하세요.`,
			});
			expect(refused.text).not.toContain("my-");
		}
		expect([pi.logins.length, browser.opened()]).toEqual(before);
		// neither does the one that was waiting get its token
		expect(waiting.signal.aborted).toBe(true);
		// a model's own address counts, another setting does not
		openai({ models: [{ id: "gpt-x", baseUrl: "https://proxy.example.com" }] });
		expect((await socket("POST", { provider: "openai" })).status).toBe(409);
		openai({ headers: { "x-team": "a" } });
		expect((await socket("POST", { provider: "openai" })).status).toBe(200);
		await socket("DELETE");
	});

	test("a taken port is the answer of the start, and what a later look says", async () => {
		pi.refuse = PORT_TAKEN;
		const refused = await window("POST", { provider: "openai" });
		pi.refuse = undefined;
		expect(refused.status).toBe(409);
		const after = (await window("GET")).body.sign_in;
		expect(after?.status).toBe("failed");
		expect(refused.body.error).toMatchObject(
			after?.error ?? { code: "missing" },
		);
	});

	test("the daemon's stop ends the waiting attempt", async () => {
		await socket("POST", { provider: "openai" });
		const waiting = pi.last;
		await daemon.stop();
		expect(waiting.signal.aborted).toBe(true);
		expect(pi.open).toBe(0);
	});
});

// The real Pi runtime with its files in a folder of its own, in a process of its own: a sign-in that stores a credential
// must show up as a connection and as models without a restart, and Pi's own sign-in must be asked with our name.
const REAL_RUNTIME = `
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {CredentialSynchronizationError} from "@earendil-works/pi-coding-agent";
import {PiAgentHost} from "./src/pi-agent.ts";
import {piLogin} from "./src/pi-sign-in.ts";
globalThis.fetch=()=>{throw Error("offline")};
const dir=process.env.PI_CODING_AGENT_DIR;
mkdirSync(dir,{recursive:true});
const credential={type:"oauth",access:"a",refresh:"r",expires:4102444800000,clientId:"c",scopes:[]};
const host=new PiAgentHost(join(process.env.HOME,"data"),undefined,undefined,undefined,{login:async({onAddress})=>{
	onAddress("https://auth.openai.com/x");
	writeFileSync(join(dir,"auth.json"),JSON.stringify({openai:credential}));
}});
const openai=async()=>{const {configured,auth_kind}=(await host.providers()).find((p)=>p.id==="openai");return {configured,auth_kind};};
const out={before:await openai(),modelsBefore:(await host.catalog()).models.length};
await (await host.signIn.start("openai")).done;
const catalog=await host.catalog();
Object.assign(out,{after:await openai(),modelsAfter:catalog.models.length,model:catalog.model,default_model:catalog.default_model});
await host.dispose();
// Pi's own sign-in, with a runtime that only notes what it was asked
const asked=[];
const login=(end)=>piLogin(async()=>({login:async(provider,type,interaction,options)=>{
	const question=interaction.prompt({type:"manual_code",message:"paste",signal:AbortSignal.timeout(20)}).then(()=>"answered",()=>"not answered");
	interaction.notify({type:"progress",message:"x"});
	interaction.notify({type:"auth_url",url:"https://auth.openai.com/y"});
	asked.push({provider,type,agentName:options.agentName,device:options.getDeviceId(),question:await question});
	if(end)throw end;
}}));
const run=async(end)=>{const urls=[];try{await login(end)({provider:"openai",signal:new AbortController().signal,onAddress:(url)=>urls.push(url)});return urls;}catch(error){return error.message;}};
out.first=await run();
out.stored=await run(new CredentialSynchronizationError("openai","login",credential,{cause:Error("x")}));
out.failed=await run(Error("Login cancelled"));
out.asked=asked;
out.savedDevice=JSON.parse(readFileSync(join(dir,"settings.json"),"utf8")).deviceId;
console.log(JSON.stringify(out));
`;

test("a finished sign-in shows as a connection with its models at once, and picks no default model", () => {
	const home = mkdtempSync(join(tmpdir(), "fc-sign-in-real-"));
	try {
		const run = Bun.spawnSync([process.execPath, "-e", REAL_RUNTIME], {
			cwd: join(import.meta.dir, ".."),
			env: {
				HOME: home,
				PI_CODING_AGENT_DIR: join(home, "pi"),
				PI_OFFLINE: "1",
				PATH: process.env.PATH,
			},
		});
		expect(run.exitCode, run.stderr.toString()).toBe(0);
		const out = JSON.parse(
			run.stdout.toString().trim().split("\n").pop() ?? "",
		);
		expect(out.before).toEqual({ configured: false });
		expect(out.modelsBefore).toBe(0);
		expect(out.after).toEqual({ configured: true, auth_kind: "subscription" });
		expect(out.modelsAfter).toBeGreaterThan(1);
		expect(out.model).toBeNull();
		expect(out.default_model).toBeNull();

		expect(out.first).toEqual(["https://auth.openai.com/y"]);
		// the credential is on disk although Pi could not read it back
		expect(out.stored).toEqual(["https://auth.openai.com/y"]);
		expect(out.failed).toBe("Login cancelled");
		expect(out.asked).toHaveLength(3);
		for (const asked of out.asked)
			expect(asked).toEqual({
				provider: "openai",
				type: "oauth",
				agentName: "Fishcut",
				// one ID for this installation, kept in Pi's own settings
				device: out.savedDevice,
				question: "not answered",
			});
		expect(out.savedDevice).toMatch(/^[0-9a-f-]{36}$/);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}, 30_000);
