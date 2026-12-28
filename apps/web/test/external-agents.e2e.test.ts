// proof: heavy browser
// 외부 에이전트 연결 (#2591): a browser tab reads the links, copies the prompt and shows the command; the app's window
// reads and changes them through its bridge, here the same functions of apps/desktop/bridge.cjs with the real CLI, then an
// app of another program folder than its daemon's. The home folder is a temporary one and the clipboard a stand-in in the
// page. The real window, preload and main are apps/desktop/test/external-agents.e2e.test.ts.
import { expect } from "bun:test";
import { execFile } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readlinkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	connectExternalAgent,
	externalAgentStates,
} from "@fishcut/core/external-agents";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import type { Page } from "playwright";
import { expect as playwrightExpect } from "playwright/test";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

const {
	runExternalAgentCli,
	runExternalAgentsCli,
} = require("../../desktop/bridge.cjs");
const SKILL = ".agents/skills/fishcut";
const skill = join(PROGRAM_ROOT, SKILL);
const present = (path: string) =>
	lstatSync(path, { throwIfNoEntry: false }) !== undefined;

browserTest(
	"외부 에이전트 연결 reads, connects, replaces and disconnects the links of a home folder",
	async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "fc-agents-web.")));
		const home = join(root, "home");
		mkdirSync(home);
		const claude = join(home, ".claude/skills/fishcut");
		const shared = join(home, SKILL);
		const session = await startDaemon({
			attach: false,
			env: {
				HOME: home,
				FISHCUT_WEB_DIR: await buildWeb(join(root, "web")),
				FISHCUT_PROJECTS_DIR: join(root, "projects"),
				PI_CODING_AGENT_DIR: join(root, "pi"),
				PI_OFFLINE: "1",
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
			},
		});
		const bundled = {
			bun: process.execPath,
			main: join(PROGRAM_ROOT, "apps/cli/main.ts"),
			cwd: PROGRAM_ROOT,
			env: { ...process.env, HOME: home, FISHCUT_SOCKET: session.socket },
		};
		const cli = (action: string, id: string) =>
			runExternalAgentCli(bundled, action, id, execFile);
		/** Another Fishcut's program folder, as far as the links go. */
		const programFolder = (folder: string, launcher: string) => {
			for (const file of ["apps/cli/main.ts", launcher]) {
				mkdirSync(dirname(join(folder, file)), { recursive: true });
				writeFileSync(join(folder, file), "");
			}
			mkdirSync(join(folder, SKILL), { recursive: true });
			writeFileSync(
				join(folder, SKILL, "SKILL.md"),
				"---\nname: fishcut\n---\n",
			);
			return folder;
		};
		const browser = await openBrowser({
			outDir: process.env.FISHCUT_E2E_OUT ?? root,
		});
		try {
			const { context } = browser;
			await context.addInitScript(() => {
				Object.defineProperty(navigator, "clipboard", {
					value: {
						writeText: async (text: string) => {
							Reflect.set(window, "copied", text);
						},
					},
				});
			});
			const url = `${await session.launchUrl()}#/?settings=agents`;
			const open = async (page: Page) => {
				await page.goto(url);
				await page.getByTestId("external-agent-other").waitFor();
				const at = (id: string) => page.getByTestId(id);
				return {
					at,
					state: (agent: string, state: string) =>
						playwrightExpect(at(`external-agent-${agent}`)).toHaveAttribute(
							"data-state",
							state,
						),
					menu: async (agent: string) => {
						await at(`external-agent-${agent}-menu`).click();
						return page.getByRole("menuitem").allInnerTexts();
					},
					pick: (name: string) => page.getByRole("menuitem", { name }).click(),
					focus: () =>
						page.evaluate(() => window.dispatchEvent(new Event("focus"))),
					copied: () => page.evaluate(() => Reflect.get(window, "copied")),
				};
			};

			// a browser tab cannot make the link: it copies the text with which the agent makes it
			const tab = await open(browser.page);
			await tab.state("claude-code", "missing");
			expect(await tab.at("external-agent-claude-code-connect").count()).toBe(
				0,
			);
			await tab.at("external-agent-claude-code-prompt").click();
			await playwrightExpect(
				tab.at("external-agent-claude-code-note"),
			).toContainText("Claude Code에 붙여 넣으세요");
			expect(await tab.copied()).toContain(
				"external-agents connect claude-code",
			);
			await tab.at("external-agent-other-prompt").click();
			expect(await tab.copied()).toContain(join(skill, "SKILL.md"));
			// the agent ran the command: the row follows when the person comes back to the window
			expect(await cli("connect", "claude-code")).toMatchObject({
				ok: true,
				created: true,
			});
			await tab.focus();
			await tab.state("claude-code", "connected");
			// Cursor reads Claude Code's folder too: connected, and the link is not its own to remove
			await tab.state("cursor", "connected");
			expect(await tab.menu("cursor")).toEqual(["프롬프트 복사"]);
			await browser.page.keyboard.press("Escape");
			await tab.menu("claude-code");
			await tab.pick("연결 해제");
			await playwrightExpect(tab.at("external-agent-command")).toContainText(
				"external-agents disconnect claude-code",
			);
			expect(await tab.at("external-agent-disconnect").count()).toBe(0);
			await cli("disconnect", "claude-code");
			await tab.at("external-agent-reread").click();
			await tab.state("claude-code", "missing");

			// the app's window: one click makes the link, and every agent that reads the folder is connected
			const appWindow = async (
				list: () => unknown,
				change: (action: string, id: string) => unknown,
			) => {
				const page = await context.newPage();
				await page.exposeFunction("listAgents", list);
				await page.exposeFunction("changeAgent", change);
				await page.addInitScript(() => {
					window.fishcutDesktop = {
						externalAgents: Reflect.get(window, "listAgents"),
						externalAgent: Reflect.get(window, "changeAgent"),
					};
				});
				return open(page);
			};
			let pressed = Promise.resolve();
			const app = await appWindow(
				() => runExternalAgentsCli(bundled, execFile),
				(action, id) => pressed.then(() => cli(action, id)),
			);
			// the second press comes while the first one runs: it waits for its turn
			const both = Promise.withResolvers<void>();
			pressed = both.promise;
			await app.at("external-agent-codex-connect").click();
			await app.at("external-agent-claude-code-connect").click();
			both.resolve();
			for (const id of ["codex", "claude-code"])
				await playwrightExpect(
					app.at(`external-agent-${id}-note`),
				).toContainText("연결했습니다");
			expect(readlinkSync(shared)).toBe(skill);
			expect(readlinkSync(claude)).toBe(skill);
			for (const id of ["codex", "claude-code", "gemini-cli", "opencode"])
				await app.state(id, "connected");

			// 연결 해제 names every link it removes and who else reads them
			const other = programFolder(join(root, "checkout"), "fishcut");
			const gemini = join(home, ".gemini/skills/fishcut");
			mkdirSync(dirname(gemini), { recursive: true });
			symlinkSync(join(other, SKILL), gemini);
			await app.focus();
			await app.menu("gemini-cli");
			await app.pick("연결 해제");
			const dialog = app.at("external-agent-dialog");
			for (const text of [
				`~/${SKILL}, ~/.gemini/skills/fishcut 링크를 지웁니다`,
				"Codex, Cursor, Antigravity",
			])
				await playwrightExpect(dialog).toContainText(text);
			await app.at("external-agent-disconnect").click();
			await app.state("gemini-cli", "missing");
			expect(present(shared) || present(gemini)).toBe(false);
			// a terminal was faster: the row says that nothing went
			await app.menu("claude-code");
			await app.pick("연결 해제");
			await playwrightExpect(dialog).toContainText("Cursor, OpenCode도");
			rmSync(claude);
			await app.at("external-agent-disconnect").click();
			await playwrightExpect(
				app.at("external-agent-claude-code-note"),
			).toContainText("지울 Fishcut 링크가 없어");
			await app.state("claude-code", "missing");

			// another Fishcut's link changes hands in one step
			symlinkSync(join(other, SKILL), claude);
			await app.focus();
			await playwrightExpect(
				app.at("external-agent-claude-code"),
			).toContainText(`다른 폴더의 Fishcut(${other})`);
			await app.menu("claude-code");
			await app.pick("이 Fishcut으로 바꾸기");
			await playwrightExpect(
				app.at("external-agent-claude-code-note"),
			).toContainText("연결했습니다");
			expect(readlinkSync(claude)).toBe(skill);

			// an app whose window shows a checkout's daemon: the links, 바꾸기 and the text are about the app's own folder
			const inApp = {
				home,
				programRoot: programFolder(
					join(root, "fishcut.app/Contents/Resources/fishcut"),
					"bin/fishcut",
				),
			};
			const elsewhere = await appWindow(
				() => ({ ok: true, agents: externalAgentStates(inApp) }),
				(action, id) => ({
					ok: true,
					...connectExternalAgent(id, inApp, action === "replace"),
				}),
			);
			const row = elsewhere.at("external-agent-claude-code");
			await playwrightExpect(row).toContainText("다른 폴더의 Fishcut(");
			await elsewhere.menu("claude-code");
			await elsewhere.pick("이 Fishcut으로 바꾸기");
			await playwrightExpect(
				elsewhere.at("external-agent-claude-code-note"),
			).toContainText("연결했습니다");
			expect(readlinkSync(claude)).toBe(join(inApp.programRoot, SKILL));
			await elsewhere.menu("claude-code");
			await elsewhere.pick("프롬프트 복사");
			await playwrightExpect
				.poll(elsewhere.copied)
				.toContain(join(inApp.programRoot, "bin/fishcut"));

			// something that is not Fishcut's appears before the click: it stays, and the row says why
			await app.state("codex", "missing");
			mkdirSync(shared, { recursive: true });
			writeFileSync(join(shared, "SKILL.md"), "mine");
			await app.at("external-agent-codex-connect").click();
			await playwrightExpect(app.at("external-agent-codex-note")).toContainText(
				"다른 것이 있어 그대로 두었습니다",
			);
			await app.state("codex", "conflict");
			expect(await app.at("external-agent-codex-connect").count()).toBe(0);
			expect(existsSync(join(shared, "SKILL.md"))).toBe(true);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser.close();
			await session.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	60000,
);
