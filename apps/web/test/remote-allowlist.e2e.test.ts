// The Tailscale address (원격 모드, #1637) after #2093: the page opens without a start key, lists the projects, opens one,
// draws its media, follows an edit made on the Mac, and nothing it asks for on the way is refused by the remote list
// (apps/server/src/remote-access.ts). A phone has the home with the prompt (#2520) and opens a video on its AI conversation
// with no direct editing, as a QR phone does (#2091, #2249); a narrow window of a computer keeps the editor and its core
// edits. The page cannot tell a tailnet from the public internet, so it asks the daemon whether this device may use the
// AI 작업실 (#2155): a request without the identity header Tailscale Serve adds for a tailnet user gets a notice and the
// dock asks for nothing (#2135). The second test is that user, on a device of the Mac's own login: the dock is open from
// the first visit (#2249), a notice while the person has the device off in Fishcut on the Mac, lists conversations, sends
// a prompt, approves a paid generation, attaches a photo and starts a new conversation with every request answered by the
// daemon's real remote list (only Pi itself and Tailscale are faked), and it goes away again when the person turns the
// device off. The daemon and the way to it are remote-setup.ts; what a phone does on its home is phone-home.e2e.test.ts.
import { expect, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	PiAgentState,
	PiConversationSummary,
	PiProductionApproval,
} from "@fishcut/core/agent";
import type { BrowserContext, Page } from "playwright";
import { writeSyntheticDataset } from "../../../packages/core/test/fixtures/reference-dataset.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { PiAgentHost } from "../../server/src/pi-agent.ts";
import { PiProductionApprovals } from "../../server/src/pi-production-approval.ts";
import { remoteRoute } from "../../server/src/remote-access.ts";
import {
	DEVICE,
	DEVICE_ADDRESS,
	remoteSetup,
	TAILNET,
	watchRefused,
} from "./remote-setup.ts";

/** A screenshot into FISHCUT_E2E_OUT when the run names one (the scenario tests do the same); otherwise nothing. */
async function shot(page: Page, name: string) {
	const out = process.env.FISHCUT_E2E_OUT;
	if (!out) return;
	mkdirSync(out, { recursive: true });
	await page.screenshot({ path: join(out, `${name}.png`) });
}
// a 1x1 PNG
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbY98AAAAASUVORK5CYII=",
	"base64",
);

browserTest(
	"the remote address: a phone opens a video on its conversation, a narrow window edits it, nothing is refused",
	async () => {
		const { doc, origin, daemon, browser, close } = await remoteSetup();
		const refused: string[] = [];
		try {
			// what the page asks of the AI 작업실 (the status question is not one of them)
			const aiAsked: string[] = [];
			const watch = (context: BrowserContext) => {
				watchRefused(context, refused);
				context.on("request", (r) => {
					const { pathname } = new URL(r.url());
					if (pathname.includes("/agent") || pathname.endsWith("/import"))
						aiAsked.push(`${r.method()} ${pathname}`);
				});
			};
			const drawn = (page: Page) =>
				page.waitForFunction(
					() =>
						Number(
							document.querySelector<HTMLElement>(
								'[data-testid="preview-canvas"]',
							)?.dataset.drawn,
						) > 0,
				);
			const project = daemon.projects.get(doc.id);
			const deleteOnMac = () =>
				project.apply({
					commands: [
						{ type: "segment.delete", params: { segment_id: "seg-clip" } },
					],
					actor: "ai",
					label: "맥에서 삭제",
				});

			// a phone: the video opens on the page a QR phone has, with no timeline and no edit button
			const phoneContext = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				hasTouch: true,
				isMobile: true,
			});
			watch(phoneContext);
			const phone = await phoneContext.newPage();
			phone.setDefaultTimeout(15_000);
			await phone.goto(`${origin}/`);
			// the home: without the identity header the prompt's place says why there is none, and the videos open all the same
			const home = phone.getByTestId("phone-home");
			const unavailable = "이 주소에서는 AI 작업실을 쓸 수 없습니다";
			await home.getByText(unavailable).waitFor();
			expect(await phone.getByRole("textbox").count()).toBe(0);
			const card = home
				.getByTestId("continue-row")
				.locator("button[data-project-id]", { hasText: doc.name });
			await card.click();
			const phonePage = phone.getByTestId("mobile-project");
			await phonePage.waitFor();
			await drawn(phone);
			const noEditing = async (when: string) => {
				for (const id of ["editor", "timeline", "mobile-delete", "undo"])
					expect(await phone.getByTestId(id).count(), `${id} ${when}`).toBe(0);
				expect(await phone.locator(".canvas-overlay").count(), when).toBe(0);
			};
			await noEditing("held upright");
			// the time, the line and 전체 화면 are one row under the picture, on the screen of a small phone too
			for (const width of [320, 390]) {
				await phone.setViewportSize({ width, height: 844 });
				const time = await phone.getByTestId("timecode").boundingBox();
				const line = await phone.getByTestId("phone-seek").boundingBox();
				const full = await phone
					.getByTestId("preview-fullscreen")
					.boundingBox();
				if (!time || !line || !full)
					throw new Error("the phone has no line under its picture");
				expect(full.x + full.width, `${width}`).toBeLessThanOrEqual(width);
				expect(line.x + line.width, `${width}`).toBeLessThanOrEqual(full.x);
				expect(
					Math.abs(full.y + full.height / 2 - (time.y + time.height / 2)),
					`one row at ${width}`,
				).toBeLessThan(2);
				// a finger has 44px for the line: the rest of it reaches over the picture, not over what is below
				expect(line.height, `${width}`).toBeGreaterThanOrEqual(44);
				expect(
					Math.abs(line.y + line.height - (full.y + full.height)),
					`${width}`,
				).toBeLessThan(2);
			}
			// the conversation's place says why there is none: in the page, not a drawer over it
			await phonePage
				.getByTestId("ai-dock-locked")
				.getByText(unavailable)
				.waitFor();
			expect(await phone.locator("dialog[open]").count()).toBe(0);
			// an edit on the Mac reaches the phone through the project's event stream
			const shownPlan = () =>
				phone.getByTestId("preview-canvas").getAttribute("data-plan-hash");
			const before = await shownPlan();
			deleteOnMac();
			await until(
				async () => (await shownPlan()) !== before,
				"the Mac's edit on the phone's preview",
			);
			project.undo();
			await until(
				async () => (await shownPlan()) === before,
				"the Mac's undo on the phone's preview",
			);
			// turning the phone keeps the page, although the window is now wider than the editor's narrow layout
			await phone.setViewportSize({ width: 844, height: 390 });
			await phonePage.waitFor();
			await noEditing("on its side");
			await phone.reload();
			await phonePage.waitFor();
			await noEditing("loaded on its side");
			await phone.setViewportSize({ width: 390, height: 844 });
			await phone.getByTestId("back-to-projects").click();
			// the browser's own history: the entry the person opened the address with
			await home.waitFor();
			expect(new URL(phone.url()).hash).toBe("");
			// the other pages of a phone the Mac cannot name: every one opens, 지표 with the reason in the numbers' place,
			// and the sidebar does not offer it
			await home.getByRole("button", { name: "모두 보기" }).click();
			await phone
				.getByTestId("projects-page")
				.locator("button[data-project-id]", { hasText: doc.name })
				.waitFor();
			await phone.getByRole("button", { name: "뒤로" }).click();
			await phone.getByTestId("phone-sidebar").click();
			const sidebar = phone.getByTestId("phone-drawer");
			expect(await sidebar.getByRole("button", { name: "지표" }).count()).toBe(
				0,
			);
			await sidebar.getByRole("button", { name: "레퍼런스 찾기" }).click();
			await phone.getByTestId("discovery-page").waitFor();
			await phone.getByTestId("discovery-read-only").waitFor();
			await phone.goto(`${origin}/#/metrics`);
			await phone.getByTestId("metrics-page").getByText(unavailable).waitFor();
			await phone.waitForLoadState("networkidle");
			expect(aiAsked).toEqual([]);
			expect(refused).toEqual([]);

			// a computer's narrow window on the same address: the editor, with its core edits
			const narrowContext = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
			});
			watch(narrowContext);
			const narrow = await narrowContext.newPage();
			narrow.setDefaultTimeout(15_000);
			await narrow.goto(`${origin}/#/p/${doc.id}`);
			await drawn(narrow);
			expect(await narrow.getByTestId("mobile-project").count()).toBe(0);
			const clip = narrow.locator('button.tl-seg[data-segment-id="seg-clip"]');
			await clip.click();
			await narrow.getByTestId("mobile-delete").click();
			await clip.waitFor({ state: "detached" });
			await narrow.getByTestId("undo").click();
			await clip.waitFor();
			deleteOnMac();
			await clip.waitFor({ state: "detached" });
			project.undo();
			await clip.waitFor();
			expect(refused).toEqual([]);

			// at desktop width the editor opens the AI 작업실 beside the properties. The page cannot tell a tailnet
			// from the public internet, so it offers it; without the identity header the daemon refuses what it asks
			// (a Funnel request has none), and the dock says so instead of staying empty
			await narrow.setViewportSize({ width: 1280, height: 800 });
			await narrow.reload();
			await narrow.getByTestId("editor").waitFor();
			await clip.waitFor();
			// no identity header: the daemon says so, the dock is a notice, and nothing of the AI 작업실 is asked
			const notice = narrow.getByTestId("ai-dock-locked");
			await notice.waitFor();
			await notice
				.getByText("이 주소에서는 AI 작업실을 쓸 수 없습니다")
				.waitFor();
			expect(await narrow.getByTestId("ai-dock").count()).toBe(0);
			expect(aiAsked).toEqual([]);
			expect(refused).toEqual([]);
			// the start window and the video wall at both widths ask for nothing outside the list either
			for (const width of [1280, 390]) {
				await narrow.setViewportSize({ width, height: 844 });
				for (const hash of ["#/", "#/videos", "#/?settings=phone"]) {
					await narrow.goto(`${origin}/${hash}`);
					await narrow.waitForLoadState("networkidle");
				}
			}
			expect(aiAsked).toEqual([]);
			expect(refused).toEqual([]);
		} finally {
			await close();
		}
	},
	120_000,
);

browserTest(
	"a tailnet user's AI 작업실 on the remote address: conversations, prompt, approval, attachment, nothing refused",
	async () => {
		const { doc, origin, daemon, browser, close } = await remoteSetup();
		const restores: (() => void)[] = [];
		const refused: string[] = [];
		const asked: string[] = [];
		try {
			// Pi itself is not under test (no credentials, no model call). The host and the approval line answer from one
			// fake conversation; everything between the page and them is the daemon's real routing
			const model = { id: "fake/review", label: "Fake review" };
			const conversation = "0b9d7c1e-3f2a-4c5d-8e6f-7a8b9c0d1e2f";
			const state: PiAgentState = {
				messages: [],
				running: false,
				models: [model],
				model: model.id,
				error: null,
			};
			let approval: PiProductionApproval | undefined;
			const approved: { id: string; approved: boolean }[] = [];
			const prompts: string[] = [];
			const fake = <K extends keyof PiAgentHost>(name: K, value: unknown) => {
				const spy = spyOn(PiAgentHost.prototype, name);
				(
					spy as unknown as { mockImplementation(f: unknown): void }
				).mockImplementation(value as never);
				restores.push(() => spy.mockRestore());
			};
			const summary = (): PiConversationSummary => ({
				id: "default",
				project_id: doc.id,
				title: "첫 대화",
				updated_at: new Date().toISOString(),
			});
			fake("catalog", async () => ({
				models: [model],
				model: model.id,
				default_model: null,
			}));
			fake("conversations", async () => [summary()]);
			fake("newConversation", async () => ({
				...state,
				messages: [],
				conversation_id: conversation,
			}));
			fake("state", async () => state);
			fake("ownsTurn", () => true);
			fake("isRunning", () => state.running);
			fake("cancel", async () => state);
			fake("prompt", async (_id: string, input: { text: string }) => {
				prompts.push(input.text);
				state.messages.push({ role: "user", text: input.text });
				// the answer waits for a person's approval of a paid generation
				state.running = true;
				approval = {
					id: crypto.randomUUID(),
					model: "fixture/voice",
					operation: "speech.synthesize",
				};
				return state;
			});
			const pending = spyOn(PiProductionApprovals.prototype, "pending");
			pending.mockImplementation(() => approval);
			restores.push(() => pending.mockRestore());
			const resolve = spyOn(PiProductionApprovals.prototype, "resolve");
			resolve.mockImplementation((_project, id, yes) => {
				if (id !== approval?.id) return false;
				approved.push({ id, approved: yes });
				approval = undefined;
				state.running = false;
				state.messages.push({
					role: "assistant",
					text: "나레이션을 만들었어요.",
				});
				return true;
			});
			restores.push(() => resolve.mockRestore());

			const watch = (context: BrowserContext) => {
				watchRefused(context, refused);
				context.on("request", (r) => {
					const { pathname } = new URL(r.url());
					if (pathname.startsWith("/api/") && r.method() !== "GET")
						asked.push(`${r.method()} ${pathname}`);
					else if (pathname.startsWith("/api/agent/"))
						asked.push(`${r.method()} ${pathname}`);
				});
			};
			const context = await browser.browser.newContext({
				viewport: { width: 1280, height: 800 },
				extraHTTPHeaders: TAILNET,
			});
			watch(context);
			const page = await context.newPage();
			page.setDefaultTimeout(15_000);
			const base = `/api/projects/${doc.id}`;

			// the device reaches the address for the first time: the Mac lists it with the AI 작업실 on, and the dock opens
			const aiAsked = () =>
				asked.filter((r) => r.includes("/agent") || r.includes("/import"));
			await page.goto(`${origin}/#/videos`);
			await page.getByTestId("ai-dock").waitFor();
			expect(
				daemon.tailnetDevices.list().map((d) => [d.id, d.ai_enabled]),
			).toEqual([[DEVICE.id, true]]);
			// the person turned it off in Fishcut on the Mac (this process is the daemon, not a page on the remote
			// address): a page that opens now has a notice that says what to do on the Mac, and asks the AI 작업실 nothing
			daemon.tailnetDevices.setAi(DEVICE.id, false);
			await page.goto("about:blank");
			asked.length = 0;
			await page.goto(`${origin}/#/videos`);
			const locked = page.getByTestId("ai-dock-locked");
			await locked.waitFor();
			await locked
				.getByText("이 기기에서는 AI 작업실이 꺼져 있습니다")
				.waitFor();
			await locked.getByText(DEVICE.name, { exact: false }).waitFor();
			expect(await page.getByTestId("ai-dock").count()).toBe(0);
			expect(aiAsked()).toEqual([]);
			// the person turns it on again; the page asks again when its window is looked at again, and the dock opens
			daemon.tailnetDevices.setAi(DEVICE.id, true);
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));

			// the start window: no start prompt (a new project is refused here), the dock waits for a video to be chosen
			const panel = page.getByTestId("ai-dock");
			await panel.waitFor();
			expect(await page.getByTestId("ai-hero").count()).toBe(0);
			expect(
				await panel.getByRole("textbox", { name: "프롬프트" }).count(),
			).toBe(0);
			expect(
				await panel.getByRole("button", { name: "AI 모델 설정" }).count(),
			).toBe(0);
			await panel.getByRole("button", { name: "대화 기록" }).click();
			await panel
				.getByTestId("agent-conversation-history")
				.getByText("첫 대화")
				.waitFor();
			await page.goto(`${origin}/#/`);
			expect(await page.getByTestId("ai-hero").count()).toBe(0);
			await page.getByTestId("ai-dock").waitFor();

			// 영상 분석 (#2542): this address makes no project, so it starts no analysis; one the Mac made goes on here
			await page.route("**/api/projects", (route) =>
				route.fulfill({
					json: {
						ok: true,
						projects: [
							{
								...(daemon.projects.get(doc.id).listSummary() as object),
								analysis: {
									url: "https://www.instagram.com/reel/SYNTHETIC01/",
									video_id: "instagram:SYNTHETIC01",
									reference_id: null,
									skill: "example-template",
								},
							},
						],
					},
				}),
			);
			await page.goto(`${origin}/#/analysis`);
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			await page
				.getByTestId("analysis-state")
				.getByText("이 주소에서는 아직 새 분석을 시작할 수 없습니다.")
				.waitFor();
			expect(await page.getByRole("textbox").count()).toBe(0);
			expect(await page.getByTestId("analysis-new").count()).toBe(0);
			await page.locator(`a[data-analysis="${doc.id}"]`).click();
			const analysis = page.getByTestId("ai-view");
			await analysis
				.getByRole("textbox", { name: "링크 또는 메시지" })
				.waitFor();
			await page.getByTestId("analysis-template").waitFor();
			expect(await page.getByTestId("analysis-use-template").count()).toBe(0);
			await page.getByRole("button", { name: "분석한 영상" }).click();
			await page.getByTestId("analysis-state").waitFor();
			await page.unroute("**/api/projects");

			// the editor: the dock reads the conversation, sends a prompt and shows the approval it waits for
			await page.goto(`${origin}/#/p/${doc.id}`);
			await page.getByTestId("editor").waitFor();
			const dock = page.getByTestId("ai-dock");
			await dock.waitFor();
			expect(
				await dock.getByRole("button", { name: "AI 모델 설정" }).count(),
			).toBe(0);
			const field = dock.getByRole("textbox", { name: "프롬프트" });
			await dock.getByRole("combobox", { name: "모델" }).waitFor();
			// the permission mode is set only on the Mac (#2572)
			expect(await dock.getByTestId("ai-permission-mode").count()).toBe(0);

			// a photo: the bytes go up through the checked upload, then the page adds the asset with `apply`
			await dock.getByLabel("사진 또는 영상 첨부").setInputFiles({
				name: "photo.png",
				mimeType: "image/png",
				buffer: PNG,
			});
			await until(
				async () => (await field.inputValue()).includes("첨부: photo.png"),
				"the attachment line in the prompt",
			);
			const added = daemon.projects
				.get(doc.id)
				.doc.assets.filter((a) => a.name === "photo.png");
			expect(added.map((a) => a.kind)).toEqual(["image"]);

			await field.fill(
				`${await field.inputValue()}\n이 사진으로 나레이션을 만들어 줘`,
			);
			await field.press("Enter");
			const approvalPanel = page.getByTestId("pi-production-approval");
			await approvalPanel.waitFor();
			expect(prompts.length).toBe(1);
			expect(prompts[0]).toContain("첨부: photo.png");
			await approvalPanel
				.getByRole("button", { name: "1회 승인", exact: true })
				.click();
			await dock.getByText("나레이션을 만들었어요.").waitFor();
			expect(approved.map((a) => a.approved)).toEqual([true]);
			await approvalPanel.waitFor({ state: "detached" });

			// a new conversation of this video
			await dock.getByRole("button", { name: "새 대화" }).click();
			await until(
				async () => asked.includes(`POST ${base}/agent/conversations`),
				"the new conversation request",
			);

			// the same user on a phone (390 wide, touch): the video's page is the conversation itself (#2249), with nothing
			// to open first, and it attaches, sends and approves the same way
			state.messages.length = 0;
			state.running = false;
			approval = undefined;
			prompts.length = 0;
			approved.length = 0;
			const phoneContext = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				hasTouch: true,
				isMobile: true,
				extraHTTPHeaders: TAILNET,
			});
			watch(phoneContext);
			const phone = await phoneContext.newPage();
			phone.setDefaultTimeout(15_000);
			await phone.goto(`${origin}/#/p/${doc.id}`);
			const phonePage = phone.getByTestId("mobile-project");
			await phonePage.waitFor();
			const talk = phonePage.getByTestId("ai-dock");
			await talk.waitFor();
			expect(await phone.getByTestId("timeline").count()).toBe(0);
			expect(await phone.getByTestId("ai-dock-toggle").count()).toBe(0);
			expect(await phone.locator("dialog[open]").count()).toBe(0);
			// what goes with a prompt is in one sheet: a file, and the model, without the Mac's 모델 설정
			await talk.getByRole("button", { name: "더 넣기" }).click();
			const more = phone.getByTestId("phone-add");
			await more.getByRole("combobox", { name: "모델" }).waitFor();
			expect(
				await phone.getByRole("button", { name: "AI 모델 설정" }).count(),
			).toBe(0);
			expect(await phone.getByTestId("ai-permission-mode").count()).toBe(0);
			const phoneField = talk.getByRole("textbox", { name: "프롬프트" });
			await more.getByLabel("사진 또는 영상 첨부").setInputFiles({
				name: "phone.png",
				mimeType: "image/png",
				buffer: PNG,
			});
			// a phone keeps it beside the words, and it goes with them (#2718)
			await talk.getByRole("button", { name: "phone.png 빼기" }).waitFor();
			const photos = () =>
				daemon.projects
					.get(doc.id)
					.doc.assets.filter((a) => a.name === "phone.png");
			expect(photos()).toEqual([]);
			await phoneField.fill("폰에서 보내는 요청");
			await phoneField.press("Enter");
			const phoneApproval = phone.getByTestId("pi-production-approval");
			await phoneApproval.waitFor();
			await browser.shot("phone-ai-dock.png", phone);
			await shot(phone, "tailnet-phone-project");
			await phoneApproval
				.getByRole("button", { name: "1회 승인", exact: true })
				.tap();
			await talk.getByText("나레이션을 만들었어요.").waitFor();
			expect(photos().map((a) => a.kind)).toEqual(["image"]);
			expect(prompts).toEqual([
				`폰에서 보내는 요청\n첨부: phone.png (에셋 ID: ${photos()[0]?.id})`,
			]);
			expect(approved.map((a) => a.approved)).toEqual([true]);

			// the dock asked for every kind of AI 작업실 request, and the daemon refused none of them
			for (const request of [
				`POST ${base}/agent/prompt`,
				`POST ${base}/agent/approval`,
				`POST ${base}/import`,
				`POST ${base}/agent/conversations`,
			])
				expect(asked).toContain(request);
			expect(refused).toEqual([]);
			// and each one is a row of the remote list for a tailnet request, the AI rows only for a tailnet request
			for (const request of asked) {
				const [method = "", path = ""] = request.split(" ");
				expect(remoteRoute(method, path, true), request).toBeDefined();
				expect(remoteRoute(method, path, false) === undefined, request).toBe(
					path.includes("/agent") || path.endsWith("/import"),
				);
			}

			// the Mac's own window lists the device and turns it off; the dock goes away from the page, and what it
			// would ask is refused. Chromium here is the Mac (the loopback port, no remote Host and no proxy header)
			const mac = await (
				await browser.browser.newContext({
					viewport: { width: 1280, height: 800 },
				})
			).newPage();
			mac.setDefaultTimeout(15_000);
			await mac.goto(daemon.launchUrl);
			await mac.goto(`${daemon.url}/#/?settings=phone`);
			const card = mac.getByTestId("tailnet-devices");
			const row = card.getByTestId("tailnet-device");
			await row.getByText(DEVICE.name).waitFor();
			const switchOf = card.getByRole("switch", {
				name: `${DEVICE.name} AI 작업실 허용`,
			});
			expect(await switchOf.isChecked()).toBe(true);
			// a switch the page sets after the daemon answered: a click, not Playwright's check()
			await switchOf.click();
			await until(
				async () => !daemon.tailnetDevices.aiEnabled(DEVICE.id),
				"the daemon turned the device off",
			);
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			await page.getByTestId("ai-dock-locked").waitFor();
			expect(await page.getByTestId("ai-dock").count()).toBe(0);
			// on the phone the notice takes the conversation's place in the page
			await phone.evaluate(() => window.dispatchEvent(new Event("focus")));
			await phonePage
				.getByTestId("ai-dock-locked")
				.getByText("이 기기에서는 AI 작업실이 꺼져 있습니다")
				.waitFor();
			expect(await phone.locator("dialog[open]").count()).toBe(0);
			await shot(phone, "tailnet-phone-off");
			const refusedPrompt = await page.evaluate(
				async ([path]) =>
					(
						await fetch(path ?? "", {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ text: "다시 보내기" }),
						})
					).status,
				[`${base}/agent/prompt`],
			);
			expect(refusedPrompt).toBe(403);
			await switchOf.click();
			await until(
				async () => daemon.tailnetDevices.aiEnabled(DEVICE.id),
				"the daemon turned the device on",
			);
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			await page.getByTestId("ai-dock").waitFor();
		} finally {
			for (const restore of restores.reverse()) restore();
			await close();
		}
	},
	120_000,
);

browserTest(
	"the 레퍼런스 찾기 screen on the remote address only looks: every list reads, no write control, nothing refused",
	async () => {
		const { doc, origin, daemon, browser, close } = await remoteSetup();
		const refused: string[] = [];
		const asked: string[] = [];
		try {
			// seeded the way the CLI and the window would: made-up links, a generated picture, the project's own clip
			const service = daemon.referenceDiscovery;
			const dir = mkdtempSync("/tmp/fishcut-remote-pic.");
			const cover = join(dir, "cover.png");
			writeFileSync(cover, PNG);
			const title = (url: string, name: string) =>
				service.import({ url, title: name });
			title("https://www.instagram.com/reel/FixtureOne1/", "임시 링크");
			service.import({
				url: "https://www.instagram.com/reel/FixtureTwo2/",
				title: "임시 링크, 그림 파일 있음",
				thumbnail: cover,
			});
			const video = "https://www.youtube.com/shorts/aaaaaaaaaaa";
			title(video, "임시 링크, 받은 영상 있음");
			const saved = title(
				"https://www.tiktok.com/@fixture/video/7000000000000000001",
				"저장한 링크",
			);
			service.save(saved.id, { user_notes: "내 메모는 읽을 수 있다" });
			await service.follow.follow({ url: "https://www.tiktok.com/@fixture" });
			const project = daemon.projects.get(doc.id);
			const clip = project.doc.assets.find((a) => a.id === "clip");
			if (!clip?.source) throw new Error("the fixture has a clip");
			const applied = project.apply({
				commands: [
					{
						type: "asset.add",
						params: {
							source: {
								root: clip.source.root,
								path: clip.source.path,
								sha256: clip.source.sha256,
							},
							id: "ref-video",
							kind: "reference",
							name: "ref.mp4",
							props: {
								duration_us: 2_000_000,
								width: 540,
								height: 960,
								has_audio: false,
								source_url: video,
							},
						},
					},
				],
				actor: "system",
				label: "레퍼런스 넣기",
			});
			expect(applied.ok).toBe(true);
			service.linkProject(project.dir, project.doc);
			// a reference dataset installed on the Mac (#2215): the remote address never lists it, so no tab shows
			await service.datasets.install({
				path: writeSyntheticDataset(join(dir, "dataset")),
			});

			const context = await browser.browser.newContext({
				viewport: { width: 1280, height: 900 },
				locale: "ko-KR",
			});
			watchRefused(context, refused);
			context.on("request", (r) => {
				const { pathname } = new URL(r.url());
				if (pathname.startsWith("/api/") && r.method() !== "GET")
					asked.push(`${r.method()} ${pathname}`);
				if (pathname.endsWith("/thumbnail")) asked.push(`GET ${pathname}`);
			});
			const page = await context.newPage();
			page.setDefaultTimeout(15_000);
			await page.goto(`${origin}/#/references`);
			await page.getByTestId("discovery-page").waitFor();
			await page.getByTestId("discovery-read-only").waitFor();
			const tab = (id: string) => page.getByTestId(`discovery-tab-${id}`);
			await until(
				async () =>
					(await tab("found").textContent()) === "찾은 후보 3" &&
					(await tab("saved").textContent()) === "저장한 후보 1" &&
					(await tab("accounts").textContent()) === "팔로우 계정 1",
				"the three lists, read from the remote address",
			);

			// nothing that writes: no search, no link import, no key button, no follow form
			for (const label of [
				"레퍼런스 검색어",
				"가져올 영상 링크",
				"팔로우할 계정 링크",
			])
				expect(await page.getByLabel(label).count()).toBe(0);
			expect(await page.getByTestId("discovery-key-setting").count()).toBe(0);

			// 찾은 후보: the downloaded reference's own frame is the card's picture (its media route is on the list);
			// the picture file the daemon keeps is not (only an allowed device reads it, #2936), so that card says it has none
			await tab("found").click();
			const card = (name: string) =>
				page.locator(".discovery-card").filter({ hasText: name });
			expect(await page.locator(".discovery-card").count()).toBe(3);
			const frame = card("받은 영상 있음").locator('[data-picture="video"]');
			await frame.waitFor();
			await until(
				async () =>
					(await frame.evaluate((el: HTMLVideoElement) => el.videoWidth)) > 0,
				"the reference's first frame was decoded over the remote address",
			);
			expect(
				await card("그림 파일 있음").getByText("미리보기 없음").count(),
			).toBe(1);

			// a card opens its detail, which reads: no save, no connect, no download, the notes only as text
			await card("임시 링크, 받은").first().click();
			await page.getByLabel("후보 상세").waitFor();
			for (const id of [
				"discovery-save",
				"discovery-memo-save",
				"discovery-take",
			])
				expect(await page.getByTestId(id).count()).toBe(0);
			expect(await page.getByLabel("가져갈 프로젝트").count()).toBe(0);
			expect(await page.getByLabel("후보 메모").count()).toBe(0);
			await shot(page, "remote-references-found");
			await page.getByRole("button", { name: "상세 닫기" }).click();

			await tab("saved").click();
			await card("저장한 링크").click();
			await page.getByTestId("discovery-user-notes").waitFor();
			expect(
				await page.getByTestId("discovery-user-notes").textContent(),
			).toContain("내 메모는 읽을 수 있다");
			await shot(page, "remote-references-saved");

			// the followed account: its row and its profile link, no form, no refresh, no unfollow
			await tab("accounts").click();
			await page.getByTestId("follow-accounts").waitFor();
			expect(
				await page.locator('[data-testid^="follow-account-"]').count(),
			).toBe(1);
			expect(await page.locator('[data-testid^="follow-open-"]').count()).toBe(
				1,
			);
			for (const id of ["follow-link", "follow-add"])
				expect(await page.getByTestId(id).count()).toBe(0);
			for (const prefix of ["follow-refresh-", "follow-remove-"])
				expect(await page.locator(`[data-testid^="${prefix}"]`).count()).toBe(
					0,
				);
			await shot(page, "remote-references-accounts");

			// a narrow window too
			await page.setViewportSize({ width: 390, height: 844 });
			await page.getByTestId("discovery-read-only").waitFor();
			await shot(page, "remote-references-narrow");

			expect(refused).toEqual([]);
			expect(asked).toEqual([]);

			// the dataset tab is not there and the page never asked for the datasets; the daemon also refuses them
			// to a remote address (list, rows, install, remove), not only the page leaving them out
			expect(await tab("datasets").count()).toBe(0);
			expect(remoteRoute("GET", "/api/discover/datasets")).toBeUndefined();
			const datasetStatuses = await page.evaluate(async () => {
				const out: Record<string, { status: number; code: unknown }> = {};
				const calls: [string, string, string][] = [
					["list", "GET", "/api/discover/datasets"],
					["rows", "GET", "/api/discover/datasets/fixture-set-a/rows"],
					["install", "POST", "/api/discover/datasets"],
					["remove", "POST", "/api/discover/datasets/fixture-set-a/remove"],
				];
				for (const [name, method, path] of calls) {
					const res = await fetch(path, {
						method,
						headers: { "content-type": "application/json" },
						body: method === "POST" ? "{}" : undefined,
					});
					const body = (await res.json().catch(() => ({}))) as {
						error?: { code?: unknown };
					};
					out[name] = { status: res.status, code: body.error?.code };
				}
				return out;
			});
			for (const name of ["list", "rows", "install", "remove"]) {
				expect(datasetStatuses[name]?.status).toBe(403);
				expect(datasetStatuses[name]?.code).toBe("remote_route_forbidden");
			}
			expect(refused).toHaveLength(4);
			// the refusal did not touch the data: the Mac's list still has it
			expect(service.datasets.list().map((d) => d.id)).toEqual([
				"fixture-set-a",
			]);
			rmSync(dir, { recursive: true, force: true });
		} finally {
			await close();
		}
	},
	120_000,
);

browserTest(
	"a phone that only opens the address is on the Mac's list with the AI 작업실 on, and only reads until a word is sent",
	async () => {
		const { origin, daemon, browser, close } = await remoteSetup();
		try {
			const context = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				hasTouch: true,
				isMobile: true,
				extraHTTPHeaders: TAILNET,
			});
			const asked: string[] = [];
			context.on("request", (r) => {
				const { pathname } = new URL(r.url());
				if (pathname.includes("/agent") || pathname.endsWith("/import"))
					asked.push(`${r.method()} ${pathname}`);
			});
			const phone = await context.newPage();
			phone.setDefaultTimeout(15_000);
			await phone.goto(`${origin}/`);
			await until(
				async () => daemon.tailnetDevices.list().length === 1,
				"the device is on the Mac's list",
			);
			expect(
				daemon.tailnetDevices.list().map((d) => [d.id, d.name, d.ai_enabled]),
			).toEqual([[DEVICE.id, DEVICE.name, true]]);
			// the home shows what Pi does in each video (#2520): it reads that and the models, and starts nothing
			await phone.getByRole("textbox", { name: "프롬프트" }).waitFor();
			await phone.waitForLoadState("networkidle");
			expect([...new Set(asked)].sort()).toEqual([
				"GET /api/agent/activity",
				"GET /api/agent/conversations",
				"GET /api/agent/models",
			]);
			// a request whose header says another login than its address does is not listed
			const other = await browser.browser.newContext({
				viewport: { width: 390, height: 844 },
				extraHTTPHeaders: {
					"Tailscale-User-Login": "guest@example.com",
					"X-Forwarded-For": DEVICE_ADDRESS,
				},
			});
			const guest = await other.newPage();
			await guest.goto(`${origin}/#/videos`);
			await guest.waitForLoadState("networkidle");
			expect(daemon.tailnetDevices.list().length).toBe(1);
		} finally {
			await close();
		}
	},
	120_000,
);
