// Real Pi sessions and disk-backed daemon configuration; all available models
// point to a deterministic loopback completion endpoint with synthetic text.

import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import axe from "axe-core";
import type { Page } from "playwright";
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
import { importAndInsert, openEditorPage, REPO_ROOT } from "./edit-helpers.ts";

const quick = "studio/cut-flash";
const detailed = "studio/scene-pro";
const quickName = "Studio Flash";
const detailedName = "Studio Pro";
const prompts = [
	"이 장면의 제목을 짧게 제안해 줘.",
	"첫 장면에 넣을 자막을 제안해 줘.",
	"제목을 줄이고, 첫 장면에 자막을 언제 띄우면 좋을지 짚어 줘.",
	"이 대화도 작업실의 기본 모델로 이어갈게.",
];
const replies = [
	"‘종이 한 장의 무게’는 어떨까요? 책상 위 종이 더미가 먼저 눈에 들어옵니다.",
	"‘아침이 시작되는 곳’처럼 장면에 보이는 사물을 짧게 짚어 주세요.",
	"**작업실의 오후**\n\n- 00:00 종이 더미가 먼저 보이도록 첫 화면은 비워 두세요.\n- 00:01 제목을 한 줄로 띄우면 시선이 자연스럽게 이어집니다.",
	"기본 모델로 아침 영상의 자막을 이어서 검토하겠습니다.",
];

function fixtureModels(
	pi: string,
	origin: string,
	mode: "all" | "missing" | "empty",
) {
	const provider = (models: { id: string; name: string }[]) => ({
		baseUrl: `${origin}/v1`,
		api: "openai-completions",
		apiKey: "fixture-only",
		models,
	});
	const secondary = (prefix: string) =>
		Array.from({ length: 13 }, (_, i) => ({
			id: `${prefix}-${i + 1}`,
			name: `${prefix} ${i + 1}`,
		}));
	const providers =
		mode === "empty"
			? {}
			: {
					studio: provider([
						{ id: "cut-flash", name: quickName },
						...(mode === "all"
							? [{ id: "scene-pro", name: detailedName }]
							: []),
					]),
					"frame-lab": provider(secondary("Frame")),
					"sound-lab": provider(secondary("Sound")),
				};
	writeFileSync(join(pi, "models.json"), JSON.stringify({ providers }));
}

function completionEndpoint(sent: string[]) {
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
			const user = JSON.stringify(
				body.messages.filter((m) => m.role === "user").at(-1)?.content,
			);
			const i = prompts.findIndex((text) => user?.includes(text));
			if (i < 0) return new Response("Unexpected test input", { status: 400 });
			sent.push(body.model);
			const chunk = (delta: object, finish_reason: string | null) =>
				`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			return new Response(
				chunk({ role: "assistant", content: replies[i] }, null) +
					chunk({}, "stop") +
					"data: [DONE]\n\n",
				{ headers: { "content-type": "text/event-stream" } },
			);
		},
	});
}

function catalog(host: DaemonSession) {
	return host.socketJson("/api/agent/models") as Promise<{
		models: { id: string }[];
		model: string | null;
		default_model: string | null;
	}>;
}
async function openSettings(page: Page) {
	await page.getByTestId("app-settings").click();
	const picker = page.getByTestId("settings-section-picker");
	if (await picker.isVisible()) await picker.selectOption("providers");
	else await page.getByTestId("settings-section-providers").click();
	return page.getByTestId("agent-default-model");
}
async function saveDefault(page: Page, host: DaemonSession, id: string) {
	const field = page.getByTestId("agent-default-model");
	await chooseAgentModel(field, id);
	await until(
		async () => (await catalog(host)).default_model === (id || null),
		"default model saved",
	);
}
// the dock's composer, or 홈's hero prompt where the dock has no project yet (#2091)
const modelSelect = (page: Page) =>
	page
		.locator('[data-testid="ai-dock"], [data-testid="ai-hero"]')
		.getByRole("combobox", { name: "모델", exact: true });
async function follows(page: Page, modelName: string) {
	const select = modelSelect(page);
	await until(
		async () =>
			(await select.getAttribute("data-model-id")) === "" &&
			(await select.innerText()).includes(modelName),
		`inherited model ${modelName}`,
	);
}
async function send(
	page: Page,
	projectId: string,
	i: number,
	model: string | null | undefined,
) {
	const field = page
		.getByTestId("ai-dock")
		.getByRole("textbox", { name: "프롬프트" });
	const prompt = prompts[i],
		reply = replies[i];
	if (!prompt || !reply) throw new Error("missing test message");
	await field.fill(prompt);
	const [posted] = await Promise.all([
		page.waitForResponse(
			(r) =>
				new URL(r.url()).pathname === `/api/projects/${projectId}/agent/prompt`,
		),
		field.press("Enter"),
	]);
	expect(posted.ok()).toBe(true);
	expect(posted.request().postDataJSON().model).toBe(model);
	await page
		.getByRole("log", { name: "대화" })
		.getByText(i === 2 ? "작업실의 오후" : reply, { exact: true })
		.waitFor();
}

browserTest(
	"settings persist across a daemon restart, active chats inherit default changes, and an explicit choice stays with its project",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-agent-models."),
			pi = join(tmp, "pi"),
			data = join(tmp, "data");
		const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "screens");
		mkdirSync(pi);
		mkdirSync(data);
		mkdirSync(out, { recursive: true });
		const sent: string[] = [];
		const model = completionEndpoint(sent);
		let host: DaemonSession | undefined;
		let browser: BrowserSession | undefined;
		let mobile: import("playwright").BrowserContext | undefined;
		try {
			fixtureModels(pi, model.url.origin, "all");
			const web = await buildWeb(join(tmp, "web"));
			// The standard harness uses a new socket directory each time and reads
			// its token from {data}/daemon.json. Link that temporary location to
			// the same test data on each launch, as on a real daemon restart.
			const launcher = join(tmp, "start-test-daemon.sh");
			writeFileSync(
				launcher,
				`set -eu
rmdir "$1"
ln -s "$FISHCUT_TEST_DATA" "$1"
exec env -i PATH="$PATH" HOME="$HOME" PI_CODING_AGENT_DIR="$PI_CODING_AGENT_DIR" PI_OFFLINE=1 \
  FISHCUT_EXIT_WITH_PID="$FISHCUT_EXIT_WITH_PID" FISHCUT_PROJECTS_DIR="$FISHCUT_PROJECTS_DIR" \
  FISHCUT_WEB_DIR="$FISHCUT_WEB_DIR" FISHCUT_FFMPEG_CACHE="$FISHCUT_FFMPEG_CACHE" \
  FISHCUT_KEY_STORE=memory FISHCUT_API_FAKE_ONLY=1 \
  bun apps/server/main.ts --socket "$2" --port "$3" --data-dir "$FISHCUT_TEST_DATA"
`,
			);
			const start = () =>
				startDaemon({
					attach: false,
					cmd: 'sh "$FISHCUT_TEST_LAUNCHER" {data} {socket} {port}',
					env: {
						HOME: tmp,
						PI_CODING_AGENT_DIR: pi,
						FISHCUT_TEST_DATA: data,
						FISHCUT_TEST_LAUNCHER: launcher,
						FISHCUT_WEB_DIR: web,
						FISHCUT_FFMPEG_CACHE: ffmpegCache(),
						FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
					},
				});
			host = await start();
			expect((await catalog(host)).models).toHaveLength(28);
			const workspace = host;
			const create = async (name: string) =>
				(
					(await workspace.socketJson("/api/projects/open", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ name, create: true }),
					})) as { project: { id: string } }
				).project.id;
			const firstId = await create("작업실의 오후"),
				otherId = await create("작업실의 아침");
			browser = await openBrowser({
				outDir: out,
				viewport: { width: 1440, height: 900 },
			});
			const dashboard = browser.page;
			await dashboard.goto(await host.launchUrl());
			const defaults = await openSettings(dashboard);
			await until(() => defaults.isEnabled(), "catalog is ready");
			await defaults.focus();
			await defaults.press("Enter");
			await dashboard.route("**/agent-model-picker-axe.js", (route) =>
				route.fulfill({
					body: axe.source,
					contentType: "application/javascript",
				}),
			);
			await dashboard.addScriptTag({ url: "/agent-model-picker-axe.js" });
			const search = dashboard.getByRole("searchbox", { name: "모델 검색" });
			const choices = dashboard.getByRole("listbox");
			await choices.getByRole("option").last().waitFor();
			await until(
				async () => (await choices.getByRole("group").count()) === 3,
				"catalog groups",
			);
			expect(await search.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			expect(
				await choices
					.locator('[data-model-id]:not([data-model-id=""])')
					.count(),
			).toBe(28);
			await search.fill("frame-lab");
			expect(
				await choices
					.getByRole("group", { name: "frame-lab" })
					.getByRole("option")
					.count(),
			).toBe(13);
			await search.fill("없는 이름");
			expect(
				await choices
					.locator('[role=option][data-model-id]:not([data-model-id=""])')
					.count(),
			).toBe(0);
			await search.fill("");
			const findings = await dashboard.evaluate(async () => {
				const scan = (
					globalThis as typeof globalThis & {
						axe: typeof axe;
					}
				).axe;
				const result = await scan.run("[data-agent-model-picker]", {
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
			writeFileSync(
				join(out, "model-picker-axe.json"),
				JSON.stringify(findings, null, 2),
			);
			expect(findings).toEqual([]);
			await browser.shot("settings-model-picker.png", dashboard);
			writeFileSync(
				join(out, "model-picker.ax.txt"),
				await dashboard.locator("[data-agent-model-picker]").ariaSnapshot(),
			);
			await search.press("Escape");
			expect(await defaults.getAttribute("aria-expanded")).toBe("false");
			await until(
				() => defaults.evaluate((el) => el === document.activeElement),
				"closed picker returns focus to trigger",
			);
			await defaults.press("Enter");
			await search.fill("cut-flash");
			await search.press("ArrowDown");
			await search.press("Enter");
			await until(
				async () => (await catalog(workspace)).default_model === quick,
				"default selected with keyboard",
			);
			await dashboard.getByTestId("settings-back").click();
			await follows(dashboard, quickName);
			await dashboard.getByTestId("nav-videos").click();
			await dashboard
				.getByRole("searchbox", { name: "영상 검색" })
				.fill("작업실");
			const open = (id: string) =>
				openEditorPage(dashboard, () =>
					dashboard.locator(`button[data-project-id="${id}"]`).click(),
				);
			const first = await open(firstId),
				second = await open(otherId);
			await follows(first, quickName);
			await follows(second, quickName);
			await send(first, firstId, 0, undefined);
			await chooseAgentModel(modelSelect(second), quick);
			await send(second, otherId, 1, quick);
			expect((await catalog(host)).default_model).toBe(quick);
			await openSettings(dashboard);
			await saveDefault(dashboard, host, detailed);
			await until(
				async () =>
					(
						await dashboard.getByTestId("agent-default-model").innerText()
					).includes(detailedName),
				"selected default visible",
			);
			await browser.shot("settings-light.png", dashboard);
			writeFileSync(
				join(out, "settings.ax.txt"),
				await dashboard.getByTestId("settings-content").ariaSnapshot(),
			);
			await dashboard.getByTestId("settings-back").click();
			await follows(dashboard, detailedName);
			await first.reload();
			await follows(first, detailedName);
			await second.reload();
			expect(await modelSelect(second).getAttribute("data-model-id")).toBe(
				quick,
			);
			await send(first, firstId, 2, undefined);
			expect(sent).toEqual(["cut-flash", "cut-flash", "scene-pro"]);
			const formatted = first.getByRole("log", { name: "대화" });
			expect(
				await formatted
					.locator("strong")
					.getByText("작업실의 오후", { exact: true })
					.count(),
			).toBe(1);
			expect(
				await formatted
					.locator('[data-role="assistant"] ul li')
					.filter({ hasText: /00:0[01]/ })
					.count(),
			).toBe(2);
			await chooseAgentModel(modelSelect(second), "");
			await send(second, otherId, 3, null);
			await follows(second, detailedName);
			await importAndInsert(
				first,
				join(REPO_ROOT, "packages/core/templates/image-styles/clay.webp"),
			);
			await first.getByTestId("timeline").locator(".tl-seg").first().click();
			await first.getByTestId("preview-canvas").waitFor();
			await first.emulateMedia({ colorScheme: "dark" });
			await browser.shot("editor-chat-dark.png", first);
			await first
				.getByTestId("ai-dock")
				.screenshot({ path: join(out, "editor-panel-detail.png") });
			writeFileSync(
				join(out, "editor-chat.ax.txt"),
				await first.getByTestId("ai-dock").ariaSnapshot(),
			);
			mobile = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
			});
			const phone = await mobile.newPage();
			await phone.goto(await host.launchUrl());
			await openSettings(phone);
			expect(
				await phone.evaluate(
					() => document.documentElement.scrollWidth <= innerWidth,
				),
			).toBe(true);
			await phone.getByTestId("agent-default-model").click();
			const mobilePanel = phone.locator("[data-agent-model-picker]");
			const box = await mobilePanel.boundingBox();
			expect(box).not.toBeNull();
			if (!box) throw new Error("Mobile model picker is hidden");
			expect(box.x).toBeGreaterThanOrEqual(0);
			expect(box.y).toBeGreaterThanOrEqual(0);
			expect(box.x + box.width).toBeLessThanOrEqual(390);
			expect(box.y + box.height).toBeLessThanOrEqual(844);
			await phone.getByRole("searchbox", { name: "모델 검색" }).fill("scene");
			expect(
				await mobilePanel.getByRole("option", { selected: true }).count(),
			).toBe(1);
			const target = await mobilePanel
				.getByRole("option", { selected: true })
				.boundingBox();
			expect(target?.height ?? 0).toBeGreaterThanOrEqual(44);
			await browser.shot("settings-390.png", phone);
			await phone.keyboard.press("Escape");
			await mobile.close();
			mobile = undefined;
			await first.close();
			await second.close();
			await dashboard.goto("about:blank");
			await host.stop();
			host = undefined;
			fixtureModels(pi, model.url.origin, "missing");
			host = await start();
			expect(await catalog(host)).toMatchObject({
				default_model: detailed,
				model: null,
			});
			await dashboard.goto(await host.launchUrl());
			await openSettings(dashboard);
			await dashboard.getByText(/저장한 모델을 사용할 수 없습니다/).waitFor();
			expect(
				await dashboard
					.getByTestId("agent-default-model")
					.getAttribute("data-model-id"),
			).toBe(detailed);
			await saveDefault(dashboard, host, "");
			await dashboard.goto("about:blank");
			await host.stop();
			host = undefined;
			fixtureModels(pi, model.url.origin, "empty");
			host = await start();
			expect((await catalog(host)).models).toEqual([]);
			await dashboard.goto(await host.launchUrl());
			await openSettings(dashboard);
			await dashboard
				.getByText("먼저 서비스를 연결하세요.", { exact: true })
				.waitFor();
			expect(
				await dashboard.getByTestId("agent-default-model").isDisabled(),
			).toBe(true);
			expect(sent).toEqual([
				"cut-flash",
				"cut-flash",
				"scene-pro",
				"scene-pro",
			]);
		} finally {
			await mobile?.close();
			await browser?.close();
			await host?.stop();
			model.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90000,
);
