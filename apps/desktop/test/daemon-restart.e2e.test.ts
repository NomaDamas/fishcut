// fishcut.app was replaced while its daemon ran (#2509): the app that opens restarts that daemon although a window is
// connected to it, waits while it has work or a window holds unsent text (also when another window opens), and then loads
// its own open windows again from the new daemon. The real main and
// preload, the real CLI and real daemons on a temp workspace; the "old build" is FISHCUT_BUILD_SHA in the old daemon.
import { expect } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import {
	electron,
	electronTest,
} from "../../../scripts/proof/tests/e2e-tools.ts";
import { cli, startDaemon } from "../../cli/test/helpers.ts";
import { buildWeb } from "../../web/build.ts";

const repo = resolve(import.meta.dir, "../../..");
const OLD_SHA = "0000000000000000000000000000000000002509";

electronTest(
	"an old daemon under an open window with work: restarted when the work ends, and the app's window goes on",
	async () => {
		if (!electron.ok) throw new Error(electron.reason);
		const tmp = realpathSync(mkdtempSync("/tmp/fc-desk-restart."));
		const dataDir = join(tmp, "data");
		const web = join(tmp, "web");
		const env = {
			FISHCUT_WEB_DIR: web,
			FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
			FISHCUT_KEY_STORE: "memory",
			FISHCUT_API_FAKE_ONLY: "1",
			FISHCUT_PUBLIC_URL: "",
		};
		const old = await startDaemon(tmp, { ...env, FISHCUT_BUILD_SHA: OLD_SHA });
		// the new app's page is built after the old daemon started, as in an update. The other way round the page takes itself
		// for the old one and reloads once, and that reload can throw away what this test types.
		await buildWeb(web);
		// biome-ignore lint/suspicious/noExplicitAny: test reads whatever the daemon answered
		const ask = async (path: string, body?: unknown): Promise<any> => {
			const res = await fetch(`http://localhost${path}`, {
				unix: old.socket,
				...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
			});
			return res.json();
		};
		const other = new AbortController();
		let app: ElectronApplication | undefined;
		try {
			// another window of this computer, which used to keep the old daemon for good
			await fetch("http://localhost/api/presence", {
				unix: old.socket,
				signal: other.signal,
			});
			const { project } = await ask("/api/projects/open", {
				create: true,
				name: "Restart fixture",
			});
			const gesture = `/api/projects/${project.id}/gesture`;
			const { gesture_id } = await ask(`${gesture}/begin`, { label: "drag" });

			app = await _electron.launch({
				executablePath: electron.path,
				args: [
					`--user-data-dir=${join(tmp, "electron")}`,
					join(repo, "apps/desktop/main.cjs"),
				],
				cwd: repo,
				env: {
					...(process.env as Record<string, string>),
					...env,
					FISHCUT_SOCKET: old.socket,
					FISHCUT_DATA_DIR: dataDir,
				},
				timeout: 30_000,
			});
			const window = await app.firstWindow();
			await window.getByTestId("projects-page").waitFor();
			await window.getByTestId("nav-videos").click();
			const card = window.locator(`button[data-project-id="${project.id}"]`);
			await card.waitFor();
			expect((await ask("/health")).pid).toBe(old.pid);
			const before = window.url();

			// the work ends, but the dashboard holds a prompt the person did not send: opening a video must not lose it
			const prompt = window.getByRole("textbox", { name: "프롬프트" });
			await prompt.fill("보내지 않은 글");
			await ask(`${gesture}/cancel`, { gesture_id });
			const [editor] = await Promise.all([
				app.waitForEvent("window"),
				card.click(),
			]);
			await editor.locator("[data-testid=editor]").waitFor();
			expect((await ask("/health")).pid).toBe(old.pid);
			expect(await prompt.inputValue()).toBe("보내지 않은 글");

			await prompt.fill("");
			// main looks again every 10 s
			const health = await until(
				async () => {
					const now = await ask("/health");
					return now.pid !== old.pid && now;
				},
				"the new daemon",
				30_000,
			);
			expect(health.git_sha).not.toBe(OLD_SHA);
			await window.waitForURL(
				(url) =>
					url.origin !== new URL(before).origin && url.hash === "#/videos",
				{ timeout: 15_000 },
			);
			await card.waitFor();
			await editor.waitForURL(
				(url) =>
					url.origin === new URL(window.url()).origin &&
					url.hash === `#/p/${project.id}`,
				{ timeout: 15_000 },
			);
			await editor.locator("[data-testid=editor]").waitFor();
			for (const page of [window, editor])
				expect(await page.getByTestId("build-banner").count()).toBe(0);
			expect(app.windows()).toHaveLength(2);
		} finally {
			other.abort();
			await app?.close();
			await cli(dataDir, ["stop"]).catch(() => {});
			await old.stop().catch(() => {});
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90_000,
);
