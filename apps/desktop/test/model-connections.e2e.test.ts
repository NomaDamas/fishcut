// 모델과 연결 (#2590) in the real app window: preload, IPC, main's confirmation and its CLI connect a server, look for its
// models again and take the connection away. Pi's folder is a temporary one. What the page shows is
// apps/web/test/model-connections.e2e.test.ts.
import { expect } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { _electron, type ElectronApplication } from "playwright";
import { expect as see } from "playwright/test";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	electron,
	electronTest,
} from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../../web/build.ts";

const repo = realpathSync(resolve(import.meta.dir, "../../.."));

electronTest(
	"the app window connects a model server after the person says so, and disconnects it",
	async () => {
		if (!electron.ok) throw new Error(electron.reason);
		const tmp = realpathSync(mkdtempSync("/tmp/fc-models-win."));
		const pi = join(tmp, "pi");
		mkdirSync(pi);
		const models = ["qwen3:8b"];
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: (req) =>
				new URL(req.url).pathname === "/v1/models"
					? Response.json({ data: models.map((id) => ({ id })) })
					: new Response("", { status: 404 }),
		});
		const daemon = await startDaemon({
			attach: false,
			env: {
				HOME: tmp,
				PI_CODING_AGENT_DIR: pi,
				PI_OFFLINE: "1",
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
				FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
			},
		});
		/** The IDs of the servers in Pi's own file. */
		const saved = () => {
			const path = join(pi, "models.json");
			return existsSync(path)
				? Object.keys(JSON.parse(readFileSync(path, "utf8")).providers)
				: [];
		};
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
					HOME: tmp,
					PI_CODING_AGENT_DIR: pi,
					FISHCUT_SOCKET: daemon.socket,
					FISHCUT_DATA_DIR: join(dirname(daemon.socket), "data"),
					FISHCUT_PUBLIC_URL: "",
				},
				timeout: 30000,
			});
			app.context().setDefaultTimeout(12000);
			// the person at the native confirmation: 취소 the first time, then 저장
			await app.evaluate(({ dialog }) => {
				const asked: unknown[] = [];
				Reflect.set(globalThis, "asked", asked);
				dialog.showMessageBox = (async (...args: unknown[]) => {
					asked.push(args.at(-1));
					return {
						response: asked.length === 1 ? 1 : 0,
						checkboxChecked: false,
					};
				}) as typeof dialog.showMessageBox;
			});
			const asked = () =>
				app?.evaluate(() => Reflect.get(globalThis, "asked") as unknown[]);
			const page = await app.firstWindow();
			const ui = (testId: string) => page.getByTestId(testId);
			await ui("projects-page").waitFor();
			await ui("app-settings").click();
			await ui("settings-section-providers").click();
			await ui("model-services-add").click();
			await ui("menu-item-server:ollama").click();
			await ui("model-server-address").fill(`127.0.0.1:${server.port}`);
			await ui("model-server-save").click();
			await see(ui("model-server-save")).toBeEnabled();
			await see.poll(asked).toHaveLength(1);
			expect(saved()).toEqual([]);
			await ui("model-server-save").click();
			const row = ui("model-service-ollama");
			await see(row).toContainText("모델 1개를 찾았습니다");
			expect(saved()).toEqual(["ollama"]);
			expect(await asked()).toEqual([
				expect.anything(),
				expect.objectContaining({
					type: "question",
					message: '"ollama" 연결을 저장할까요?',
				}),
			]);
			const out = process.env.FISHCUT_E2E_OUT;
			if (out)
				await page.screenshot({ path: join(out, "model-connections.png") });
			models.push("gemma3:12b");
			await ui("model-service-ollama-menu").click();
			await page.getByRole("menuitem", { name: "모델 다시 찾기" }).click();
			await see(row).toContainText("모델 2개를 찾았습니다");
			expect(await asked()).toHaveLength(2);
			await ui("model-service-ollama-menu").click();
			await page.getByRole("menuitem", { name: "연결 해제" }).click();
			await ui("model-leave").click();
			await see(row).toHaveCount(0);
			expect(saved()).toEqual([]);
		} finally {
			await app?.close();
			await daemon.stop();
			server.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90000,
);
