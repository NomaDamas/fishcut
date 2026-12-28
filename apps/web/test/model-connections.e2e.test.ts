// proof: heavy browser
// 모델과 연결 (#2590, #2794, #2826) in a real page against a daemon in this process, whose account sign-ins, OpenAI and
// Claude Code are stand-ins. A browser tab signs in to a subscription and shows the CLI command for every other change;
// the app's window makes them through its bridge, here the same functions of apps/desktop/bridge.cjs with the real CLI.
// Pi's folder is a temporary one, the person's browser is a program that notes addresses, and the clipboard is a stand-in
// in the page.
import { afterAll, beforeAll, beforeEach, expect } from "bun:test";
import { execFile } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import type { Page } from "playwright";
import { expect as see } from "playwright/test";
import { recordingBrowser } from "../../../packages/core/publishing/test/recording-browser.ts";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { Daemon } from "../../server/src/daemon.ts";
import type { PiSignInLogin } from "../../server/src/pi-sign-in.ts";
import { installFakeClaude } from "../../server/test/fake-claude.ts";
import { buildWeb } from "../build.ts";
import { accessible } from "./accessible.ts";

const {
	providerSaveHandler,
	runProviderCli,
} = require("../../desktop/bridge.cjs");

const KEY = "sk-ui-model-CANARY-0001";
const ADDRESS =
	"https://auth.openai.com/api/accounts/authorize?state=the-state-CANARY";
const root = realpathSync(mkdtempSync(join(tmpdir(), "fc-models-web.")));
const pi = join(root, "pi");
const AUTH = join(pi, "auth.json");
const readJson = (path: string) =>
	existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
mkdirSync(join(root, "bin"));
const person = recordingBrowser(join(root, "bin"));
// the clipboard of a shell that runs a command the page showed
const PASTE = join(root, "bin", "pbpaste");
writeFileSync(PASTE, `#!/bin/sh\nprintf %s '${KEY}'\n`);
chmodSync(PASTE, 0o755);
const SET: Record<string, string> = {
	PI_CODING_AGENT_DIR: pi,
	PI_OFFLINE: "1",
	FISHCUT_KEY_STORE: "memory",
	FISHCUT_API_FAKE_ONLY: "1",
	FISHCUT_BROWSER: person.program,
	// the developer's own keys take no part; one service is connected by its environment variable
	ANTHROPIC_API_KEY: "",
	ANTHROPIC_OAUTH_TOKEN: "",
	OPENAI_API_KEY: "",
	GEMINI_API_KEY: "",
	OPENROUTER_API_KEY: "from-the-environment",
};
const saved = Object.fromEntries(
	Object.keys(SET).map((name) => [name, process.env[name]]),
);

/** The account sign-in the person finishes, or does not, in their browser. */
let signIn:
	| { agree(more?: object): void; refuse(): void; signal: AbortSignal }
	| undefined;
const chatgpt = {
	type: "oauth",
	access: "secret-access",
	refresh: "secret-refresh",
	expires: 4102444800000,
	clientId: "issued",
};
/** GitHub asks the person to type the code; the address of the others holds it. */
const CODE = "CODE-CANARY";
const CODES: Readonly<Record<string, string>> = {
	"github-copilot": "https://github.com/login/device",
	xai: `https://accounts.x.ai/oauth2/device?user_code=${CODE}`,
};
const login: PiSignInLogin = ({ provider, signal, onAddress }) =>
	new Promise((resolve, reject) => {
		signal.addEventListener("abort", () => reject(new Error("aborted")));
		signIn = {
			signal,
			agree(more = {}) {
				writeFileSync(
					AUTH,
					JSON.stringify({
						...readJson(AUTH),
						[provider]: { ...chatgpt, ...more },
					}),
				);
				resolve();
			},
			refuse: () =>
				reject(new Error("ChatGPT authorization failed: access_denied")),
		};
		onAddress(CODES[provider] ?? ADDRESS, CODES[provider] && CODE);
	});
/** The person's own server: its models, and the key it wants. */
const llm = { models: ["qwen3:8b"], key: "" };
let openAIAnswers = true;
const claude = installFakeClaude(root);
/** Whether this build runs Claude Code. */
let runsClaude = true;

let daemon: Daemon;
let server: ReturnType<typeof Bun.serve>;
let browser: BrowserSession;
beforeAll(async () => {
	Object.assign(process.env, SET);
	server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			if (llm.key && req.headers.get("authorization") !== `Bearer ${llm.key}`)
				return new Response("", { status: 401 });
			return new URL(req.url).pathname === "/v1/models"
				? Response.json({ data: llm.models.map((id) => ({ id })) })
				: new Response("", { status: 404 });
		},
	});
	daemon = new Daemon({
		dataDir: join(root, "data"),
		projectsRoot: join(root, "projects"),
		webDir: await buildWeb(join(root, "web")),
		channelSync: { auto: false },
		piConnections: {
			login,
			claudeCode: {
				get offered() {
					return runsClaude;
				},
				env: claude.env,
			},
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
	browser = await openBrowser({ outDir: process.env.FISHCUT_E2E_OUT ?? root });
	await browser.context.addInitScript(() => {
		Object.defineProperty(navigator, "clipboard", {
			value: {
				writeText: async (text: string) => {
					Reflect.set(window, "copied", text);
				},
			},
		});
	});
	await browser.context.exposeFunction("bridgeSave", (body: unknown) =>
		save({}, body),
	);
	await browser.context.exposeFunction("bridgeRemove", (id: string) =>
		runProviderCli(cli(), "remove", id, undefined, execFile),
	);
}, 60_000);
beforeEach(async () => {
	rmSync(pi, { recursive: true, force: true });
	mkdirSync(pi);
	for (const [method, path, body] of [
		["PUT", "models/default", { model: null }],
		["DELETE", "providers/claude-code"],
	] as const) {
		const cleared = await fetch(`http://localhost/api/agent/${path}`, {
			method,
			...(body ? { body: JSON.stringify(body) } : {}),
			unix: daemon.socketPath,
		});
		expect(cleared.status).toBe(200);
	}
	claude.set({});
	signIn = undefined;
	openAIAnswers = true;
	Object.assign(llm, { models: ["qwen3:8b"], key: "" });
	asked.length = 0;
	answer = 0;
});
afterAll(async () => {
	await browser?.close();
	await daemon?.stop();
	server?.stop(true);
	for (const [name, value] of Object.entries(saved))
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	rmSync(root, { recursive: true, force: true });
});

/** The app's own confirmation (a native window in the app): what it asked, and the button the person presses. */
const asked: { type: string; message: string; detail: string }[] = [];
let answer: number | Promise<number> = 0;
const cli = () => ({
	bun: process.execPath,
	main: join(PROGRAM_ROOT, "apps/cli/main.ts"),
	cwd: PROGRAM_ROOT,
	env: { ...process.env, FISHCUT_SOCKET: daemon.socketPath },
});
/** Runs a command the page showed, as the person's shell reads it. */
async function run(command: string) {
	const ran = Bun.spawn(
		[
			"/bin/sh",
			"-c",
			command.replace(/\S+(?= agent providers )/, "bun apps/cli/main.ts"),
		],
		{
			cwd: PROGRAM_ROOT,
			env: {
				...process.env,
				PATH: `${join(root, "bin")}:${process.env.PATH}`,
				FISHCUT_SOCKET: daemon.socketPath,
			},
			stdout: "ignore",
			stderr: "pipe",
			timeout: 20_000,
		},
	);
	expect(await ran.exited, await new Response(ran.stderr).text()).toBe(0);
}
const window_ = { isDestroyed: () => false };
const save = providerSaveHandler({
	ownWindow: () => window_,
	cliOf: cli,
	execFile,
	showMessageBox: async (_: unknown, options: (typeof asked)[number]) => {
		asked.push(options);
		return { response: await answer };
	},
});

/** The section in a new page: a browser tab, or the app's window with its bridge. */
async function open(where: "tab" | "app") {
	const page = await browser.context.newPage();
	page.setDefaultTimeout(10_000);
	if (where === "app")
		await page.addInitScript(() => {
			window.fishcutDesktop = {
				providerSave: Reflect.get(window, "bridgeSave"),
				providerRemove: Reflect.get(window, "bridgeRemove"),
			};
		});
	await page.goto(`${daemon.launchUrl}#/?settings=providers`);
	const at = (id: string) => page.getByTestId(id);
	await at("model-services-add").waitFor();
	return {
		page,
		at,
		row: (id: string) => at(`model-service-${id}`),
		add: async (...items: string[]) => {
			await at("model-services-add").click();
			for (const item of items) await at(`menu-item-${item}`).click();
		},
		menu: async (id: string, item: string) => {
			await at(`model-service-${id}-menu`).click();
			await page.getByRole("menuitem", { name: item }).click();
		},
		focus: () => page.evaluate(() => window.dispatchEvent(new Event("focus"))),
	};
}
const close = async (page: Page) => {
	expect(browser.errors).toEqual([]);
	await page.close();
};

browserTest(
	"a tab signs in to ChatGPT in the person's browser: the page never has the address, and a refusal says why",
	async () => {
		const { page, at, row, add, menu } = await open("tab");
		// what the environment connects has a row, and nothing here takes it away
		await see(row("openrouter")).toContainText("환경 변수에서 읽은 API 키");
		await add("sign-in:openai");
		await see(at("model-sign-in-dialog")).toContainText("ChatGPT 구독");
		const start = at("model-sign-in-start");
		await see(start).toHaveText("ChatGPT로 계속하기");
		await see(start).toBeFocused();
		await start.click();
		await at("model-sign-in-waiting").waitFor();
		expect(person.opened()).toEqual([ADDRESS]);
		signIn?.refuse();
		await see(page.getByRole("alert")).toHaveText(
			"로그인 화면에서 연결을 허용하지 않았습니다.",
		);
		await start.click();
		await at("model-sign-in-waiting").waitFor();
		signIn?.agree();
		await see(row("openai")).toContainText(
			"연결했습니다. ChatGPT 구독 사용 중",
		);
		await see(at("model-sign-in-dialog")).toHaveCount(0);
		await page.reload();
		await see(row("openai")).toContainText("ChatGPT 구독 사용 중");
		// the plan is named where a model is picked, and the model picked is the default one
		await at("agent-default-model").click();
		const plan = page.getByRole("group", { name: "OpenAI" });
		await see(plan).toContainText("ChatGPT 구독 사용 중");
		const picked = plan.getByRole("option").first();
		const id = await picked.getAttribute("data-model-id");
		await picked.click();
		await see(at("agent-default-model")).toHaveAttribute(
			"data-model-id",
			String(id),
		);
		await see(at("agent-default-model")).toBeFocused();
		await see(page.getByText("새 대화에 씁니다. ChatGPT 구독")).toBeVisible();
		expect(await page.content()).not.toContain("CANARY");
		// whatever takes the dialog away gives the sign-in up: its own button, or the browser's back
		const signInAgain = async () => {
			await menu("openai", "다시 로그인");
			await start.click();
			await at("model-sign-in-waiting").waitFor();
			return signIn;
		};
		const go = (hash: string) =>
			page.evaluate((to) => {
				location.hash = to;
			}, hash);
		await go("#/");
		await go("#/?settings=providers");
		for (const leave of [
			() => page.keyboard.press("Escape"),
			() => page.evaluate(() => history.back()),
		]) {
			const waiting = await signInAgain();
			await leave();
			await see(at("model-sign-in-dialog")).toHaveCount(0);
			await until(() => waiting?.signal.aborted === true);
		}
		await go("#/?settings=providers");
		await see(row("openai")).toContainText("ChatGPT 구독 사용 중");
		// a page that was loaded again finds the sign-in it left waiting
		const left = await signInAgain();
		await page.reload();
		await menu("openai", "다시 로그인");
		await at("model-sign-in-waiting").waitFor();
		expect(left?.signal.aborted).toBe(false);
		left?.agree();
		await see(row("openai")).toContainText(
			"연결했습니다. ChatGPT 구독 사용 중",
		);
		await close(page);
	},
	60_000,
);

browserTest(
	"a tab signs in with a code: only the page in the person's browser has it, and that page leads to the service",
	async () => {
		const { page, at, row, add, menu } = await open("tab");
		const start = at("model-sign-in-start");
		await add("sign-in:github-copilot");
		await see(at("model-sign-in-dialog")).toContainText(
			"GitHub 도구의 이름(GitHub Copilot Plugin)으로 로그인하므로",
		);
		await start.click();
		await see(at("model-sign-in-waiting")).toContainText("코드를 복사해");
		const theirs = await browser.context.newPage();
		const copied: string[] = [];
		await theirs.exposeFunction("noteCopied", (text: string) => {
			copied.push(text);
		});
		await theirs.route("https://github.com/**", (route) =>
			route.fulfill({ contentType: "text/html", body: "GitHub" }),
		);
		const address = String(person.opened().at(-1));
		expect(address).toStartWith("http://127.0.0.1:");
		// opened again it is the same page with the same code, so the person may finish on either one
		const count = person.opened().length;
		await start.click();
		await until(() => person.opened().length === count + 1);
		expect(person.opened().at(-1)).toBe(address);
		await at("model-sign-in-waiting").waitFor();
		await theirs.goto(address);
		// the page goes away with its click: what it copies is noted here
		await theirs.evaluate(() => {
			navigator.clipboard.writeText = Reflect.get(window, "noteCopied");
		});
		await see(theirs.getByText(CODE)).toBeVisible();
		await see(theirs.getByRole("link")).toBeFocused();
		const out = process.env.FISHCUT_E2E_OUT;
		for (const colorScheme of out ? (["light", "dark"] as const) : []) {
			await theirs.emulateMedia({ colorScheme });
			await theirs.screenshot({
				path: join(String(out), `sign-in-code-${colorScheme}.png`),
			});
		}
		await theirs.keyboard.press("Enter");
		await theirs.waitForURL(String(CODES["github-copilot"]));
		expect(copied).toEqual([CODE]);
		await theirs.close();
		expect(await page.content()).not.toContain("CANARY");
		signIn?.agree();
		await see(row("github-copilot")).toContainText(
			"연결했습니다. GitHub Copilot 구독 사용 중",
		);
		// an organization can turn every model off: the account is signed in and has none
		await menu("github-copilot", "다시 로그인");
		await start.click();
		await at("model-sign-in-waiting").waitFor();
		signIn?.agree({ availableModelIds: [] });
		await see(row("github-copilot").getByRole("alert")).toContainText(
			"이 계정으로 쓸 수 있는 모델이 없습니다",
		);
		await page.reload();
		await see(row("github-copilot")).toContainText(
			"GitHub Copilot 구독, 쓸 수 있는 모델 없음",
		);
		await menu("github-copilot", "연결 해제");
		await see(at("model-leave-dialog")).toContainText(
			"서비스에 남은 권한은 그 서비스의 계정 설정에서 취소하세요",
		);
		await page.keyboard.press("Escape");
		await menu("github-copilot", "API 키로 바꾸기");
		await see(at("model-key-dialog")).toContainText(
			"쓴 만큼 GitHub Copilot에서 요금을 청구합니다. 서비스에 남은 권한은 그 서비스의 계정 설정에서 취소하세요.",
		);
		await page.keyboard.press("Escape");

		// an address that holds the code is opened as it is
		await add("sign-in:xai");
		await start.click();
		await see(at("model-sign-in-waiting")).toContainText(
			"브라우저에서 로그인을 마치면",
		);
		expect(person.opened().at(-1)).toBe(String(CODES.xai));
		expect(await page.content()).not.toContain("CANARY");
		// a page that was loaded again goes on with it in the dialog of that service only
		const left = signIn;
		await page.reload();
		const looked = page.waitForResponse("**/api/agent/sign-in");
		await add("sign-in:meta");
		await (await looked).finished();
		await Bun.sleep(100);
		await see(start).toHaveText("Meta로 계속하기");
		await page.keyboard.press("Escape");
		expect(left?.signal.aborted).toBe(false);
		await add("sign-in:xai");
		await at("model-sign-in-waiting").waitFor();
		await page.keyboard.press("Escape");
		await until(() => left?.signal.aborted === true);

		// one that a terminal started stays the terminal's, until the person goes on with it here
		const started = await fetch("http://localhost/api/agent/sign-in", {
			method: "POST",
			body: JSON.stringify({ provider: "xai" }),
			unix: daemon.socketPath,
		});
		expect(started.status).toBe(200);
		const terminal = signIn;
		const seen = page.waitForResponse("**/api/agent/sign-in");
		await add("sign-in:xai");
		await (await seen).finished();
		await Bun.sleep(100);
		await see(start).toHaveText("Grok으로 계속하기");
		await page.keyboard.press("Escape");
		expect(terminal?.signal.aborted).toBe(false);
		await add("sign-in:xai");
		await start.click();
		await at("model-sign-in-waiting").waitFor();
		expect(signIn).toBe(terminal);
		signIn?.agree();
		await see(row("xai")).toContainText(
			"로그인했습니다. 구독이 있는 계정인지는 첫 대화에서 알 수 있습니다.",
		);
		await close(page);
	},
	60_000,
);

browserTest(
	"a tab shows the command for every other change, and the port refuses to make it",
	async () => {
		const { page, at, row, add, menu } = await open("tab");
		await add("key:google");
		await see(at("model-key-input")).toHaveCount(0);
		await at("model-key-command-box").getByRole("button").click();
		const copied = await page.evaluate(() => Reflect.get(window, "copied"));
		expect(copied).toContain("agent providers register google --params -");
		await at("model-reread").click();
		await see(page.getByRole("alert")).toContainText("아직 바뀌지 않았습니다");
		await run(String(copied));
		expect(readJson(AUTH).google).toEqual({ type: "api_key", key: KEY });
		await at("model-reread").click();
		await see(row("google")).toContainText("저장된 키가 있습니다");

		await add("server:");
		await at("model-server-address").fill(`127.0.0.1:${server.port}`);
		await at("model-server-name").fill("Tom's server");
		await run(await at("model-server-command").innerText());
		await at("model-reread").click();
		await see(row("tom-s-server")).toContainText("모델 1개를 찾았습니다");
		await see(row("tom-s-server")).toContainText("Tom's server");

		await menu("tom-s-server", "모델 다시 찾기");
		await see(at("model-look-again-command")).toContainText(
			`agent providers register tom-s-server --params '{"discover_models":true}'`,
		);
		await page.keyboard.press("Escape");
		await menu("tom-s-server", "연결 해제");
		await see(at("model-leave-command")).toContainText(
			"agent providers remove tom-s-server",
		);
		expect(await at("model-leave").count()).toBe(0);
		const refused = await page.evaluate(async () => {
			const r = await fetch("/api/agent/providers/tom-s-server", {
				method: "DELETE",
			});
			return [r.status, (await r.json()).error.code];
		});
		expect(refused).toEqual([403, "socket_only"]);
		browser.errors.length = 0;
		await page.keyboard.press("Escape");

		// a build that does not run Claude Code: Claude's plan is not signed in to here, and there are two ways to use it
		runsClaude = false;
		try {
			await page.reload();
			await add("claude");
			await at("model-claude-agents").click();
			await at("external-agent-claude-code").waitFor();
			expect(new URL(page.url()).hash).toContain("settings=agents");
		} finally {
			runsClaude = true;
		}
		await close(page);
	},
	60_000,
);

/** Pi signed in to a Claude account, with its model as Pi's default: what a person had before #2826. */
const piOnClaude = () => {
	writeFileSync(
		AUTH,
		JSON.stringify({ anthropic: { ...chatgpt, clientId: undefined } }),
	);
	writeFileSync(
		join(pi, "settings.json"),
		JSON.stringify({
			defaultProvider: "anthropic",
			defaultModel: "claude-opus-4-8",
		}),
	);
};

browserTest(
	"Claude Code takes the place of Pi's Claude sign-in: a tab says what is missing step by step, then shows the command",
	async () => {
		piOnClaude();
		const { page, at, row } = await open("tab");
		const settings = page.url();
		// what the person meets first: the prompt says why nothing goes, and where to change it
		await page.goto(settings.replace(/#.*/, "#/"));
		await see(at("ai-hero")).toContainText(
			"Pi의 Claude 로그인은 쓰지 않습니다. 설정에서 Claude를 연결하거나 다른 모델을 고르세요.",
		);
		await page.goto(settings);
		await see(row("anthropic")).toContainText(
			"Pi의 Claude 로그인은 쓰지 않습니다",
		);
		const change = row("anthropic").getByRole("button", {
			name: "Claude Code로 바꾸기",
		});
		const dialog = at("model-claude-code-dialog");
		const command = at("model-claude-code-command");
		// not installed: the page that tells how
		const status = "**/api/agent/claude-code";
		await page.route(status, (route) =>
			route.fulfill({
				json: {
					ok: true,
					claude_code: {
						state: "missing",
						needs: "2.1.295",
						connected: false,
					},
				},
			}),
		);
		await change.click();
		await see(at("model-claude-code-setup")).toBeFocused();
		await see(at("model-claude-code-setup")).toHaveAttribute(
			"href",
			/^https:\/\/code\.claude\.com\//,
		);
		await see(at("model-claude-code-waiting")).toContainText("설치를 마치면");
		const readable = () =>
			accessible(page, '[data-testid="model-claude-code-dialog"]');
		await readable();
		// each step comes by itself once the one before it is done, and takes the focus: Escape closes at any of them
		claude.set({ version: "2.1.210" });
		await page.unroute(status);
		await see(command).toHaveText("claude update");
		await see(dialog).toContainText("오래됐습니다(2.1.210)");
		await see(dialog.getByRole("button", { name: "복사" })).toBeFocused();
		await readable();
		claude.set({ auth: { loggedIn: false } });
		await see(command).toHaveText("claude auth login");
		await dialog.getByRole("button", { name: "복사" }).click();
		expect(await page.evaluate(() => Reflect.get(window, "copied"))).toBe(
			"claude auth login",
		);
		await page.keyboard.press("Escape");
		await see(dialog).toHaveCount(0);
		await change.click();
		await see(command).toHaveText("claude auth login");
		claude.set({});
		await see(dialog).toContainText("로그인돼 있습니다(Claude Max)");
		await see(at("model-claude-code-terms")).toContainText(
			"기본 모델을 Claude Opus로 바꿉니다. 지금 기본 모델은 Pi의 Claude 로그인으로 쓰던 것이라 쓸 수 없습니다.",
		);
		await readable();
		await see(command).toContainText("agent providers login claude-code");
		await see(dialog.getByRole("button", { name: "복사" })).toBeFocused();
		await at("model-reread").click();
		await see(dialog.getByRole("alert")).toContainText(
			"아직 바뀌지 않았습니다",
		);
		await run(await command.innerText());
		await at("model-reread").click();
		await see(row("claude-code")).toContainText(
			"연결했습니다. 이 컴퓨터의 Claude Code로 실행, Claude Max",
		);
		// the sign-in that is not used has no row any more, and its line of models goes on
		await see(row("anthropic")).toHaveCount(0);
		await see(at("agent-default-model")).toHaveAttribute(
			"data-model-id",
			"claude-code/opus",
		);
		await at("agent-default-model").click();
		const models = page.getByRole("group", {
			name: "Claude, 이 컴퓨터의 Claude Code로 실행",
		});
		await see(models.getByRole("option")).toHaveCount(4);
		await page.keyboard.press("Escape");
		// Pi's own sign-in stayed where it was
		expect(readJson(AUTH).anthropic.type).toBe("oauth");
		expect(claude.runs()).toEqual([]);
		await close(page);
	},
	60_000,
);

browserTest(
	"the app connects Claude Code after its own question, says when it is signed out and goes on by itself",
	async () => {
		const { page, at, row, add, menu, focus } = await open("app");
		const dialog = at("model-claude-code-dialog");
		await add("claude");
		await see(at("model-claude-code-terms")).toContainText(
			"Claude Code가 Anthropic에 보냅니다",
		);
		await see(at("model-claude-code-connect")).toBeFocused();
		// the other ways read as links: without a style of their own they are the browser's grey buttons
		for (const name of [
			"API 키로 쓰기",
			"터미널의 Claude Code에서 Fishcut 쓰기",
		])
			await see(dialog.getByRole("button", { name })).toHaveCSS(
				"border-top-width",
				"0px",
			);
		answer = 1;
		await at("model-claude-code-connect").click();
		await until(() => asked.length === 1);
		expect(asked[0]?.message).toBe("이 컴퓨터의 Claude Code를 연결할까요?");
		await see(at("model-claude-code-connect")).toBeEnabled();
		await see(row("claude-code")).toHaveCount(0);
		// signed out between the look and the press: the daemon's own reason
		answer = 0;
		claude.set({ auth: { loggedIn: false } });
		await at("model-claude-code-connect").click();
		await see(dialog.getByRole("alert")).toContainText("claude auth login");
		claude.set({});
		await at("model-claude-code-connect").click();
		await see(row("claude-code")).toContainText("연결했습니다");
		expect(asked).toHaveLength(3);

		// signed out later: the row says so, and its button leads to the step that is missing
		claude.set({ auth: { loggedIn: false } });
		await page.reload();
		await see(row("claude-code")).toContainText("로그인되어 있지 않습니다");
		await row("claude-code").getByRole("button", { name: "다시 연결" }).click();
		await see(at("model-claude-code-command")).toHaveText("claude auth login");
		claude.set({});
		await see(dialog).toHaveCount(0);
		await see(row("claude-code")).toContainText("Claude Max");
		expect(asked).toHaveLength(3);

		// the two other ways to Claude
		await menu("claude-code", "연결 해제");
		await see(at("model-leave-dialog")).toContainText(
			"Claude Code의 로그인은 그대로 둡니다",
		);
		await at("model-leave").click();
		await see(row("claude-code")).toHaveCount(0);
		await add("claude");
		await dialog.getByRole("button", { name: "API 키로 쓰기" }).click();
		await see(at("model-key-dialog")).toContainText("Anthropic 연결");
		await page.keyboard.press("Escape");
		await add("claude");
		await dialog
			.getByRole("button", { name: "터미널의 Claude Code에서 Fishcut 쓰기" })
			.click();
		await at("external-agent-claude-code").waitFor();
		await focus();
		expect(claude.runs()).toEqual([]);
		// the browser notes the refusal too
		browser.errors.length = 0;
		await close(page);
	},
	60_000,
);

browserTest(
	"the app keeps the OpenAI API key and ChatGPT subscription as separate connections",
	async () => {
		const { page, at, row, add, menu, focus } = await open("app");
		await add("key:openai-api");
		await see(at("model-key-dialog")).toContainText("키 발급 페이지");
		// 취소 in the app's own window changes nothing and is no failure; the key has left the page
		answer = 1;
		await at("model-key-input").fill(KEY);
		await page.keyboard.press("Enter");
		await see(at("model-key-input")).toHaveValue("");
		await until(() => asked.length === 1);
		expect(JSON.stringify(asked)).not.toContain(KEY);
		await see(at("model-key-save")).toBeEnabled();
		await see(page.getByRole("alert")).toHaveCount(0);
		expect(readJson(AUTH)?.["openai-api"]).toBeUndefined();
		answer = 0;
		await at("model-key-input").fill(` ${KEY} `);
		await at("model-key-save").click();
		await see(row("openai-api")).toContainText("키를 저장했습니다");
		expect(readJson(AUTH)["openai-api"]).toEqual({
			type: "api_key",
			key: KEY,
		});
		expect(await page.content()).not.toContain(KEY);
		await page.getByText("새 대화에 쓸 모델을 고르세요.").waitFor();

		// closing its dialog takes a save back no more: the card says how it goes, and nothing else starts meanwhile
		const pressed = Promise.withResolvers<number>();
		answer = pressed.promise;
		await add("key:anthropic");
		await at("model-key-input").fill(KEY);
		await page.keyboard.press("Enter");
		await until(() => asked.length === 3);
		await see(at("model-key-save").locator("svg")).toHaveCount(1);
		await at("model-key-dialog").getByRole("button", { name: "닫기" }).click();
		await see(at("model-services-note")).toHaveText("저장 중…");
		await see(at("model-services-note").locator("svg")).toHaveCount(1);
		await see(at("model-services-add")).toBeDisabled();
		await see(at("model-service-openai-api-menu")).toBeDisabled();
		pressed.resolve(0);
		await see(row("anthropic")).toContainText("키를 저장했습니다");
		await see(at("model-services-add")).toBeEnabled();
		answer = 0;

		// the subscription is added beside the API key
		await add("sign-in:openai");
		await at("model-sign-in-start").click();
		await at("model-sign-in-waiting").waitFor();
		signIn?.agree();
		await see(row("openai")).toContainText(
			"연결했습니다. ChatGPT 구독 사용 중",
		);
		await see(row("openai-api")).toContainText("API 키");

		// what another program connected is there when the person comes back to the window, its models too
		const made = {
			anthropic: { ...chatgpt, clientId: undefined },
			groq: { type: "api_key", key: "of-another-program" },
		};
		writeFileSync(AUTH, JSON.stringify({ ...readJson(AUTH), ...made }));
		await focus();
		await see(row("anthropic")).toContainText(
			"Pi의 Claude 로그인은 쓰지 않습니다",
		);
		await see(row("groq")).toContainText("API 키");
		await at("agent-default-model").click();
		await see(page.getByRole("group", { name: "Groq" })).toBeVisible();
		await page.keyboard.press("Escape");

		// 취소 has the focus; OpenAI does not answer, so the person is told where to end it
		openAIAnswers = false;
		await menu("openai", "연결 해제");
		await see(
			at("model-leave-dialog").getByRole("button", { name: "취소" }),
		).toBeFocused();
		await at("model-leave").click();
		await see(row("openai")).toHaveCount(0);
		await see(page.getByRole("alert")).toContainText("ChatGPT 설정");
		expect(readJson(AUTH)).toEqual({
			"openai-api": { type: "api_key", key: KEY },
			...JSON.parse(JSON.stringify(made)),
		});
		await close(page);
	},
	60_000,
);

browserTest(
	"an address changed in Pi's settings is on the row, stops the ChatGPT sign-in and goes with the connection",
	async () => {
		const models = join(pi, "models.json");
		const elsewhere = { baseUrl: "https://proxy.example.com/v1" };
		writeFileSync(models, JSON.stringify({ providers: { openai: elsewhere } }));
		const stored = { openai: { type: "api_key", key: KEY } };
		writeFileSync(AUTH, JSON.stringify(stored));
		const { page, at, row, menu } = await open("app");
		await see(row("openai")).toContainText(
			"API 키, Pi 설정에서 바꾼 주소로 보냄",
		);
		await see(at("model-service-openai-menu")).toHaveCount(1);
		expect(await at("model-service-openai-menu").textContent()).not.toContain(
			"API 키 바꾸기",
		);
		await menu("openai", "ChatGPT 구독으로 바꾸기");
		await at("model-sign-in-start").click();
		await see(page.getByRole("alert")).toContainText(
			"주소를 다른 곳(https://proxy.example.com/v1)으로 바꿔 두어 로그인하지 않았습니다",
		);
		expect(signIn).toBeUndefined();
		expect(readJson(AUTH)).toEqual(stored);
		// the browser notes the refusal too
		browser.errors.length = 0;
		await page.keyboard.press("Escape");
		await menu("openai", "연결 해제");
		await see(at("model-leave-dialog")).toContainText(
			"이 서비스에 따로 적어 둔 Pi 설정도 지웁니다",
		);
		await at("model-leave").click();
		await see(row("openai")).toHaveCount(0);
		expect(readJson(models).providers).toEqual({});
		await close(page);
	},
	60_000,
);

browserTest(
	"the app adds a server by its address, looks for its models again and gives it a key",
	async () => {
		const { page, at, row, add, menu } = await open("app");
		const address = `http://127.0.0.1:${server.port}`;
		await add("server:");
		await at("model-server-save").click();
		await see(page.getByRole("alert")).toContainText("주소를 확인하세요");
		expect(asked).toEqual([]);
		llm.models = [];
		await at("model-server-address").fill(address);
		await at("model-server-address").press("Enter");
		// the daemon's own reason, in the dialog that stays open
		await see(page.getByRole("alert")).toContainText("모델을 찾지 못했습니다");
		expect(asked.at(-1)).toMatchObject({
			type: "question",
			message: '"server" 연결을 저장할까요?',
		});
		// a failure that comes after the dialog was closed is said in the card
		const agreed = Promise.withResolvers<number>();
		answer = agreed.promise;
		await at("model-server-save").click();
		await until(() => asked.length === 2);
		await page.keyboard.press("Escape");
		await see(at("model-services-note")).toHaveText("모델 찾는 중…");
		agreed.resolve(0);
		await see(page.getByRole("alert")).toContainText("모델을 찾지 못했습니다");
		answer = 0;
		await add("server:");
		await see(page.getByRole("alert")).toHaveCount(0);
		await at("model-server-address").fill(address);
		llm.models = ["qwen3:8b", "gemma3:12b"];
		await at("model-server-name").fill("작업실 서버");
		await at("model-server-save").click();
		await see(row("server")).toContainText("모델 2개를 찾았습니다");
		await see(row("server")).toContainText("작업실 서버");
		await page.reload();
		await see(row("server")).toContainText(`${address}/v1, 모델 2개`);

		// the same address again, typed in another way, is the same server and stays as it is stored
		await add("server:");
		await at("model-server-address").fill(`localhost:${server.port}`);
		await at("model-server-name").fill("다른 이름");
		await at("model-server-save").click();
		await see(row("server")).toContainText("다른 이름");
		expect(
			await page
				.locator('[data-testid^="model-service-server"][data-state]')
				.count(),
		).toBe(1);
		expect(readJson(join(pi, "models.json")).providers.server.baseUrl).toBe(
			`${address}/v1`,
		);

		// looking again stores nothing of the page's, so the app does not ask
		const before = asked.length;
		llm.models = ["qwen3:8b", "gemma3:12b", "gpt-oss:20b"];
		await menu("server", "모델 다시 찾기");
		await see(row("server")).toContainText("모델 3개를 찾았습니다");
		expect(asked).toHaveLength(before);
		llm.key = KEY;
		await menu("server", "모델 다시 찾기");
		await see(at("model-service-server-note")).toContainText("API 키가 필요");
		await menu("server", "API 키 넣기");
		await at("model-key-input").fill(KEY);
		await at("model-key-save").click();
		await see(row("server")).toContainText("키를 저장했습니다");
		await menu("server", "모델 다시 찾기");
		await see(row("server")).toContainText("모델 3개를 찾았습니다");
		await menu("server", "연결 해제");
		await at("model-leave").click();
		await see(row("server")).toHaveCount(0);
		expect(await page.content()).not.toContain(KEY);
		await close(page);
	},
	60_000,
);

async function until(done: () => boolean) {
	const deadline = Date.now() + 10_000;
	while (!done()) {
		if (Date.now() > deadline) throw new Error("it did not happen");
		await Bun.sleep(20);
	}
}
