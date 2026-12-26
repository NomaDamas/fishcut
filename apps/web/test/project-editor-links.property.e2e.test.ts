// proof: heavy browser
import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type BrowserSession,
	openBrowser,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { REPO_ROOT } from "../../../scripts/proof/e2e/tools.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

// cc3dc335f: the CLI launches the workspace. A link the workspace shows for
// one document still opens that document after another selection.
browserTest(
	"saved editor links show the selected document when project names and folder names coincide",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fishcut-project-links."));
		let browser: BrowserSession | undefined;
		let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
		try {
			daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: await buildWeb(join(root, "web")),
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_KEYCHAIN_SERVICE: `fishcut-test-${crypto.randomUUID()}`,
					FISHCUT_OUTPUT_DIR: join(root, "outputs"),
					PI_CODING_AGENT_DIR: join(root, "pi"),
				},
			});
			const socket = daemon.socket;
			const cli = (...args: string[]) => {
				const result = Bun.spawnSync(
					[
						join(REPO_ROOT, "fishcut"),
						"--socket",
						socket,
						"--data-dir",
						join(root, "cli"),
						"--no-start",
						...args,
						"--json",
					],
					{ cwd: REPO_ROOT },
				);
				if (result.exitCode !== 0)
					throw new Error(
						`fishcut ${args[0]} failed: ${result.stderr.toString()} ${result.stdout.toString()}`,
					);
				return JSON.parse(result.stdout.toString());
			};
			const projects: { id: string; marker: string; href: string }[] = [];
			const title = "같은 프로젝트 이름";
			for (const [section, marker] of [
				["첫 작업", "첫 기차 출발"],
				["다음 작업", "둘째 배 도착"],
				["마지막 작업", "마지막 비행"],
			] as const) {
				mkdirSync(join(root, section));
				const folder = join(root, section, "같은 폴더");
				const { project } = cli("create", folder, "--name", title);
				expect(project.name).toBe(title);
				cli(
					"--project",
					folder,
					"apply",
					JSON.stringify({
						type: "segment.insert",
						params: {
							id: "seg_marker",
							to: "new_overlay",
							at_us: 0,
							duration_us: 2_000_000,
							asset: {
								id: "text_marker",
								kind: "text",
								props: { text: marker },
							},
						},
					}),
				);
				projects.push({ id: project.id, marker, href: "" });
			}
			expect(new Set(projects.map((project) => project.id)).size).toBe(
				projects.length,
			);
			browser = await openBrowser({ outDir: join(root, "screens") });
			const picker = browser.page;
			// 모든 영상 has the dock beside it (홈 starts a video with its own prompt, #2091)
			await picker.goto(`${cli("web-url").url}#/videos`);
			const dock = picker.getByTestId("ai-dock");
			const menu = picker.getByRole("dialog", {
				name: "AI 작업실 메뉴",
				exact: true,
			});
			const select = dock.getByRole("combobox", { name: "영상", exact: true });
			// the editor link is in the dock's menu
			const link = menu.getByRole("link", { name: "캔버스와 타임라인" });
			for (const project of projects) {
				await select.selectOption(project.id);
				expect(await select.locator("option:checked").innerText()).toBe(title);
				await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
				project.href = await link.evaluate(
					(el) => (el as HTMLAnchorElement).href,
				);
				await picker.keyboard.press("Escape");
			}

			const viewer = await browser.context.newPage();
			for (const selected of projects) {
				await select.selectOption(selected.id);
				for (const project of projects.filter((p) => p.id !== selected.id)) {
					await viewer.goto(project.href);
					const editor = viewer.getByTestId("editor");
					const clip = editor
						.getByRole("gridcell")
						.filter({ hasText: project.marker });
					await clip.waitFor();
					expect(await editor.locator(".tl-seg-name").allInnerTexts()).toEqual([
						project.marker,
					]);
					expect(await editor.getAttribute("data-project-id")).toBe(project.id);
				}
			}
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	90_000,
);
