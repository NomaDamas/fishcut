// proof: heavy browser
// The AI dock is closed and opened while a prompt is on its way (#1956 review). The panel is unmounted when it closes,
// but the request it sent goes on, so what the request needs must live above the panel: the project it makes becomes
// the dock's project, and the dock still knows that a send is in flight (no second send, no second project). Every way
// to close counts: the toolbar button, the key, the dock's own button and a window that gets narrow. The dock's own new
// conversation is on 모든 영상 (홈 starts a video with its hero prompt and has no dock without a project, #2091).
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

/** A promise a test settles by hand: requests wait on it, and once it is open they pass at once. */
function gate() {
	let open!: () => void;
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { opened, open };
}

browserTest(
	"AI dock: a first prompt still on its way survives closing the dock (button, key, close button, narrow window)",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-ai-dock-send."));
		let browser: BrowserSession | undefined;
		let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
		try {
			const web = await buildWeb(join(root, "web"));
			daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					PI_CODING_AGENT_DIR: join(root, "pi"),
				},
			});
			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1280, height: 800 },
			});
			const { page } = browser;
			const fixture = daemon;
			const conversationGate = gate();
			const promptGate = gate();
			let creates = 0;
			const prompts: { id: string; text: string }[] = [];
			const state: PiAgentState = {
				messages: [],
				running: false,
				models: [{ id: "fixture/model-a", label: "테스트 모델 A" }],
				model: "fixture/model-a",
				error: null,
			};
			await page.route("**/api/agent/models", (route) =>
				route.fulfill({
					json: { ok: true, models: state.models, model: state.model },
				}),
			);
			await page.route(
				"**/api/agent/workspace/conversations",
				async (route) => {
					creates++;
					await conversationGate.opened;
					await route.fulfill({
						json: {
							ok: true,
							agent: { ...state, conversation_id: "workspace-1" },
						},
					});
				},
			);
			await page.route(
				/\/agent(?:\/workspace)?(?:\/(?:prompt|cancel))?(?:\?conversation=workspace-1)?$/,
				async (route) => {
					const path = new URL(route.request().url()).pathname;
					if (path.endsWith("/prompt")) {
						const body = route.request().postDataJSON() as { text: string };
						if (path === "/api/agent/workspace/prompt") {
							const opened = (await fixture.json("/api/projects/open", {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: JSON.stringify({ create: true }),
							})) as { project: { id: string } };
							state.created_project_id = opened.project.id;
						}
						prompts.push({ id: path.split("/")[3] as string, text: body.text });
						await promptGate.opened;
						state.messages.push({ role: "user", text: body.text });
					}
					await route.fulfill({ json: { ok: true, agent: state } });
				},
			);

			await page.goto(await daemon.launchUrl());
			await page.getByTestId("ai-hero").waitFor();
			await page.evaluate(() => {
				location.hash = "#/videos";
			});
			const dock = page.getByTestId("ai-dock");
			await dock.waitFor();
			const toggle = page.getByTestId("ai-dock-toggle");
			const field = dock.getByRole("textbox", { name: "프롬프트" });
			const projectSelection = dock.getByRole("combobox", {
				name: "영상",
				exact: true,
			});
			await dock.getByRole("combobox", { name: "모델" }).waitFor();
			await field.fill("첫 프롬프트");
			await field.press("Enter");
			await until(
				async () => creates === 1,
				"the workspace conversation request",
			);
			const sending = dock.getByRole("button", {
				name: "전송 중",
				exact: true,
			});
			await sending.waitFor();
			expect(await field.inputValue()).toBe("");

			// every way to close and open the dock while the project is not made yet
			const ways: [string, () => Promise<void>][] = [
				["the toolbar button", () => toggle.click()],
				["the key", () => page.keyboard.press("Control+Backslash")],
				[
					"the dock's close button",
					() => dock.getByRole("button", { name: "AI 작업실 닫기" }).click(),
				],
			];
			for (const [way, close] of ways) {
				await close();
				await dock.waitFor({ state: "detached" });
				await toggle.click();
				await dock.waitFor();
				// the send is still on its way: the dock says so and does not send again
				expect(await sending.isDisabled(), way).toBe(true);
				expect(await field.inputValue(), way).toBe("");
				await field.press("Enter");
				expect(creates, way).toBe(1);
				expect(prompts, way).toEqual([]);
			}
			// a window that gets narrow closes the column, and wide again opens it
			await page.setViewportSize({ width: 1000, height: 800 });
			await dock.waitFor({ state: "detached" });
			await page.setViewportSize({ width: 1280, height: 800 });
			await dock.waitFor();
			expect(await sending.isDisabled(), "a narrow window").toBe(true);
			await field.press("Enter");
			expect(creates).toBe(1);
			await field.fill("만들어진 영상에 이어 쓸 초안");

			// the project is made and the prompt sent while the dock is closed
			await toggle.click();
			await dock.waitFor({ state: "detached" });
			conversationGate.open();
			await until(async () => prompts.length === 1, "the prompt request");
			const made = (await daemon.json("/api/projects")) as {
				projects: { id: string }[];
			};
			expect(made.projects).toHaveLength(1);
			const projectId = made.projects[0]?.id as string;
			expect(prompts[0]).toEqual({ id: "workspace", text: "첫 프롬프트" });
			promptGate.open();
			await toggle.click();
			await dock.waitFor();
			// the dock shows the project the prompt made, and the conversation in it
			await until(
				async () => (await projectSelection.inputValue()) === projectId,
				"the dock to show the project the prompt made",
			);
			await dock.getByRole("log").getByText("첫 프롬프트").waitFor();
			await dock.getByRole("button", { name: "전송", exact: true }).waitFor();

			expect(await field.inputValue()).toBe("만들어진 영상에 이어 쓸 초안");

			// the next prompt goes to that project: no second project
			await field.fill("두 번째 프롬프트");
			await field.press("Enter");
			await until(async () => prompts.length === 2, "the second prompt");
			expect(prompts[1]).toEqual({ id: projectId, text: "두 번째 프롬프트" });
			expect(creates).toBe(1);
			const after = (await daemon.json("/api/projects")) as {
				projects: unknown[];
			};
			expect(after.projects).toHaveLength(1);
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	90_000,
);

browserTest(
	"AI dock: a prompt on its way for an existing project is not sent again by a dock that was closed and opened",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-ai-dock-send2."));
		let browser: BrowserSession | undefined;
		let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
		try {
			const web = await buildWeb(join(root, "web"));
			daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					PI_CODING_AGENT_DIR: join(root, "pi"),
				},
			});
			const opened = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "보내는 중 영상" }),
			})) as { project: { id: string } };
			const projectId = opened.project.id;
			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1280, height: 800 },
			});
			const { page } = browser;
			let promptGate = gate();
			let failPost = false;
			const prompts: string[] = [];
			const state: PiAgentState = {
				messages: [],
				running: false,
				models: [{ id: "fixture/model-a", label: "테스트 모델 A" }],
				model: "fixture/model-a",
				error: null,
			};
			await page.route("**/api/agent/models", (route) =>
				route.fulfill({
					json: { ok: true, models: state.models, model: state.model },
				}),
			);
			await page.route(/\/agent(?:\/(?:prompt|cancel))?$/, async (route) => {
				const path = new URL(route.request().url()).pathname;
				if (path.endsWith("/prompt")) {
					const body = route.request().postDataJSON() as { text: string };
					prompts.push(body.text);
					await promptGate.opened;
					if (failPost) {
						await route.fulfill({
							status: 503,
							json: { ok: false, error: "전송 실패" },
						});
						return;
					}
					state.messages.push({ role: "user", text: body.text });
				}
				await route.fulfill({ json: { ok: true, agent: state } });
			});
			await page.goto(`${await daemon.launchUrl()}#/assistant/${projectId}`);
			const dock = page.getByTestId("ai-dock");
			const menu = page.getByRole("dialog", {
				name: "AI 작업실 메뉴",
				exact: true,
			});
			await dock.waitFor();
			const toggle = page.getByTestId("ai-dock-toggle");
			const field = dock.getByRole("textbox", { name: "프롬프트" });
			await dock.getByRole("combobox", { name: "모델" }).waitFor();
			await field.fill("보내는 중인 프롬프트");
			await field.press("Enter");
			await until(async () => prompts.length === 1, "the prompt request");
			expect(await field.inputValue()).toBe("");
			await field.fill("보내는 중인 프롬프트");
			// close and open again while the request is on its way
			await toggle.click();
			await dock.waitFor({ state: "detached" });
			await toggle.click();
			await dock.waitFor();
			expect(
				await dock
					.getByRole("button", { name: "전송 중", exact: true })
					.isDisabled(),
			).toBe(true);
			await field.press("Enter");
			// the pause is the proof that nothing else was sent: a second request would be in `prompts` by now
			await page.waitForTimeout(300);
			expect(prompts).toEqual(["보내는 중인 프롬프트"]);
			promptGate.open();
			await dock.getByRole("log").getByText("보내는 중인 프롬프트").waitFor();
			expect(prompts).toEqual(["보내는 중인 프롬프트"]);
			expect(await field.inputValue()).toBe("보내는 중인 프롬프트");
			// An explicit edit, even deleting back to empty, owns the next draft.
			promptGate = gate();
			failPost = true;
			await field.press("Enter");
			await until(async () => prompts.length === 2, "second submission");
			await field.fill("새 초안");
			await field.fill("");
			promptGate.open();
			await dock.getByRole("button", { name: "전송", exact: true }).waitFor();
			expect(await field.inputValue()).toBe("");

			// An accepted turn can fail after the POST succeeds.
			failPost = false;
			state.running = true;
			await field.fill("다시 보낼 원문");
			await field.press("Enter");
			await dock.getByRole("button", { name: "중지", exact: true }).waitFor();
			expect(await field.inputValue()).toBe("");
			state.running = false;
			state.error = "모델 응답 실패";
			await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
			await menu.getByRole("button", { name: "AI 상태 새로 고침" }).click();
			await until(
				async () => (await field.inputValue()) === "다시 보낼 원문",
				"failed turn restoration",
			);
			expect(
				browser.errors.filter(
					(error) =>
						!(
							error.includes("503") &&
							error.endsWith(`/api/projects/${projectId}/agent/prompt`)
						),
				),
			).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	90_000,
);
