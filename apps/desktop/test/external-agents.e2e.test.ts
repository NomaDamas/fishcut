// 외부 에이전트 연결 (#2591) in the real app window: preload, IPC, main and its CLI make and remove the link. The home folder
// is a temporary one for the app and the daemon. What the page shows is apps/web/test/external-agents.e2e.test.ts.
import { expect } from "bun:test";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readlinkSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { _electron, type ElectronApplication } from "playwright";
import { expect as playwrightExpect } from "playwright/test";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	electron,
	electronTest,
} from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../../web/build.ts";

const repo = realpathSync(resolve(import.meta.dir, "../../.."));

electronTest(
	"the app window links Fishcut into Claude Code's skill folder and removes that link",
	async () => {
		if (!electron.ok) throw new Error(electron.reason);
		const tmp = realpathSync(mkdtempSync("/tmp/fc-agents-win."));
		const home = join(tmp, "home");
		mkdirSync(home);
		const link = join(home, ".claude/skills/fishcut");
		const daemon = await startDaemon({
			attach: false,
			env: {
				HOME: home,
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
				FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
			},
		});
		let app: ElectronApplication | undefined;
		try {
			app = await _electron.launch({
				executablePath: electron.path,
				args: [
					`--user-data-dir=${join(tmp, "electron")}`,
					"--use-mock-keychain",
					join(repo, "apps/desktop/main.cjs"),
				],
				cwd: repo,
				env: {
					...process.env,
					HOME: home,
					FISHCUT_SOCKET: daemon.socket,
					FISHCUT_DATA_DIR: join(dirname(daemon.socket), "data"),
					FISHCUT_PUBLIC_URL: "",
				},
				timeout: 30000,
			});
			app.context().setDefaultTimeout(12000);
			const page = await app.firstWindow();
			const ui = (testId: string) => page.getByTestId(testId);
			await ui("projects-page").waitFor();
			await ui("app-settings").click();
			await ui("settings-section-agents").click();
			const row = ui("external-agent-claude-code");
			await ui("external-agent-claude-code-connect").click();
			await playwrightExpect(row).toHaveAttribute("data-state", "connected");
			expect(readlinkSync(link)).toBe(join(repo, ".agents/skills/fishcut"));
			const out = process.env.FISHCUT_E2E_OUT;
			if (out)
				await page.screenshot({ path: join(out, "external-agents.png") });
			const refused = await page.evaluate(() =>
				Reflect.get(globalThis, "fishcutDesktop").externalAgent(
					"connect",
					"../x",
				),
			);
			expect(refused).toEqual({ ok: false, error: "bad external agent" });
			await ui("external-agent-claude-code-menu").click();
			await page.getByRole("menuitem", { name: "연결 해제" }).click();
			await ui("external-agent-disconnect").click();
			await playwrightExpect(row).toHaveAttribute("data-state", "missing");
			expect(lstatSync(link, { throwIfNoEntry: false })).toBeUndefined();
		} finally {
			await app?.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90000,
);
