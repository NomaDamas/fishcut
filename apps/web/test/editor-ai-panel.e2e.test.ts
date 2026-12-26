// Real desktop and mobile workspaces. Only the model provider is synthetic:
// the browser submits through the daemon's project-scoped Pi session.

import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import type { BrowserContext, Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { chooseAgentModel } from "./agent-model-picker.ts";
import { checkConversationHistory } from "./conversation-history-scenario.ts";
import {
	addTextButton,
	importAndInsert,
	keepWideArrangement,
	openEditorPage,
	REPO_ROOT,
} from "./edit-helpers.ts";

const sendPrompt =
	"종이 더미가 보이는 첫 장면에 어울리는 짧은 제목을 제안해 줘.";
const reply =
	"‘종이 한 장의 무게’는 어떨까요? 한 장이라는 표현이 책상 위에 쌓인 종이 더미와 대비돼요.";

function modelEndpoint(delayedReply: Promise<void>) {
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			if (
				new URL(req.url).pathname !== "/v1/chat/completions" ||
				req.method !== "POST"
			)
				return new Response(null, { status: 404 });
			const body = (await req.json()) as {
				messages: { role: string; content: unknown }[];
			};
			if (
				!body.messages.some(
					(m) =>
						m.role === "user" && JSON.stringify(m.content).includes(sendPrompt),
				)
			)
				return new Response("Unexpected prompt", { status: 400 });
			const latest = body.messages.filter((m) => m.role === "user").at(-1);
			if (JSON.stringify(latest?.content).includes("다른 대화에서 읽는 동안"))
				await delayedReply;
			const chunk = (delta: object, finish_reason: string | null) =>
				`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "editor-fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			return new Response(
				chunk({ role: "assistant", content: reply }, null) +
					chunk({}, "stop") +
					"data: [DONE]\n\n",
				{ headers: { "Content-Type": "text/event-stream" } },
			);
		},
	});
}

async function rectangles(page: Page) {
	return page.evaluate(() => {
		const bounds = (selector: string) => {
			const element = document.querySelector(selector);
			if (!element) throw new Error(`Missing layout region ${selector}`);
			const { x, y, width, height, right, bottom } =
				element.getBoundingClientRect();
			return { x, y, width, height, right, bottom };
		};
		return {
			ai: bounds('[data-testid="ai-dock"]'),
			topbar: bounds(".editor-topbar"),
			inspector: bounds("#editor-right-panel"),
			preview: bounds(".workspace-canvas"),
			timeline: bounds("#editor-timeline-panel"),
			windowWidth: window.innerWidth,
			contentWidth: document.documentElement.scrollWidth,
		};
	});
}

async function checkColumns(page: Page, width: number, height: number) {
	await page.setViewportSize({ width, height });
	const dock = page.getByTestId("ai-dock");
	await dock.getByRole("textbox", { name: "프롬프트" }).waitFor();
	const layout = await rectangles(page);
	expect(await dock.evaluate((e) => e.tagName.toLowerCase())).toBe("aside");
	expect(layout.windowWidth).toBe(width);
	expect(layout.contentWidth).toBeLessThanOrEqual(width);
	expect(layout.ai.width).toBeGreaterThanOrEqual(220);
	expect(layout.inspector.width).toBeGreaterThanOrEqual(180);
	expect(layout.preview.width).toBeGreaterThanOrEqual(220);
	expect(layout.preview.height).toBeGreaterThan(160);
	expect(layout.timeline.height).toBeGreaterThan(90);
	expect(layout.inspector.x).toBeGreaterThanOrEqual(layout.preview.right - 1);
	expect(layout.ai.x).toBeGreaterThanOrEqual(layout.inspector.right - 1);
	// the AI 작업실 is a column at the window's right edge, the full height (#2498): the toolbar and the timeline end where
	// it starts
	expect(layout.ai.y).toBeLessThanOrEqual(1);
	expect(layout.ai.bottom).toBeGreaterThanOrEqual(height - 1);
	expect(layout.topbar.right).toBeLessThanOrEqual(layout.ai.x + 1);
	expect(layout.timeline.right).toBeLessThanOrEqual(layout.ai.x + 1);
	expect(layout.ai.right).toBeLessThanOrEqual(width);
	return layout;
}

async function assertPhoneAccess(
	phone: Page,
	daemon: DaemonSession,
	projectId: string,
) {
	// The full-access root keeps its editor in the same browsing context.
	await phone.goto(await daemon.launchUrl());
	await phone.goto(`${daemon.url}/#/p/${projectId}`);
	await phone.getByTestId("editor").waitFor();
	const toggle = phone.getByTestId("ai-dock-toggle");
	expect(await toggle.getAttribute("aria-expanded")).toBe("false");
	await toggle.click();
	await phone
		.getByRole("dialog")
		.getByRole("textbox", { name: "프롬프트" })
		.waitFor();
	await phone.keyboard.press("Escape");
	expect(await toggle.getAttribute("aria-expanded")).toBe("false");

	const projectPhoneAgentRequests: string[] = [];
	phone.on("request", (r) => {
		if (
			new URL(phone.url()).pathname === "/phone/" &&
			/\/agent(?:\/|$)/.test(new URL(r.url()).pathname)
		)
			projectPhoneAgentRequests.push(r.url());
	});
	for (const scope of ["workspace", "project"]) {
		const path =
			scope === "workspace"
				? "/api/phone-pairing"
				: `/api/phone-pairing/${projectId}`;
		const invite = (await daemon.socketJson(path, { method: "POST" })) as {
			url: string;
		};
		await phone.goto(invite.url);
		await phone.getByRole("button", { name: "이 휴대폰 연결" }).click();
		if (scope === "workspace")
			await phone.locator(`button[data-project-id="${projectId}"]`).click();
		await phone.getByTestId("preview-canvas").waitFor();
		expect(await phone.getByTestId("ai-dock-toggle").count()).toBe(0);
		if (scope === "workspace") {
			// a workspace phone starts with the AI 작업실 on, in the page and not behind a toggle (#2249)
			await phone
				.getByTestId("mobile-project")
				.getByTestId("ai-dock")
				.getByRole("textbox", { name: "프롬프트" })
				.waitFor();
			continue;
		}
		// the QR of one project has no AI 작업실 and asks for nothing of it
		expect(await phone.getByTestId("ai-dock").count()).toBe(0);
		expect(projectPhoneAgentRequests).toEqual([]);
	}
}

browserTest(
	"each editor keeps its project AI conversation beside the inspector without navigating the dashboard",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-editor-ai.");
		const pi = join(tmp, "pi");
		mkdirSync(pi);
		const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "screens");
		mkdirSync(out, { recursive: true });
		let finishReply = () => {};
		const model = modelEndpoint(
			new Promise<void>((resolve) => {
				finishReply = resolve;
			}),
		);
		writeFileSync(
			join(pi, "models.json"),
			JSON.stringify({
				providers: {
					local: {
						baseUrl: `${model.url.origin}/v1`,
						api: "openai-completions",
						apiKey: "fixture",
						models: [{ id: "editor-fixture" }],
					},
				},
			}),
		);
		writeFileSync(
			join(pi, "settings.json"),
			JSON.stringify({
				defaultProvider: "local",
				defaultModel: "editor-fixture",
			}),
		);
		let daemon: DaemonSession | undefined;
		let session: Awaited<ReturnType<typeof openBrowser>> | undefined;
		let mobile: BrowserContext | undefined;
		try {
			daemon = await startDaemon({
				attach: false,
				cmd: "bun apps/web/test/phone-pairing-daemon.ts {data} {socket} {port}",
				env: {
					HOME: tmp,
					FISHCUT_FFMPEG_CACHE: ffmpegCache(),
					PI_OFFLINE: "1",
					PI_CODING_AGENT_DIR: pi,
					FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
					FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_PUBLIC_URL: "",
				},
			});
			const host = daemon;
			const create = async (name: string) =>
				(
					(await host.socketJson("/api/projects/open", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ create: true, name }),
					})) as { project: { name: string; id: string } }
				).project;
			const afternoon = await create("작업실의 오후");
			const morning = await create("작업실의 아침");
			session = await openBrowser({
				outDir: out,
				viewport: { width: 1440, height: 900 },
			});
			const dashboard = session.page;
			await dashboard.goto(await host.launchUrl());
			// a new video is taller than it is wide and would open 세로; these columns are the 가로 ones
			await keepWideArrangement(dashboard);
			await dashboard
				.getByRole("textbox", { name: "프롬프트" })
				.fill("대시보드에 남길 초안");
			await dashboard.getByTestId("nav-videos").click();
			await dashboard
				.getByRole("searchbox", { name: "영상 검색" })
				.fill("작업실");
			const open = (id: string) =>
				openEditorPage(dashboard, () =>
					dashboard.locator(`button[data-project-id="${id}"]`).click(),
				);
			const first = await open(afternoon.id);
			await first.getByTestId("project-details").waitFor();
			const firstDock = first.getByTestId("ai-dock");
			await firstDock.waitFor();
			expect(
				await first.getByTestId("ai-dock-toggle").getAttribute("aria-expanded"),
			).toBe("true");
			expect(
				await firstDock
					.getByRole("combobox", { name: "영상", exact: true })
					.count(),
			).toBe(0);
			// the editor's dock is titled AI 작업실; the project's name is the editor toolbar's, not repeated here (#2091)
			await firstDock.getByRole("heading", { name: "AI 작업실" }).waitFor();
			expect(
				await firstDock.getByText(afternoon.name, { exact: true }).count(),
			).toBe(0);
			const field = firstDock.getByRole("textbox", { name: "프롬프트" });
			const firstURL = first.url();
			await firstDock.getByRole("button", { name: "첫 장면 구상" }).click();
			expect(await field.inputValue()).toContain("첫 장면");
			expect(await field.evaluate((el) => el === document.activeElement)).toBe(
				true,
			);
			await field.fill("");
			const resizer = first.getByRole("separator", { name: "AI 작업실 너비" });
			const initialWidth = (await rectangles(first)).ai.width;
			await resizer.press("ArrowLeft");
			expect((await rectangles(first)).ai.width).toBeGreaterThan(initialWidth);
			await resizer.dblclick();
			await importAndInsert(
				first,
				join(REPO_ROOT, "packages/core/templates/image-styles/clay.webp"),
			);
			await addTextButton(first);
			const titleField = first.getByRole("textbox", { name: "글자 내용" });
			await titleField.fill("작업실의 오후");
			await titleField.press("Control+Enter");
			await firstDock.getByRole("button", { name: "타임라인 요약" }).waitFor();
			const layout1440 = await checkColumns(first, 1440, 900);
			await session.shot("editor-ai-1440.png", first);
			writeFileSync(
				join(out, "editor-ai-1440.ax.txt"),
				await first.locator("body").ariaSnapshot(),
			);
			const layout1280 = await checkColumns(first, 1280, 800);
			await session.shot("editor-ai-1280.png", first);
			writeFileSync(
				join(out, "layout.json"),
				JSON.stringify({ layout1440, layout1280 }, null, 2),
			);
			await field.fill("오후 영상의 초안");
			await first.keyboard.press("Control+Backslash");
			await firstDock.waitFor({ state: "detached" });
			expect(
				await first
					.getByTestId("ai-dock-toggle")
					.evaluate((el) => document.activeElement === el),
			).toBe(true);
			await first.keyboard.press("Control+Backslash");
			await field.waitFor();
			expect(await field.inputValue()).toBe("오후 영상의 초안");
			expect(await field.evaluate((el) => document.activeElement === el)).toBe(
				true,
			);

			const second = await open(morning.id);
			const secondDock = second.getByTestId("ai-dock");
			await secondDock.getByRole("heading", { name: "AI 작업실" }).waitFor();
			const otherField = secondDock.getByRole("textbox", { name: "프롬프트" });
			expect(await otherField.inputValue()).toBe("");
			await otherField.fill("아침 영상의 초안");
			await field.fill(sendPrompt);
			await chooseAgentModel(
				firstDock.getByRole("combobox", { name: "모델", exact: true }),
				"local/editor-fixture",
			);
			const [sent] = await Promise.all([
				first.waitForResponse((r) =>
					new URL(r.url()).pathname.endsWith("/agent/prompt"),
				),
				field.press("Enter"),
			]);
			expect(sent.ok()).toBe(true);
			expect(new URL(sent.url()).pathname).toBe(
				`/api/projects/${afternoon.id}/agent/prompt`,
			);
			await firstDock
				.getByRole("log")
				.getByText(reply, { exact: true })
				.waitFor();
			const state = async (id: string) =>
				(
					(await host.socketJson(`/api/projects/${id}/agent`)) as {
						agent: PiAgentState;
					}
				).agent;
			await until(
				async () => !(await state(afternoon.id)).running,
				"model stopped",
			);
			expect((await state(afternoon.id)).messages.map((m) => m.text)).toContain(
				reply,
			);
			expect((await state(morning.id)).messages).toEqual([]);
			await first.setViewportSize({ width: 1440, height: 900 });
			await first.bringToFront();
			await session.shot("editor-panel.png", first);
			expect(await otherField.inputValue()).toBe("아침 영상의 초안");
			expect(
				await dashboard.getByRole("textbox", { name: "프롬프트" }).inputValue(),
			).toBe("대시보드에 남길 초안");
			expect(await dashboard.getByRole("searchbox").inputValue()).toBe(
				"작업실",
			);
			expect(first.url()).toBe(firstURL);
			expect(session.context.pages()).toHaveLength(3);
			await checkConversationHistory(
				first,
				second,
				dashboard,
				afternoon.id,
				sendPrompt,
				reply,
				out,
				finishReply,
			);
			mobile = await session.browser.newContext({
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
				userAgent:
					"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
			});
			await assertPhoneAccess(await mobile.newPage(), host, afternoon.id);
		} finally {
			finishReply();
			await mobile?.close();
			await session?.close();
			await daemon?.stop();
			model.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	60000,
);
