import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	PiAgentState,
	PiPermissionRequest,
	PiProductionApproval,
} from "@fishcut/core/agent";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

browserTest(
	"Pi chat shows the exact one-time approval while editing context is closed",
	async () => {
		const root = mkdtempSync(join(tmpdir(), "fc-pi-paid-browser."));
		let browser: BrowserSession | undefined;
		let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
		try {
			const web = await buildWeb(join(root, "web"));
			daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_PROJECTS_DIR: join(root, "projects"),
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_CHANNEL_SYNC: "off",
					PI_CODING_AGENT_DIR: join(root, "pi"),
				},
			});
			const opened = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "승인 시험 영상" }),
			})) as { project: { id: string } };
			const projectId = opened.project.id;
			browser = await openBrowser({
				outDir: join(root, "screens"),
				viewport: { width: 1280, height: 900 },
			});
			const { page } = browser;
			const first: PiProductionApproval = {
				id: crypto.randomUUID(),
				model: "fixture/voice",
				operation: "speech.synthesize",
			};
			const second: PiProductionApproval = {
				id: crypto.randomUUID(),
				model: "fixture/video-model",
				operation: "video.generate",
				provider: "fixture-paid",
				estimated_usd: 1.5,
				max_cost_usd: 2,
			};
			const state: PiAgentState = {
				messages: [],
				running: true,
				models: [{ id: "fixture/editor", label: "편집 모델" }],
				model: "fixture/editor",
				error: null,
				pending_approval: first,
			};
			const requests: { path: string; method: string; payload: unknown }[] = [];
			let failing = false;
			await page.route("**/api/projects/*/agent", (route) =>
				route.fulfill({ json: { ok: true, agent: state } }),
			);
			await page.route("**/api/projects/*/agent/approval", async (route) => {
				if (failing) {
					await route.fulfill({
						status: 500,
						json: {
							ok: false,
							error: { code: "test_only", message: "기록을 쓰지 못했습니다" },
						},
					});
					return;
				}
				const request = route.request();
				requests.push({
					path: new URL(request.url()).pathname,
					method: request.method(),
					payload: request.postDataJSON(),
				});
				if (requests.length === 1) {
					state.pending_approval = second;
					await route.fulfill({ json: { ok: true, agent: state } });
				} else {
					await route.fulfill({
						status: 409,
						json: {
							ok: false,
							error: { code: "approval_stale", message: "Expired" },
						},
					});
				}
			});

			await page.goto(`${await daemon.launchUrl()}#/assistant/${projectId}`);
			const panel = page.getByTestId("pi-production-approval");
			await panel.waitFor();
			const dock = page.getByTestId("ai-dock");
			await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
			const menu = page.getByRole("dialog", {
				name: "AI 작업실 메뉴",
				exact: true,
			});
			const info = menu.getByRole("button", {
				name: "프로젝트 정보",
				exact: true,
			});
			expect(await info.getAttribute("aria-expanded")).toBe("false");
			await page.keyboard.press("Escape");
			expect(await dock.getByTestId("ai-dock-info").count()).toBe(0);
			expect(await panel.isVisible()).toBe(true);
			expect(await panel.innerText()).toContain("나레이션 만들기");
			expect(await panel.innerText()).toContain(first.model);
			// the dock's prompt (홈 also has its hero prompt for a new video, #2091)
			const prompt = dock.getByRole("textbox", { name: "프롬프트" });
			expect(await prompt.isEditable()).toBe(false);
			expect(requests).toEqual([]);

			await panel
				.getByRole("button", { name: "1회 승인", exact: true })
				.click();
			await panel.getByText(second.model, { exact: true }).waitFor();
			expect(await panel.innerText()).toContain("영상 만들기");
			await panel.getByText("제공자 fixture-paid").waitFor();
			await panel.getByText("예상 비용 USD 1.5").waitFor();
			await panel.getByText("1회 비용 한도 USD 2").waitFor();
			delete second.estimated_usd;
			await panel.getByText("예상 비용 알 수 없음").waitFor();
			expect(requests).toEqual([
				{
					path: `/api/projects/${projectId}/agent/approval`,
					method: "POST",
					payload: { id: first.id, approved: true },
				},
			]);
			// an answer that did not go through says why, and can be given again (#2224)
			failing = true;
			await panel.getByRole("button", { name: "거절", exact: true }).click();
			await panel.getByText("기록을 쓰지 못했습니다").waitFor();
			failing = false;
			await panel.getByRole("button", { name: "거절", exact: true }).click();
			await panel.getByText("이 승인 요청은 이미 끝났습니다.").waitFor();
			expect(requests).toEqual([
				{
					path: `/api/projects/${projectId}/agent/approval`,
					method: "POST",
					payload: { id: first.id, approved: true },
				},
				{
					path: `/api/projects/${projectId}/agent/approval`,
					method: "POST",
					payload: { id: second.id, approved: false },
				},
			]);
			expect(
				await panel.getByRole("button", { name: "1회 승인" }).count(),
			).toBe(0);
			// a paid card takes the place of a permission request: what is pressed again right away does not pay (#2572)
			await page.unroute("**/api/projects/*/agent/approval");
			const answers: unknown[] = [];
			let next: PiProductionApproval | undefined;
			await page.route("**/api/projects/*/agent/approval", async (route) => {
				const answer = route.request().postDataJSON();
				answers.push(answer);
				if (next) state.pending_approval = next;
				else if (answer.approved === false) delete state.pending_approval;
				next = undefined;
				await route.fulfill({ json: { ok: true, agent: state } });
			});
			for (const again of ["click", "Enter"] as const) {
				const request: PiPermissionRequest = {
					id: crypto.randomUUID(),
					kind: "command",
					why: "outside_sandbox",
					command: { text: "echo a" },
					folder: { text: "/videos/example" },
					answers: ["once", "decline"],
				};
				const paid = { ...second, id: crypto.randomUUID() };
				answers.length = 0;
				next = paid;
				state.pending_approval = request;
				const allow = page
					.getByTestId("pi-permission-request")
					.getByRole("button", { name: "이번만 실행" });
				await until(() => allow.isEnabled(), "the card to take an answer");
				// the earliest a second press can arrive: as the paid card enters the page
				await page.evaluate((press) => {
					const watch = new MutationObserver(() => {
						const button = document.querySelector<HTMLButtonElement>(
							'[data-testid="pi-production-approval"] button',
						);
						if (!button) return;
						watch.disconnect();
						if (press === "click") button.click();
						else button.focus();
					});
					watch.observe(document.body, { childList: true, subtree: true });
				}, again);
				await allow.click();
				await panel.waitFor();
				if (again === "Enter") await page.keyboard.press("Enter");
				await Bun.sleep(700);
				expect([again, answers]).toEqual([
					again,
					[{ id: request.id, decision: "once" }],
				]);
				// a person who has read it is not held up
				await panel.getByRole("button", { name: "거절", exact: true }).click();
				await panel.waitFor({ state: "hidden" });
				expect(answers.at(-1)).toEqual({ id: paid.id, approved: false });
			}
			state.running = false;
			await panel.waitFor({ state: "hidden" });
			await until(
				() => prompt.isEditable(),
				"the composer to unlock when the request ends",
			);
			const stalePath = `/api/projects/${projectId}/agent/approval`;
			expect(browser.errors).toContain(`http 409: ${stalePath}`);
			expect(
				browser.errors.filter(
					(error) =>
						![
							`http 409: ${stalePath}`,
							`http 500: ${stalePath}`,
							`console: Failed to load resource: the server responded with a status of 409 (Conflict) at ${stalePath}`,
							`console: Failed to load resource: the server responded with a status of 500 (Internal Server Error) at ${stalePath}`,
						].includes(error),
				),
			).toEqual([]);
		} finally {
			await browser?.close();
			await daemon?.stop();
			rmSync(root, { recursive: true, force: true });
		}
	},
	45_000,
);
