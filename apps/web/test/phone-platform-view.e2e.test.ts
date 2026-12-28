// proof: heavy browser
// 플랫폼 화면 (#2283): a phone's full-screen preview as TikTok, Reels and Shorts show the video. Run twice, because a phone
// goes full screen in two ways: iPhone Safari has no full screen for a page (the viewport layer), Android Chrome has.
import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serializeDocument } from "@fishcut/core/document";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import { safeZoneInsets } from "@fishcut/core/templates/safe-zones";
import type { Locator, Page } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { writeFixtureProject } from "./fixture-project.ts";

/** A model whose answer stops in the middle until `finish` is called, so the test moves the conversation meanwhile. */
function pausingModel(first: string, rest: string) {
	let requests = 0;
	let finish = () => {};
	const gate = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		idleTimeout: 0,
		fetch(req) {
			if (new URL(req.url).pathname !== "/v1/chat/completions")
				return new Response(null, { status: 404 });
			requests++;
			const chunk = (delta: object, reason: string | null) =>
				`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "phone", choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
			const text = new TextEncoder();
			return new Response(
				new ReadableStream({
					async start(out) {
						out.enqueue(
							text.encode(chunk({ role: "assistant", content: first }, null)),
						);
						await gate;
						out.enqueue(text.encode(chunk({ content: rest }, null)));
						out.enqueue(text.encode(`${chunk({}, "stop")}data: [DONE]\n\n`));
						out.close();
					},
				}),
				{ headers: { "Content-Type": "text/event-stream" } },
			);
		},
	});
	return { server, finish: () => finish(), requests: () => requests };
}

const box = async (locator: Locator) => {
	const rect = await locator.boundingBox();
	if (!rect) throw new Error("not on the screen");
	return rect;
};

/** What a finger at the middle of the element would touch is the element itself, not something over it. */
const reachable = (locator: Locator) =>
	locator.evaluate((element) => {
		const r = element.getBoundingClientRect();
		const hit = document.elementFromPoint(
			r.x + r.width / 2,
			r.y + r.height / 2,
		);
		return !!hit && (element === hit || element.contains(hit));
	});

for (const native of [false, true])
	browserTest(
		`a phone sees its video as TikTok, Reels and Shorts show it and asks the AI over it (${native ? "the browser's full screen" : "no full screen in the browser"})`,
		async () => {
			const tmp = mkdtempSync("/tmp/fc-platform.");
			const pi = join(tmp, "pi");
			mkdirSync(pi);
			const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "screens");
			mkdirSync(out, { recursive: true });
			const first = "자막을 확인하고 있습니다.";
			const rest = " 권장 영역 안으로 올렸습니다.";
			const model = pausingModel(first, rest);
			writeFileSync(
				join(pi, "models.json"),
				JSON.stringify({
					providers: {
						local: {
							baseUrl: `${model.server.url.origin}/v1`,
							api: "openai-completions",
							apiKey: "fixture",
							models: [{ id: "phone", name: "테스트 모델" }],
						},
					},
				}),
			);
			writeFileSync(
				join(pi, "settings.json"),
				JSON.stringify({ defaultProvider: "local", defaultModel: "phone" }),
			);
			const folder = join(tmp, "projects", "shorts");
			const id = crypto.randomUUID();
			writeFileSync(
				join(folder, "document.json"),
				serializeDocument({
					...writeFixtureProject(folder),
					id,
					name: "세로 영상",
				}),
			);
			const daemon = await startDaemon({
				attach: false,
				cmd: "bun apps/web/test/phone-pairing-daemon.ts {data} {socket} {port}",
				env: {
					FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
					HOME: tmp,
					PI_CODING_AGENT_DIR: pi,
					PI_OFFLINE: "1",
					FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
					FISHCUT_FFMPEG_CACHE: ffmpegCache(),
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_PUBLIC_URL: "",
				},
			});
			const browser = await openBrowser({ outDir: out });
			try {
				const opened = (await daemon.socketJson("/api/projects/open", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ path: folder }),
				})) as { project: { id: string } };
				const project = opened.project.id;
				const revision = async () =>
					(
						(await daemon.socketJson(`/api/projects/${project}`)) as {
							revision: number;
						}
					).revision;
				const before = await revision();
				const { url } = (await daemon.socketJson("/api/phone-pairing", {
					method: "POST",
				})) as { url: string };
				const context = await browser.browser.newContext({
					locale: "ko-KR",
					viewport: { width: 390, height: 844 },
					isMobile: true,
					hasTouch: true,
				});
				if (!native)
					await context.addInitScript(() => {
						Object.defineProperty(document, "fullscreenEnabled", {
							value: false,
						});
						Object.defineProperty(Element.prototype, "requestFullscreen", {
							value: undefined,
						});
					});
				const phone: Page = await context.newPage();
				phone.setDefaultTimeout(15000);
				await phone.goto(url);
				await phone.getByLabel("휴대폰 이름").fill("시험 휴대폰");
				await phone.getByRole("button", { name: "이 휴대폰 연결" }).click();
				await phone.locator(`button[data-project-id="${project}"]`).click();
				const dock = phone.getByTestId("ai-dock");
				const canvas = phone.getByTestId("preview-canvas");
				const view = phone.getByTestId("platform-view");
				const tap = phone.getByTestId("platform-tap");
				const row = phone.getByRole("toolbar", { name: "플랫폼 화면" });
				await dock.waitFor();
				await canvas.waitFor();
				const drawn = await canvas.elementHandle();
				expect(await view.count()).toBe(0);

				// full screen: TikTok first, at the width of the phone, the picture exactly under the app's buttons
				await phone.getByTestId("preview-fullscreen").tap();
				await view.waitFor();
				expect(
					await phone.evaluate(() => document.fullscreenElement !== null),
				).toBe(native);
				expect(await view.getAttribute("data-app")).toBe("tiktok");
				const stage = await box(view);
				const picture = await box(canvas);
				expect(stage.width).toBeCloseTo(390, 0);
				for (const side of ["x", "y", "width", "height"] as const)
					expect(Math.abs(stage[side] - picture[side])).toBeLessThan(1);
				expect((await box(row)).y).toBeGreaterThanOrEqual(
					stage.y + stage.height - 1,
				);
				await browser.shot("platform-tiktok.png", phone);

				// a tap plays and pauses, on the same canvas
				await tap.tap({ position: { x: 150, y: 250 } });
				await until(
					async () => Number(await canvas.getAttribute("data-time-us")) > 0,
					"the picture plays",
				);
				await tap.tap({ position: { x: 150, y: 250 } });
				await until(
					async () => (await tap.getAttribute("data-playing")) === "0",
					"the picture pauses",
				);
				expect(await canvas.evaluate((now, was) => now === was, drawn)).toBe(
					true,
				);

				// the caption folds out over more of the picture
				const caption = phone.getByTestId("platform-caption");
				const folded = (await box(caption)).height;
				await caption.tap();
				expect((await box(caption)).height).toBeGreaterThan(folded);
				await caption.tap();

				// 여백: the numbers of safe-zones.json, per app, with their source
				await row.getByRole("button", { name: "여백" }).tap();
				const zone = phone.getByTestId("platform-zone");
				for (const [app, name] of [
					["tiktok", "TikTok"],
					["instagram", "Reels"],
					["youtube", "Shorts"],
				] as const) {
					await row.getByRole("button", { name }).tap();
					expect(await view.getAttribute("data-app")).toBe(app);
					const insets = safeZoneInsets(app);
					const safe = await box(zone.locator("b"));
					expect(safe.y - stage.y).toBeCloseTo(insets.top * stage.height, 0);
					expect(safe.height).toBeCloseTo(
						(1 - insets.top - insets.bottom) * stage.height,
						0,
					);
					expect(safe.width).toBeCloseTo(
						(1 - insets.left - insets.right) * stage.width,
						0,
					);
					expect(await zone.getByRole("link").getAttribute("href")).toStartWith(
						"https://",
					);
					await browser.shot(`platform-${app}-zone.png`, phone);
				}

				// the comment button: the same AI 작업실 over the lower part, the whole picture above it
				const ask = phone.getByTestId("platform-comment");
				expect(await reachable(ask)).toBe(true);
				await ask.tap();
				const sheet = phone.getByTestId("platform-ai");
				await sheet.getByTestId("ai-dock").waitFor();
				expect(await dock.count()).toBe(1);
				const above = await box(canvas);
				expect(above.y).toBeGreaterThanOrEqual(0);
				expect(above.y + above.height).toBeLessThanOrEqual(
					(await box(sheet)).y + 1,
				);
				expect(above.height / above.width).toBeCloseTo(16 / 9, 1);
				// a sheet of the conversation, and the list over it, are drawn over the full screen, not behind it
				await dock.getByRole("button", { name: "더 넣기" }).tap();
				const more = phone.getByTestId("phone-add");
				const models = more.getByRole("combobox", { name: "모델" });
				await models.waitFor();
				expect(await reachable(models)).toBe(true);
				await models.tap();
				const option = phone
					.getByRole("option", { name: /테스트 모델/ })
					.first();
				await option.waitFor();
				expect(await reachable(option)).toBe(true);
				await option.tap();
				await more.getByRole("button", { name: "닫기" }).tap();
				await more.waitFor({ state: "detached" });
				const field = dock.getByRole("textbox", { name: "프롬프트" });
				await field.fill("자막이 가려져요. 올려 주세요.");
				await dock.getByRole("button", { name: "전송", exact: true }).tap();
				const log = dock.getByRole("log");
				await log.getByText(first, { exact: false }).waitFor();
				await browser.shot("platform-ai.png", phone);

				// the answer goes on while the conversation moves back under the preview and over the picture again
				await tap.tap({ position: { x: 20, y: 60 } });
				await sheet.waitFor({ state: "detached" });
				expect(await dock.count()).toBe(1);
				model.finish();
				await ask.tap();
				await log.getByText(first + rest, { exact: false }).waitFor();
				expect(model.requests()).toBe(1);
				await phone.getByRole("button", { name: "AI 작업실 접기" }).tap();
				await sheet.waitFor({ state: "detached" });

				// 영상만 keeps the full-screen preview's own controls, above the row
				await row.getByRole("button", { name: "영상만" }).tap();
				await view.waitFor({ state: "detached" });
				const bar = phone.getByTestId("fullscreen-bar");
				await bar.waitFor();
				const barBox = await box(bar);
				expect(barBox.y + barBox.height).toBeLessThanOrEqual(
					(await box(row)).y + 1,
				);
				await row.getByRole("button", { name: "Reels" }).tap();

				// out again: the conversation is under the preview, the page answers, the document never changed
				await phone.getByTestId("platform-close").tap();
				await row.waitFor({ state: "detached" });
				await log.getByText(first + rest, { exact: false }).waitFor();
				expect((await box(dock)).y).toBeGreaterThan((await box(canvas)).y);
				expect(await reachable(field)).toBe(true);
				expect(await revision()).toBe(before);

				// the phone remembers the app and the zone
				await phone.reload();
				await canvas.waitFor();
				await phone.getByTestId("preview-fullscreen").tap();
				await view.waitFor();
				expect(await view.getAttribute("data-app")).toBe("instagram");
				expect(await zone.count()).toBe(1);
				// the Mac turns this phone's AI off while the conversation is over the picture: the page says so, works again
				// under the closed full screen, and the comment button is then a picture like its neighbours
				await ask.tap();
				await sheet.waitFor();
				const phones = (await daemon.socketJson("/api/phone-pairing")) as {
					devices: { id: string }[];
				};
				await daemon.socketJson(
					`/api/phone-pairing/workspace/devices/${phones.devices[0]?.id}`,
					{
						method: "PUT",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ ai_enabled: false }),
					},
				);
				await sheet.waitFor({ state: "detached" });
				await phone.getByTestId("mobile-ai-off").waitFor();
				await phone.getByTestId("preview-fullscreen").tap();
				await row.waitFor();
				await view.waitFor();
				expect(await ask.count()).toBe(0);
				expect((await box(canvas)).width).toBeCloseTo(390, 0);
				// Chromium cannot resize a window that is in its own full screen
				if (native) return;
				// the smallest phone the app supports: nothing is wider than the screen and every button is reachable
				await phone.setViewportSize({ width: 320, height: 568 });
				expect(
					await phone.evaluate(
						() => document.documentElement.scrollWidth <= innerWidth,
					),
				).toBe(true);
				for (const button of await row.getByRole("button").all()) {
					const b = await box(button);
					expect(b.height).toBeGreaterThanOrEqual(44);
					expect(await reachable(button)).toBe(true);
				}
				await browser.shot("platform-320.png", phone);
			} finally {
				model.finish();
				await browser.close();
				await daemon.stop();
				model.server.stop(true);
				if (!process.env.FISHCUT_E2E_OUT) rmSync(tmp, { recursive: true });
			}
		},
		180_000,
	);
