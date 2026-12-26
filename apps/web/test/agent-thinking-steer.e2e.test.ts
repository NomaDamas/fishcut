// proof: heavy browser
// Thinking level settings & per-conversation override, plus mid-run steering in AI dock (#2585).

import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiAgentState, PiThinkingLevel } from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import axe from "axe-core";
import type { Locator, Page } from "playwright";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { chooseAgentModel } from "./agent-model-picker.ts";

const modelId = "studio/think-pro";
const modelName = "Studio Think Pro";

function fixtureReasoningModels(pi: string, origin: string) {
	writeFileSync(
		join(pi, "models.json"),
		JSON.stringify({
			providers: {
				studio: {
					baseUrl: `${origin}/v1`,
					api: "openai-completions",
					apiKey: "fixture-only",
					models: [{ id: "think-pro", name: modelName, reasoning: true }],
				},
			},
		}),
	);
}

function completionEndpoint() {
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			if (
				req.method !== "POST" ||
				new URL(req.url).pathname !== "/v1/chat/completions"
			)
				return new Response(null, { status: 404 });
			const body = (await req.json()) as {
				model: string;
				messages: { role: string; content: unknown }[];
			};
			const lastContent = body.messages
				.filter((m) => m.role === "user")
				.at(-1)?.content;
			const user =
				typeof lastContent === "string"
					? lastContent
					: Array.isArray(lastContent)
						? lastContent
								.map((part) =>
									typeof part === "object" && part !== null && "text" in part
										? String((part as { text?: unknown }).text ?? "")
										: "",
								)
								.join("")
						: "";
			const chunk = (delta: object, finish_reason: string | null) =>
				`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			return new Response(
				chunk({ role: "assistant", content: `응답: ${user}` }, null) +
					chunk({}, "stop") +
					"data: [DONE]\n\n",
				{ headers: { "content-type": "text/event-stream" } },
			);
		},
	});
}

async function chooseThinking(trigger: Locator, level: PiThinkingLevel | "") {
	if ((await trigger.getAttribute("aria-expanded")) !== "true")
		await trigger.click();
	const popup = trigger.page().locator("[data-agent-thinking-picker]");
	await popup
		.locator(
			`[role="option"][data-thinking-level=${JSON.stringify(level || "default")}]`,
		)
		.click();
	// the closing list gives the focus back to the picker, and an Enter meant for the prompt would open it again
	await popup.waitFor({ state: "hidden" });
	await until(
		() => trigger.evaluate((el) => el === document.activeElement),
		"focus back on the thinking picker",
	);
}

async function openProvidersSettings(page: Page) {
	await page.getByTestId("app-settings").click();
	const picker = page.getByTestId("settings-section-picker");
	if (await picker.isVisible()) await picker.selectOption("providers");
	else await page.getByTestId("settings-section-providers").click();
}

function catalog(host: DaemonSession) {
	return host.socketJson("/api/agent/models") as Promise<{
		default_model: string | null;
		default_thinking_level?: PiThinkingLevel | null;
		thinking_level?: PiThinkingLevel | null;
		available_thinking_levels?: PiThinkingLevel[];
	}>;
}

browserTest(
	"thinking level picker updates default and per-conversation effort and passes WCAG AA",
	async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fc-thinking-ui."));
		const pi = join(tmp, "pi");
		const out = join(tmp, "screens");
		mkdirSync(pi);
		mkdirSync(out, { recursive: true });
		const endpoint = completionEndpoint();
		let host: DaemonSession | undefined;
		let browser: BrowserSession | undefined;
		let mobile: import("playwright").BrowserContext | undefined;
		try {
			fixtureReasoningModels(pi, endpoint.url.origin);
			const web = await buildWeb(join(tmp, "web"));
			host = await startDaemon({
				attach: false,
				env: {
					HOME: tmp,
					PI_CODING_AGENT_DIR: pi,
					PI_OFFLINE: "1",
					FISHCUT_WEB_DIR: web,
					FISHCUT_FFMPEG_CACHE: ffmpegCache(),
					FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_API_FAKE_ONLY: "1",
				},
			});
			const daemon = host;
			const created = (await daemon.socketJson("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name: "추론 강도 테스트", create: true }),
			})) as { project: { id: string } };
			const projectId = created.project.id;

			browser = await openBrowser({
				outDir: out,
				viewport: { width: 1280, height: 840 },
			});
			const { page } = browser;
			await page.goto(await host.launchUrl());
			await openProvidersSettings(page);

			const modelPicker = page.getByTestId("agent-default-model");
			await until(() => modelPicker.isEnabled(), "model catalog ready");
			// a saved model makes the section read the catalog again, and its pickers take no key before the answer
			await Promise.all([
				page.waitForResponse(
					(r) =>
						r.request().method() === "GET" &&
						new URL(r.url()).pathname === "/api/agent/models",
				),
				chooseAgentModel(modelPicker, modelId),
			]);
			await until(
				async () => (await catalog(daemon)).default_model === modelId,
				"default model persisted",
			);

			const defaultThinking = page.getByTestId("agent-default-thinking");
			await until(() => defaultThinking.isEnabled(), "thinking picker ready");
			await defaultThinking.focus();
			await defaultThinking.press("ArrowDown");
			const listbox = page.locator(
				"[data-agent-thinking-picker] [role=listbox]",
			);
			await listbox.waitFor();

			await page.route("**/agent-thinking-picker-axe.js", (route) =>
				route.fulfill({
					body: axe.source,
					contentType: "application/javascript",
				}),
			);
			await page.addScriptTag({ url: "/agent-thinking-picker-axe.js" });
			const findings = await page.evaluate(async () => {
				const scan = (globalThis as typeof globalThis & { axe: typeof axe })
					.axe;
				const result = await scan.run("[data-agent-thinking-picker]", {
					runOnly: {
						type: "tag",
						values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
					},
				});
				return result.violations.map((issue) => ({
					id: issue.id,
					impact: issue.impact,
					nodes: issue.nodes.map((node) => node.target),
				}));
			});
			expect(findings).toEqual([]);

			// Keyboard navigation: End jumps to highest level, Escape closes, Enter chooses
			await listbox.press("End");
			await listbox.press("Enter");
			await until(
				async () => (await catalog(daemon)).default_thinking_level === "high",
				"default thinking level saved via keyboard",
			);
			await until(
				async () =>
					(await defaultThinking.getAttribute("data-thinking-level")) ===
					"high",
				"default thinking picker reflects saved level",
			);

			// Mobile viewport check
			mobile = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
			});
			const phone = await mobile.newPage();
			await phone.goto(await host.launchUrl());
			await openProvidersSettings(phone);
			await phone.getByTestId("agent-default-thinking").click();
			const mobilePopup = phone.locator("[data-agent-thinking-picker]");
			const box = await mobilePopup.boundingBox();
			expect(box).not.toBeNull();
			if (box) {
				expect(box.x).toBeGreaterThanOrEqual(0);
				expect(box.x + box.width).toBeLessThanOrEqual(390);
			}
			expect(
				await phone.evaluate(
					() => document.documentElement.scrollWidth <= innerWidth,
				),
			).toBe(true);
			await mobile.close();
			mobile = undefined;

			// Per-conversation override in AI Dock
			await page.goto(`${await host.launchUrl()}#/assistant/${projectId}`);
			const dock = page.getByTestId("ai-dock");
			const dockThinking = dock.getByTestId("ai-thinking-picker");
			await dockThinking.waitFor();
			await until(
				async () => (await dockThinking.innerText()).includes("높음"),
				"dock inherits default thinking level",
			);
			const field = dock.getByRole("textbox", { name: "프롬프트" });

			const sendPrompt = async (
				text: string,
				expectedThinking: PiThinkingLevel | null | undefined,
			) => {
				await field.fill(text);
				const [res] = await Promise.all([
					page.waitForResponse(
						(r) =>
							new URL(r.url()).pathname ===
							`/api/projects/${projectId}/agent/prompt`,
					),
					field.press("Enter"),
				]);
				expect(res.ok()).toBe(true);
				expect(res.request().postDataJSON().thinking_level).toBe(
					expectedThinking,
				);
				await dock
					.getByRole("log", { name: "대화" })
					.getByText(`응답: ${text}`, { exact: true })
					.waitFor();
				// the words are there before the turn is over, and until it is Enter steers it instead of asking anew
				await dock
					.getByRole("button", { name: "중지", exact: true })
					.waitFor({ state: "hidden" });
			};

			await sendPrompt("기본 추론으로 답해 줘", undefined);
			await chooseThinking(dockThinking, "low");
			await sendPrompt("낮은 추론으로 답해 줘", "low");
			await until(
				async () =>
					(await dockThinking.getAttribute("data-thinking-level")) === "low",
				"conversation keeps explicit thinking level",
			);
			await chooseThinking(dockThinking, "");
			await sendPrompt("다시 기본 추론으로 답해 줘", null);
			await until(
				async () =>
					(await dockThinking.getAttribute("data-thinking-level")) ===
					"default",
				"conversation returns to inherited thinking level",
			);
			expect(browser.errors).toEqual([]);
		} finally {
			await mobile?.close();
			await browser?.close();
			await host?.stop();
			endpoint.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90_000,
);

browserTest(
	"AI dock sends mid-run steering instructions while running and restores draft on error",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-ai-steer."));
		let browser: BrowserSession | undefined;
		let daemon: DaemonSession | undefined;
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
				body: JSON.stringify({ create: true, name: "스티어링 영상" }),
			})) as { project: { id: string } };
			const projectId = opened.project.id;

			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1280, height: 800 },
			});
			const { page } = browser;
			const steers: { text: string; mode?: string }[] = [];
			let failNextSteer = false;
			const state: PiAgentState = {
				messages: [{ role: "user", text: "영상 초안을 만들어 줘" }],
				running: true,
				models: [{ id: "fixture/think", label: "Fixture Think" }],
				model: "fixture/think",
				available_thinking_levels: ["off", "low", "medium", "high"],
				thinking_level: "medium",
				error: null,
			};
			await page.route("**/api/agent/models", (route) =>
				route.fulfill({
					json: {
						ok: true,
						models: state.models,
						model: state.model,
						available_thinking_levels: state.available_thinking_levels,
						thinking_level: state.thinking_level,
					},
				}),
			);
			await page.route(
				/\/agent(?:\/(?:prompt|steer|cancel))?$/,
				async (route) => {
					const path = new URL(route.request().url()).pathname;
					if (path.endsWith("/steer")) {
						const body = route.request().postDataJSON() as {
							text: string;
							mode?: string;
						};
						steers.push(body);
						if (failNextSteer) {
							await route.fulfill({
								status: 503,
								json: {
									ok: false,
									error: {
										code: "steer_failed",
										message: "추가 지시 전달 실패",
										retryable: true,
										next_command: null,
										next_argv: null,
									},
								},
							});
							return;
						}
						state.messages.push({ role: "user", text: body.text });
					}
					await route.fulfill({ json: { ok: true, agent: state } });
				},
			);

			await page.goto(`${await daemon.launchUrl()}#/assistant/${projectId}`);
			const dock = page.getByTestId("ai-dock");
			await dock.waitFor();
			const field = dock.getByRole("textbox", { name: "프롬프트" });
			const stopBtn = dock.getByRole("button", { name: "중지", exact: true });
			await stopBtn.waitFor();
			expect(await field.getAttribute("placeholder")).toContain("추가 지시");
			expect(await dock.getByTestId("ai-steer-send").count()).toBe(0);

			// Typing reveals steer button next to stop button without overflowing
			await field.fill("자막은 2줄 이하로 짧게 써 줘");
			const steerBtn = dock.getByTestId("ai-steer-send");
			await steerBtn.waitFor();
			const steerBox = await steerBtn.boundingBox();
			const stopBox = await stopBtn.boundingBox();
			expect(steerBox).not.toBeNull();
			expect(stopBox).not.toBeNull();
			if (steerBox && stopBox) {
				expect(stopBox.x - (steerBox.x + steerBox.width)).toBeLessThanOrEqual(
					12,
				);
			}

			// Enter sends steer request and clears composer
			await field.press("Enter");
			await until(async () => steers.length === 1, "first steer sent");
			expect(steers[0]).toEqual({
				text: "자막은 2줄 이하로 짧게 써 줘",
				mode: "steer",
			});
			expect(await field.inputValue()).toBe("");
			await dock
				.getByRole("log", { name: "대화" })
				.getByText("자막은 2줄 이하로 짧게 써 줘")
				.waitFor();

			// Failed steer restores draft and shows error
			failNextSteer = true;
			await field.fill("배경음은 빼 줘");
			await dock.getByTestId("ai-steer-send").click();
			await until(async () => steers.length === 2, "second steer attempted");
			await until(
				async () => (await field.inputValue()) === "배경음은 빼 줘",
				"failed steer restores draft",
			);
			await dock.getByText("추가 지시 전달 실패").waitFor();

			expect(
				browser.errors.filter(
					(error) =>
						!(
							error.includes("503") &&
							error.endsWith(`/api/projects/${projectId}/agent/steer`)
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
