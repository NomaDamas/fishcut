// proof: heavy browser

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
import { chooseAgentModel } from "./agent-model-picker.ts";
import { openEditorPage } from "./edit-helpers.ts";

browserTest(
	"AI dock submits after IME commit and keeps the composer across projects, the drawer and the editor",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-ai-dock."));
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
			browser = await openBrowser({ outDir: join(root, "screens") });
			const { page } = browser;
			const fixture = daemon;
			const prompts: { text: string; model?: string }[] = [];
			let reads = 0;
			let cancellations = 0;
			let catalogReady = false;
			let otherId: string | undefined;
			// The daemon carries the request on in the project it created (#2241): the first reads of that project
			// answer a running turn the person did not start, and the last one has its answer.
			let carryReads = 0;
			const state: PiAgentState = {
				messages: [],
				running: false,
				models: [
					{ id: "fixture/model-a", label: "테스트 모델 A" },
					{ id: "fixture/model-b", label: "테스트 모델 B" },
				],
				model: "fixture/model-a",
				error: null,
			};
			await page.route("**/api/agent/models", (route) =>
				route.fulfill({
					json: {
						ok: true,
						models: catalogReady ? state.models : [],
						model: null,
					},
				}),
			);
			await page.route("**/api/agent/workspace/conversations", (route) =>
				route.fulfill({
					json: {
						ok: true,
						agent: { ...state, conversation_id: "workspace-1" },
					},
				}),
			);
			let workspaceTurns = 0;
			let stopped = false;
			await page.route(
				/\/agent\/workspace(?:\/(?:prompt|cancel))?\?conversation=workspace-1$/,
				async (route) => {
					if (new URL(route.request().url()).pathname.endsWith("/cancel"))
						stopped = true;
					else if (route.request().method() === "POST") {
						workspaceTurns++;
						if (workspaceTurns === 1)
							state.messages.push({
								role: "assistant",
								text: "기획을 도와드릴게요.",
							});
						else if (workspaceTurns === 3) {
							const opened = (await fixture.json("/api/projects/open", {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: JSON.stringify({ create: true }),
							})) as { project: { id: string } };
							state.created_project_id = opened.project.id;
							carryReads = 3;
						}
					}
					await route.fulfill({
						json: {
							ok: true,
							agent: {
								...state,
								conversation_id: "workspace-1",
								// the turn that created the project then failed: its text must not be refilled into the
								// project's composer, where the daemon is already carrying that request on (#2241)
								error:
									workspaceTurns === 3 && route.request().method() !== "POST"
										? "시험용 실패"
										: state.error,
								running:
									(workspaceTurns === 2 && !stopped) ||
									(workspaceTurns === 3 && route.request().method() === "POST"),
							},
						},
					});
				},
			);
			await page.route(/\/agent(?:\/(?:prompt|cancel))?$/, async (route) => {
				const path = new URL(route.request().url()).pathname;
				if (otherId && path === `/api/projects/${otherId}/agent`) {
					await route.fulfill({
						json: {
							ok: true,
							agent: { ...state, messages: [], error: null, running: false },
						},
					});
					return;
				}
				if (
					carryReads > 0 &&
					route.request().method() === "GET" &&
					path.endsWith("/agent")
				) {
					carryReads--;
					if (carryReads === 0)
						state.messages.push({
							role: "assistant",
							text: "프로젝트에서 이어 만들었습니다.",
						});
					await route.fulfill({
						json: {
							ok: true,
							agent: {
								...state,
								running: carryReads > 0,
								project_running: carryReads > 0,
							},
						},
					});
					return;
				}
				if (path.endsWith("/prompt")) {
					const body = route
						.request()
						.postDataJSON() as (typeof prompts)[number];
					prompts.push(body);
					if (prompts.length === 1) {
						await route.fulfill({
							json: {
								ok: false,
								error: {
									code: "fixture_model_error",
									message: "시험용 모델 오류",
								},
							},
						});
						return;
					}
					state.messages.push({ role: "user", text: body.text });
					state.running = true;
				} else if (path.endsWith("/cancel")) {
					cancellations++;
					state.running = false;
				} else if (state.running && ++reads === 2) {
					state.actions = [
						{ id: "fixture-inspect", tool: "project_inspect", status: "done" },
					];
					state.messages.push({
						role: "assistant",
						text: "구성안을 만들었습니다.",
					});
					state.running = false;
				}
				await route.fulfill({ json: { ok: true, agent: state } });
			});
			await page.goto(await daemon.launchUrl());
			// the first screen is the start window's 홈: its hero is the prompt that starts a video, and the dock waits for
			// a project (#1956, #2091)
			await page.getByTestId("projects-page").waitFor();
			const hero = page.getByTestId("ai-hero");
			const dock = page.getByTestId("ai-dock");
			const menu = page.getByRole("dialog", {
				name: "AI 작업실 메뉴",
				exact: true,
			});
			await hero.waitFor();
			expect(await page.getByRole("heading", { level: 1 }).innerText()).toBe(
				"홈",
			);
			expect(await page.getByTestId("agent-workspace").count()).toBe(0);
			expect(await page.getByTestId("start-blank").isVisible()).toBe(true);
			expect(await dock.count()).toBe(0);
			const toggle = page.getByRole("button", {
				name: "AI 작업실",
				exact: true,
			});
			expect(await toggle.count()).toBe(0);
			const heroField = hero.getByRole("textbox", { name: "프롬프트" });
			await heroField.waitFor();
			// a prompt that is on the screen from the start does not take the focus
			expect(
				await heroField.evaluate((el) => el === document.activeElement),
			).toBe(false);
			const before = (await daemon.json("/api/projects")) as {
				projects: unknown[];
			};
			expect(before.projects).toEqual([]);
			await heroField.fill("안녕");
			await hero.getByText("Pi에서 연결한 모델이 없습니다").waitFor();
			expect(
				await hero
					.getByRole("button", { name: "전송", exact: true })
					.isDisabled(),
			).toBe(true);
			catalogReady = true;
			// the window coming back to the front reads the models again (the hero has no menu of its own)
			await page.evaluate(() => {
				window.dispatchEvent(new Event("focus"));
			});
			// a prompt that takes the focus while the list of models is still closing keeps it. On a slow machine the list took it
			// back for its own button, and the Enter that followed opened the list again instead of sending
			const slow = await page.context().newCDPSession(page);
			await slow.send("Emulation.setCPUThrottlingRate", { rate: 8 });
			const models = page.locator("[data-agent-model-picker]");
			await hero.getByRole("combobox", { name: "모델", exact: true }).click();
			await models.locator('[data-model-id="fixture/model-a"]').waitFor();
			await heroField.evaluate((prompt) => {
				document
					.querySelector<HTMLElement>(
						'[role="option"][data-model-id="fixture/model-a"]',
					)
					?.click();
				prompt.focus();
			});
			await models.waitFor({ state: "detached" });
			await page.evaluate(
				() => new Promise((next) => requestAnimationFrame(next)),
			);
			expect(
				await heroField.evaluate((el) => el === document.activeElement),
			).toBe(true);
			await slow.send("Emulation.setCPUThrottlingRate", { rate: 1 });
			await slow.detach();
			await heroField.dispatchEvent("compositionstart");
			await heroField.press("Enter");
			expect(prompts).toEqual([]);
			await heroField.dispatchEvent("compositionend");
			await heroField.fill("안녕");
			await heroField.press("Enter");
			await hero.getByRole("log").getByText("기획을 도와드릴게요.").waitFor();
			expect(
				((await daemon.json("/api/projects")) as { projects: unknown[] })
					.projects,
			).toHaveLength(0);
			await heroField.fill("중지할 요청");
			await heroField.press("Enter");
			await hero.getByRole("button", { name: "중지", exact: true }).click();
			await until(
				async () => stopped && (await heroField.inputValue()) === "중지할 요청",
				"workspace cancellation restores the draft",
			);
			await heroField.fill("프로젝트를 만들어 주세요");
			await heroField.press("Enter");
			await dock.waitFor();
			// nothing is typed in the project: its running turn and then its answer show up on their own
			await dock.getByText("프로젝트에서 이어 만들었습니다.").waitFor();
			expect(prompts).toEqual([]);
			expect(carryReads).toBe(0);
			expect(
				await dock.getByRole("textbox", { name: "프롬프트" }).inputValue(),
			).toBe("");
			const field = dock.getByRole("textbox", { name: "프롬프트" });
			await chooseAgentModel(
				dock.getByRole("combobox", { name: "모델", exact: true }),
				"fixture/model-a",
			);
			await field.fill("안녕");
			await field.press("Enter");
			await dock.getByText("시험용 모델 오류").waitFor();
			expect(new URL(page.url()).hash).not.toContain("assistant");
			expect(await field.inputValue()).toBe("안녕");
			expect(await heroField.inputValue()).toBe("");
			expect(await toggle.getAttribute("aria-expanded")).toBe("true");
			const created = (await daemon.json("/api/projects")) as {
				projects: { id: string }[];
			};
			const firstId = created.projects[0]?.id as string;
			expect(firstId).toBeTruthy();
			const projectSelection = dock.getByRole("combobox", {
				name: "영상",
				exact: true,
			});
			expect(await projectSelection.inputValue()).toBe(firstId);
			// the start window's own list read again: the continue row has the new project
			await page
				.getByTestId("continue-row")
				.locator(`[data-project-id="${firstId}"]`)
				.waitFor();
			// 새로 고침 is in the dock's menu (#2091)
			const refresh = async () => {
				await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
				await menu.getByRole("button", { name: "AI 상태 새로 고침" }).click();
			};
			const second = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "다른 프로젝트" }),
			})) as { project: { id: string } };
			otherId = second.project.id;
			await refresh();
			await page
				.getByRole("option", { name: "다른 프로젝트" })
				.waitFor({ state: "attached" });
			await projectSelection.selectOption(otherId);
			await until(
				async () => (await field.inputValue()) === "",
				"the other project's own empty prompt",
			);
			expect(new URL(page.url()).hash).not.toContain("assistant");
			expect(await dock.getByText("시험용 모델 오류").count()).toBe(0);
			await field.fill("이 영상에만 쓸 초안");
			await projectSelection.selectOption(firstId);
			await dock.getByText("시험용 모델 오류").waitFor();
			expect(await field.inputValue()).toBe("안녕");

			const allModels = state.models;
			state.models = allModels.filter((item) => item.id === "fixture/model-b");
			state.model = "fixture/model-b";
			await refresh();
			await page
				.getByText("선택한 모델을 사용할 수 없습니다. 모델을 다시 선택하세요.")
				.waitFor();
			expect(
				await dock
					.getByRole("button", { name: "전송", exact: true })
					.isDisabled(),
			).toBe(true);
			await field.press("Enter");
			expect(prompts).toHaveLength(1);
			expect(await field.inputValue()).toBe("안녕");
			state.models = allModels;
			state.model = "fixture/model-a";
			await refresh();
			await chooseAgentModel(
				dock.getByRole("combobox", { name: "모델", exact: true }),
				"fixture/model-a",
			);
			await field.press("Enter");
			await dock.getByText("구성안을 만들었습니다.").waitFor();
			// the project facts and the recent actions are in the dock's own info section, closed until asked for (the
			// menu's 프로젝트 정보 or the line under the conversation)
			const info = dock.getByRole("button", { name: "최근 작업 1개" });
			expect(await info.getAttribute("aria-expanded")).toBe("false");
			expect(await page.getByTestId("ai-dock-info").count()).toBe(0);
			await info.click();
			expect(await info.getAttribute("aria-expanded")).toBe("true");
			const activity = page.getByRole("region", { name: "최근 작업" });
			expect(await activity.innerText()).toContain("프로젝트 확인");
			expect(await activity.innerText()).toContain("완료");
			const projectInfo = page.getByRole("region", { name: "프로젝트 정보" });
			expect(
				await projectInfo.getByText("캔버스", { exact: true }).isVisible(),
			).toBe(true);
			expect(
				await projectInfo.getByText("길이", { exact: true }).isVisible(),
			).toBe(true);
			await info.click();
			expect(await info.getAttribute("aria-expanded")).toBe("false");
			expect(await page.getByTestId("ai-dock-info").count()).toBe(0);
			await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
			await menu.getByRole("button", { name: "프로젝트 정보" }).click();
			await page.getByTestId("ai-dock-info").waitFor();
			await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
			await menu.getByRole("button", { name: "프로젝트 정보" }).click();
			await page.getByTestId("ai-dock-info").waitFor({ state: "detached" });
			expect(prompts).toEqual([
				{ text: "안녕", model: "fixture/model-a" },
				{ text: "안녕", model: "fixture/model-a" },
			]);
			const after = (await daemon.json("/api/projects")) as {
				projects: unknown[];
			};
			expect(after.projects).toHaveLength(2);
			expect(await field.inputValue()).toBe("");

			// a narrow window: the dock starts closed and opens as a drawer over the page
			await page.setViewportSize({ width: 390, height: 720 });
			await until(
				async () => (await page.getByTestId("ai-dock").count()) === 0,
				"the dock to close for a narrow window",
			);
			expect(await toggle.getAttribute("aria-expanded")).toBe("false");
			const pageBefore = await page.locator(".mac-card").boundingBox();
			await toggle.focus();
			await page.keyboard.press("Control+Backslash");
			const sidebar = page.getByRole("dialog", { name: "AI 작업실" });
			await sidebar.waitFor();
			expect(await toggle.getAttribute("aria-expanded")).toBe("true");
			const drawer = await sidebar.getByTestId("ai-dock").boundingBox();
			expect(drawer).not.toBeNull();
			expect(drawer?.x).toBeGreaterThan(0);
			expect((drawer?.x ?? 0) + (drawer?.width ?? 0)).toBe(390);
			expect(drawer?.y).toBe(0);
			expect(drawer?.height).toBe(720);
			expect(await page.locator(".mac-card").boundingBox()).toEqual(pageBefore);
			expect(
				await page.evaluate(() => {
					const background = document.querySelector<HTMLElement>(
						'[data-testid="nav-home"]',
					);
					background?.focus();
					return document.activeElement === background;
				}),
			).toBe(false);
			expect(
				await sidebar
					.getByRole("button", { name: "AI 작업실 닫기" })
					.evaluate((el) => el === document.activeElement),
			).toBe(true);
			state.messages.push({
				role: "assistant",
				text: "외부 CLI에서 이어 썼습니다.",
			});
			await refresh();
			await dock.getByText("외부 CLI에서 이어 썼습니다.").waitFor();
			await field.fill("두 번째 초안");
			await chooseAgentModel(
				dock.getByRole("combobox", { name: "모델", exact: true }),
				"fixture/model-b",
			);
			await sidebar
				.getByRole("combobox", { name: "영상", exact: true })
				.focus();
			await page.keyboard.press("Escape");
			await sidebar.waitFor({ state: "detached" });
			expect(await toggle.getAttribute("aria-expanded")).toBe("false");
			// the focus is back on what opened the drawer
			expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth === window.innerWidth,
				),
			).toBe(true);
			await toggle.click();
			await sidebar.waitFor();
			expect(await field.inputValue()).toBe("두 번째 초안");
			await sidebar.getByRole("button", { name: "AI 작업실 닫기" }).click();
			await sidebar.waitFor({ state: "detached" });
			expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			await toggle.click();
			await sidebar.waitFor();
			expect(await field.inputValue()).toBe("두 번째 초안");
			await dock.getByRole("button", { name: "전송", exact: true }).click();
			await dock.getByRole("button", { name: "중지", exact: true }).click();
			await until(async () => cancellations === 1, "the cancellation request");
			expect(prompts.at(-1)).toEqual({
				text: "두 번째 초안",
				model: "fixture/model-b",
			});
			await until(
				async () => (await field.inputValue()) === "두 번째 초안",
				"the canceled prompt to be restored",
			);
			await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
			const editor = await openEditorPage(page, () =>
				menu.getByRole("link", { name: "캔버스와 타임라인" }).click(),
			);
			await editor.getByTestId("editor").waitFor();
			// The editor owns its conversation draft. Opening its dock also leaves the dashboard's draft intact.
			await editor.setViewportSize({ width: 960, height: 800 });
			const dashboardUrl = page.url();
			await editor
				.getByRole("button", { name: "AI 작업실", exact: true })
				.click();
			const editorDock = editor.getByTestId("ai-dock");
			await editorDock.waitFor();
			expect(await editorDock.locator("textarea").inputValue()).toBe("");
			expect(page.url()).toBe(dashboardUrl);
			expect(new URL(editor.url()).hash).toBe(`#/p/${firstId}`);
			expect(await field.inputValue()).toBe("두 번째 초안");
			await editor.keyboard.press("Escape");
			await editorDock.waitFor({ state: "detached" });
			await page.keyboard.press("Escape");
			await sidebar.waitFor({ state: "detached" });
			await page.getByTestId("start-blank").waitFor();
			expect(browser.errors).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	60_000,
);
