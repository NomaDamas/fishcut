// Real settings renderer, preload, IPC, CLI and daemon. Replace native dialogs and Finder only.
import { expect } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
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

const repo = resolve(import.meta.dir, "../../..");

electronTest(
	"skill settings install, open, toggle, archive and restore through the native bridge",
	async () => {
		if (!electron.ok) throw new Error(electron.reason);
		const tmp = mkdtempSync("/tmp/fc-skill-win.");
		const name = "story-board";
		const source = join(tmp, name);
		mkdirSync(source);
		const body =
			"---\nname: story-board\ndescription: Storyboard test\n---\n\nReview the opening shot.\n";
		writeFileSync(join(source, "SKILL.md"), body);
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
				FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
			},
		});
		const data = join(dirname(daemon.socket), "data");
		const installed = join(data, "skills", name);
		let app: ElectronApplication | undefined;
		try {
			app = await _electron.launch({
				executablePath: electron.path,
				args: [
					`--user-data-dir=${join(tmp, "electron")}`,
					join(repo, "apps/desktop/main.cjs"),
				],
				cwd: repo,
				env: {
					...process.env,
					FISHCUT_SOCKET: daemon.socket,
					FISHCUT_DATA_DIR: data,
					FISHCUT_PUBLIC_URL: "",
				},
				timeout: 30000,
			});
			const desktop = app;
			desktop.context().setDefaultTimeout(12000);
			const page = await desktop.firstWindow();
			const ui = (testId: string) => page.getByTestId(testId);
			await ui("projects-page").waitFor();
			const select = async (folder: string) =>
				desktop.evaluate(({ dialog, shell }, path) => {
					Reflect.set(dialog, "showOpenDialog", async () => ({
						canceled: false,
						filePaths: [path],
					}));
					Reflect.set(shell, "openPath", async (selected: string) => {
						Reflect.set(shell, "lastOpened", selected);
						return "";
					});
				}, folder);
			await select(source);
			const denied = await page.evaluate(() =>
				Reflect.get(globalThis, "fishcutDesktop").skillAction("install"),
			);
			expect(denied.ok).toBe(false);
			await ui("app-settings").click();
			await ui("settings-section-skills").click();
			const install = ui("skill-install");
			const row = ui(`skill-row-${name}`);
			await install.click();
			await row.click();
			await playwrightExpect(ui("skill-content")).toHaveText(body);
			expect(readFileSync(join(installed, "SKILL.md"), "utf8")).toBe(body);
			const out = process.env.FISHCUT_E2E_OUT;
			if (out)
				await page.screenshot({ path: join(out, "skills-electron.png") });
			await ui("skill-open").click();
			await playwrightExpect
				.poll(() =>
					desktop.evaluate(({ shell }) => Reflect.get(shell, "lastOpened")),
				)
				.toBe(installed);
			const enabled = async () => {
				const list = (await daemon.socketJson("/api/skills")) as {
					skills: { name: string }[];
				};
				return list.skills.some((item) => item.name === name);
			};
			expect(await enabled()).toBe(true);
			const toggle = ui("skill-toggle");
			await toggle.click();
			await playwrightExpect(toggle).toHaveText("사용하기");
			expect(await enabled()).toBe(false);
			await toggle.click();
			await playwrightExpect(toggle).toHaveText("사용 중지");
			expect(await enabled()).toBe(true);
			await ui("skill-remove").click();
			await ui("skill-remove-confirm").click();
			await install.waitFor();
			expect(existsSync(installed)).toBe(false);
			const root = join(data, "removed-skills");
			const copies = readdirSync(root);
			expect(copies).toHaveLength(1);
			const saved = join(root, copies[0] ?? "", name);
			expect(readFileSync(join(saved, "SKILL.md"), "utf8")).toBe(body);
			await select(saved);
			await install.click();
			await row.waitFor();
			expect(await enabled()).toBe(true);
			expect(readFileSync(join(installed, "SKILL.md"), "utf8")).toBe(body);

			// A bundled restore installs the shipped version and keeps the user's archived copy.
			const original = join(data, "skills", "canvas", "SKILL.md");
			const shipped = readFileSync(original, "utf8");
			const changed = `${shipped}\nUser note\n`;
			writeFileSync(original, changed);
			await ui("skill-row-canvas").click();
			await ui("skill-content").filter({ hasText: "User note" }).waitFor();
			await ui("skill-remove").click();
			await ui("skill-remove-confirm").click();
			const restore = ui("skill-restore-canvas");
			await restore.waitFor();
			expect(existsSync(original)).toBe(false);
			const archive = readdirSync(root).find((id) => !copies.includes(id));
			expect(archive).toBeDefined();
			if (out)
				await page.screenshot({
					path: join(out, "skills-restore.png"),
					scale: "css",
				});
			await restore.click();
			await ui("skill-row-canvas").waitFor();
			expect(readFileSync(original, "utf8")).toBe(shipped);
			expect(
				readFileSync(join(root, archive ?? "", "canvas", "SKILL.md"), "utf8"),
			).toBe(changed);
			expect(await restore.count()).toBe(0);

			// Reject, then grant from the main-process dialog. The page never sends an allow flag.
			const custom = "demo-render";
			const dir = join(tmp, custom);
			for (const sub of ["scripts", "assets/frames", "assets/styles"])
				mkdirSync(join(dir, sub), { recursive: true });
			writeFileSync(
				join(dir, "SKILL.md"),
				`---\nname: ${custom}\ndescription: Demo.\n---\n`,
			);
			writeFileSync(
				join(dir, "scripts/renderer.js"),
				"throw Error('not on install')",
			);
			const readBundled = (file: string) =>
				JSON.parse(
					readFileSync(join(data, "skills/letterbox/assets", file), "utf8"),
				);
			writeFileSync(
				join(dir, "assets/frames/demo-render.json"),
				JSON.stringify({ ...readBundled("frames/letterbox.json"), id: custom }),
			);
			writeFileSync(
				join(dir, "assets/styles/dev-demo.json"),
				JSON.stringify({
					...readBundled("styles/dev-demo.json"),
					frame: custom,
				}),
			);
			await select(dir);
			await desktop.evaluate(({ dialog }) => {
				let count = 0;
				Reflect.set(
					dialog,
					"showMessageBox",
					async (
						_win: unknown,
						options: { defaultId: number; cancelId: number; buttons: string[] },
					) => {
						if (
							options.defaultId !== 0 ||
							options.cancelId !== 1 ||
							options.buttons[2] !== "렌더러 허용 후 설치"
						)
							throw Error("Unexpected grant dialog");
						return { response: ++count === 1 ? 1 : 2 };
					},
				);
			});
			const choose = () =>
				page.evaluate(() =>
					Reflect.get(globalThis, "fishcutDesktop").skillAction("install"),
				);
			expect(await choose()).toEqual({ ok: false, canceled: true });
			expect(existsSync(join(data, "skills", custom))).toBe(false);
			expect(await choose()).toMatchObject({ ok: true, name: custom });
			expect(readdirSync(join(data, ".skill-renderers"))).toHaveLength(1);
		} finally {
			await app?.close();
			await daemon.stop();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90000,
);
