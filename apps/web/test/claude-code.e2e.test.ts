// proof: heavy browser
// Claude in the AI 작업실 (#2826), as a person has it on this computer: picked from the list of models, asked, answered,
// stopped and changed for another model in one conversation. The daemon, its gate, the macOS sandbox and the `fishcut`
// command are the real ones; `claude` is a stand-in (fake-claude.ts) and Pi's model a scripted server.
import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { expect as see } from "playwright/test";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { Daemon } from "../../server/src/daemon.ts";
import { installFakeClaude } from "../../server/test/fake-claude.ts";
import { buildWeb } from "../build.ts";

// the sandbox is macOS's
const macTest = process.platform === "darwin" ? browserTest : test.skip;

/** A server of the person's own that Pi asks: it says `answer`, whatever it is asked. */
const otherModel = (answer: string) =>
	Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () =>
			new Response(
				`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
				{ headers: { "content-type": "text/event-stream" } },
			),
	});

async function studio(
	work: (at: {
		page: Page;
		daemon: Daemon;
		claude: ReturnType<typeof installFakeClaude>;
		outside: string;
		/** What the browser noted as an error; it has to be empty at the end. */
		errors: string[];
		socket(method: string, path: string, body?: object): Promise<number>;
	}) => Promise<void>,
) {
	const root = realpathSync.native(mkdtempSync("/tmp/fc-claude-ui-"));
	const pi = join(root, "pi");
	const outside = join(root, "outside");
	for (const folder of [pi, outside]) mkdirSync(folder);
	const claude = installFakeClaude(root);
	const other = otherModel("Pi가 답했습니다");
	writeFileSync(
		join(pi, "models.json"),
		JSON.stringify({
			providers: {
				local: {
					baseUrl: `${other.url.origin}/v1`,
					api: "openai-completions",
					apiKey: "fixture",
					models: [{ id: "fixture", name: "Fixture Editor" }],
				},
			},
		}),
	);
	const SET: Record<string, string> = {
		PI_CODING_AGENT_DIR: pi,
		PI_OFFLINE: "1",
		FISHCUT_KEY_STORE: "memory",
		FISHCUT_API_FAKE_ONLY: "1",
	};
	const saved = Object.keys(SET).map((name) => [name, process.env[name]]);
	Object.assign(process.env, SET);
	let daemon: Daemon | undefined;
	let browser: BrowserSession | undefined;
	try {
		daemon = new Daemon({
			dataDir: join(root, "data"),
			projectsRoot: join(root, "projects"),
			webDir: await buildWeb(join(root, "web")),
			channelSync: { auto: false },
			piConnections: { claudeCode: { offered: true, env: claude.env } },
		});
		daemon.start();
		browser = await openBrowser({
			outDir: process.env.FISHCUT_E2E_OUT ?? join(root, "screens"),
			viewport: { width: 1440, height: 900 },
			timeoutMs: 20_000,
		});
		const unix = daemon.socketPath;
		await work({
			page: browser.page,
			daemon,
			claude,
			outside,
			errors: browser.errors,
			socket: async (method, path, body) => {
				const answer = await fetch(`http://localhost/api/agent/${path}`, {
					method,
					...(body ? { body: JSON.stringify(body) } : {}),
					unix,
				});
				return answer.status;
			},
		});
		expect(browser.errors).toEqual([]);
	} finally {
		await browser?.close();
		await daemon?.stop();
		other.stop(true);
		for (const [name = "", value] of saved)
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		rmSync(root, { recursive: true, force: true });
	}
}

macTest(
	"a person picks Claude, allows what it asks for, and changes the model between two requests of one conversation",
	() =>
		studio(async ({ page, daemon, claude, outside, errors, socket }) => {
			expect(await socket("POST", "providers", { id: "claude-code" })).toBe(
				200,
			);
			const { project } = daemon.projects.open(
				join(outside, "..", "projects", "하늘 브이로그"),
				{ create: true, name: "하늘 브이로그" },
			);
			await page.goto(`${daemon.launchUrl}#/assistant/${project.id}`);
			const dock = page.getByTestId("ai-dock");
			const field = dock.getByRole("textbox", { name: "프롬프트" });
			const log = dock.getByRole("log", { name: "대화" });
			const model = dock.getByRole("combobox", { name: "모델", exact: true });
			const pick = async (id: string) => {
				await model.click();
				await page.locator(`[role="option"][data-model-id="${id}"]`).click();
				await see(model).toHaveAttribute("data-model-id", id);
			};
			const send = async (text: string) => {
				await field.fill(text);
				await field.press("Enter");
			};
			const flag = (name: string) => {
				const args = claude.runs().at(-1)?.args ?? [];
				return args[args.indexOf(name) + 1];
			};
			// the answers only: the person's own words hold what the stand-in is told to say
			const last = log.locator('[data-role="assistant"]').last();

			await model.click();
			await see(
				page
					.getByRole("group", {
						name: "Claude, 이 컴퓨터의 Claude Code로 실행",
					})
					.getByRole("option"),
			).toHaveCount(4);
			await page.keyboard.press("Escape");
			await pick("claude-code/opus");
			await send(
				`wait 800\nbash! echo made > '${outside}/made'\nsay **다** 했습니다`,
			);
			await see(dock.getByText("Claude 작업 중")).toBeVisible();
			// a command that leaves the project is asked about here, in Claude's own words
			const card = dock.getByTestId("pi-permission-request");
			await see(card).toContainText("It needs the network");
			expect(existsSync(join(outside, "made"))).toBe(false);
			await card.getByRole("button", { name: "이번만 실행" }).click();
			await see(last).toContainText("다 했습니다");
			await see(last.locator("strong").first()).toHaveText("Claude");
			expect(existsSync(join(outside, "made"))).toBe(true);
			expect(flag("--model")).toBe("opus");

			// another of Claude's models goes on with the same record
			const record = flag("--session-id");
			await pick("claude-code/haiku");
			await send("say 가볍게 답합니다");
			await see(last).toContainText("가볍게 답합니다");
			expect(flag("--model")).toBe("haiku");
			expect(flag("--resume")).toBe(record as string);

			// a model of another service answers as Pi, in the same conversation
			await pick("local/fixture");
			await send("이어서 해 줘");
			await see(last).toContainText("Pi가 답했습니다");
			await see(last.locator("strong").first()).toHaveText("Pi");
			expect(claude.runs()).toHaveLength(2);
			await pick("claude-code/opus");

			// words sent into the turn are read by it; a stop keeps what was said
			await send("wait 1500\nsay 첫 답입니다");
			await see(dock.getByText("Claude 작업 중")).toBeVisible();
			await send("say 하나 더 봤습니다");
			await see(log).toContainText("하나 더 봤습니다");
			await see(last).toContainText("첫 답입니다");
			await see(dock.getByText("Claude 작업 중")).toHaveCount(0);
			await send("say 여기까지 했습니다\nwait 20000");
			await see(last).toContainText("여기까지 했습니다");
			await dock.getByRole("button", { name: "중지" }).click();
			await see(dock.getByText("Claude 작업 중")).toHaveCount(0);

			// signed out since: nothing is sent, and the words are still there
			claude.set({ auth: { loggedIn: false } });
			const runs = claude.runs().length;
			const answered = page.waitForResponse("**/agent/prompt");
			await send("say 아니요");
			expect((await answered).status()).toBe(409);
			await see(dock.getByRole("alert")).toContainText("claude auth login");
			await see(field).toHaveValue("say 아니요");
			expect(claude.runs()).toHaveLength(runs);
			claude.set({});
			errors.length = 0;

			// disconnected in the settings: the choice is gone, and the page says so
			expect(await socket("DELETE", "providers/claude-code")).toBe(200);
			await page.reload();
			await see(
				dock.getByText("선택한 모델을 사용할 수 없습니다."),
			).toBeVisible();
			await see(log).toContainText("여기까지 했습니다");
		}),
	90_000,
);
