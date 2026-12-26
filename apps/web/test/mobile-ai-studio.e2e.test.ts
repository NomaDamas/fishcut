// proof: heavy browser
import { expect } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { splitRequest } from "@fishcut/core/agent";
import type { VideoDocument } from "@fishcut/core/document";
import { FFMPEG, ffmpegCache } from "@fishcut/core/ffmpeg";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

const prompt = "첨부한 파란 타이틀 카드로 2초짜리 장면을 만들어 줘.";
const reply = "첨부한 타이틀 카드를 타임라인에 2초 동안 배치했습니다.";

// Real Pi tool round trips against a deterministic local completion endpoint.
function localModel() {
	const requests: string[] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			if (
				req.method !== "POST" ||
				new URL(req.url).pathname !== "/v1/chat/completions"
			)
				return new Response(null, { status: 404 });
			const { messages } = (await req.json()) as {
				messages: { role: string; content: unknown }[];
			};
			const user = JSON.stringify(
				messages.filter((m) => m.role === "user").at(-1)?.content,
			);
			const id = /에셋 ID: ([a-zA-Z0-9_-]+)/.exec(user)?.[1];
			if (!id || !user.includes(prompt))
				return new Response("Expected attached asset", { status: 400 });
			const toolResults = messages.filter((m) => m.role === "tool");
			const result = JSON.stringify(
				toolResults.at(-1)?.content ?? "",
			).replaceAll('\\"', '"');
			let name: string | undefined;
			let args: Record<string, unknown> = {};
			if (!toolResults.length) {
				name = "project_inspect";
			} else if (toolResults.length === 1) {
				const rev = /"revision"\s*:\s*(\d+)/.exec(result)?.[1];
				if (!rev)
					return new Response("Missing project revision", { status: 422 });
				name = "command_propose";
				args = {
					revision: Number(rev),
					label: "타이틀 카드 배치",
					commands: [
						{
							type: "segment.insert",
							params: {
								asset_id: id,
								to: "main",
								at_us: 0,
								duration_us: 2000000,
							},
						},
					],
				};
			} else if (toolResults.length === 2) {
				const proposal = /"proposal_id"\s*:\s*"([^"]+)"/.exec(result)?.[1];
				if (!proposal) return new Response("Missing proposal", { status: 422 });
				name = "command_apply";
				args = { proposal_id: proposal };
			}
			requests.push(name ?? "reply");
			const delta = name
				? {
						tool_calls: [
							{
								index: 0,
								id: `call_${requests.length}`,
								type: "function",
								function: { name, arguments: JSON.stringify(args) },
							},
						],
					}
				: { content: reply };
			const chunk = (d: object, reason: string | null) =>
				`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "phone", choices: [{ index: 0, delta: d, finish_reason: reason }] })}\n\n`;
			return new Response(
				chunk({ role: "assistant", ...delta }, null) +
					chunk({}, name ? "tool_calls" : "stop") +
					"data: [DONE]\n\n",
				{ headers: { "Content-Type": "text/event-stream" } },
			);
		},
	});
	return { server, requests };
}

browserTest(
	"workspace phone explicitly gains and loses AI, imports a real picture, and continues its project transcript on the AI-first mobile project page",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-phone-ai.");
		const pi = join(tmp, "pi");
		mkdirSync(pi);
		const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "screens");
		mkdirSync(out, { recursive: true });
		const model = localModel();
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
			const open = async (what: object) =>
				(
					(await daemon.socketJson("/api/projects/open", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(what),
					})) as { project: { id: string; path: string } }
				).project;
			const a = await open({ name: "파란 타이틀 카드", create: true }),
				b = await open({ name: "두 번째 영상", create: true });
			const host = browser.page;
			await host.goto(await daemon.launchUrl());
			await host.getByTestId("app-settings").click();
			await host
				.getByRole("button", { name: "휴대폰 연결", exact: true })
				.click();
			const settings = host.getByTestId("workspace-phone-pairing");
			const issue = await Promise.all([
				host.waitForResponse(
					(r) =>
						r.request().method() === "POST" &&
						new URL(r.url()).pathname === "/api/phone-pairing",
				),
				settings
					.getByRole("button", { name: "QR 코드 발급", exact: true })
					.click(),
			]);
			const { url } = await issue[0].json();
			const context = await browser.browser.newContext({
				locale: "ko-KR",
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
			});
			const phone = await context.newPage();
			phone.setDefaultTimeout(10000);
			await phone.goto(url);
			await phone.getByLabel("휴대폰 이름").fill("아이폰 시험");
			await phone.getByRole("button", { name: "이 휴대폰 연결" }).click();
			const card = phone.locator(`button[data-project-id="${a.id}"]`);
			await card.waitFor();
			// the phone's home opens a video on its page; there is no separate AI launcher (#2091)
			expect(
				await phone
					.getByRole("button", { name: "AI 작업실", exact: true })
					.count(),
			).toBe(0);
			// its prompt is for a video that is there: this port starts no new one (#2520)
			const target = phone.getByTestId("phone-target");
			await target.click();
			const targets = phone.getByTestId("phone-targets");
			await targets.locator(`button[data-project-id="${b.id}"]`).waitFor();
			expect(await targets.getByText("새 영상", { exact: true }).count()).toBe(
				0,
			);
			await targets.getByRole("button", { name: "닫기" }).click();
			await targets.waitFor({ state: "detached" });
			// words are for the video that is named under them, also when the Mac opens another one while they are typed
			const words = phone.getByRole("textbox", { name: "프롬프트" });
			const aimed = () => target.getAttribute("aria-label");
			expect(await aimed()).toStartWith("두 번째 영상");
			await words.fill("제목을 더 짧게");
			await open({ path: a.path });
			await until(
				async () =>
					(await phone
						.locator("button[data-project-id]")
						.first()
						.getAttribute("data-project-id")) === a.id,
				"the video the Mac opened last comes first",
			);
			expect(await aimed()).toStartWith("두 번째 영상");
			await words.fill("");
			const api = new URL(`/api/projects/${a.id}/agent`, url).href;
			const grant = settings.getByRole("checkbox", {
				name: "아이폰 시험 AI 작업실 허용",
			});
			// a phone starts with the AI 작업실 on (#2249)
			expect(await grant.isChecked()).toBe(true);
			const changeGrant = async (enabled: boolean) => {
				const [result] = await Promise.all([
					host.waitForResponse(
						(r) =>
							r.request().method() === "PUT" &&
							new URL(r.url()).pathname.includes(
								"/api/phone-pairing/workspace/devices/",
							),
					),
					grant.click(),
				]);
				expect(result.ok()).toBe(true);
				await until(
					async () => (await grant.isChecked()) === enabled,
					"saved workspace phone AI permission",
				);
			};
			// a phone whose AI the Mac turned off: the video's page is its preview and says where to turn it on; nothing edits
			await changeGrant(false);
			expect((await context.request.get(api)).status()).toBe(403);
			// the home says so by itself, in the prompt's place
			await phone.getByTestId("mobile-ai-off").waitFor();
			expect(await phone.getByRole("textbox").count()).toBe(0);
			await card.click();
			const page = phone.getByTestId("mobile-project");
			await page.waitFor();
			expect(new URL(phone.url()).hash).toBe(`#/p/${a.id}`);
			await phone.getByTestId("mobile-ai-off").waitFor();
			await phone.getByTestId("preview-canvas").waitFor();
			const dock = phone.getByTestId("ai-dock");
			expect(await dock.count()).toBe(0);
			const noEditing = async (when: string) => {
				expect(await phone.getByTestId("timeline").count(), when).toBe(0);
				expect(await phone.getByTestId("ai-dock-toggle").count(), when).toBe(0);
				expect(
					await phone
						.getByRole("button", { name: "분할", exact: true })
						.count(),
					when,
				).toBe(0);
			};
			await noEditing("AI off");
			// the Mac allows it: the page's conversation comes in place of the note, inline (no drawer, nothing to close)
			await changeGrant(true);
			await dock.waitFor({ timeout: 20000 });
			await phone.getByTestId("mobile-ai-off").waitFor({ state: "detached" });
			expect(await phone.getByRole("dialog").count()).toBe(0);
			expect(
				await dock.getByRole("button", { name: "AI 작업실 닫기" }).count(),
			).toBe(0);
			await noEditing("AI on");
			const file = join(tmp, "blue-card.png");
			const gen = Bun.spawnSync([
				FFMPEG,
				"-loglevel",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=blue:s=96x72",
				"-frames:v",
				"1",
				file,
			]);
			expect(gen.exitCode).toBe(0);
			const bytes = readFileSync(file);
			const field = dock.getByRole("textbox", { name: "프롬프트" });
			await field.fill(prompt);
			await dock.getByRole("button", { name: "더 넣기" }).click();
			// a phone's turn has no file or shell tools, so there is no permission mode to set (#2572)
			await phone.getByRole("combobox", { name: "모델" }).waitFor();
			expect(await phone.getByTestId("ai-permission-mode").count()).toBe(0);
			await phone.getByLabel("사진 또는 영상 첨부").setInputFiles({
				name: "blue-card.png",
				mimeType: "image/png",
				buffer: bytes,
			});
			await phone.getByTestId("phone-add").waitFor({ state: "detached" });
			// it waits beside the words, and is no asset until they are sent (#2718)
			await dock.getByRole("button", { name: "blue-card.png 빼기" }).waitFor();
			expect(await field.inputValue()).toBe(prompt);
			const doc = async (id: string) =>
				(
					(await daemon.socketJson(`/api/projects/${id}`)) as {
						doc: VideoDocument;
					}
				).doc;
			expect((await doc(a.id)).assets).toHaveLength(0);
			const post = await Promise.all([
				phone.waitForResponse(
					(r) =>
						r.request().method() === "POST" &&
						new URL(r.url()).pathname.endsWith("/agent/prompt"),
				),
				dock.getByRole("button", { name: "전송", exact: true }).click(),
			]);
			expect(post[0].ok()).toBe(true);
			const [photo] = splitRequest(post[0].request().postDataJSON().text).files;
			const assetId = photo?.asset_id;
			const asset = (await doc(a.id)).assets.find((x) => x.id === assetId);
			expect(asset?.source?.sha256).toBe(
				new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
			);
			await dock
				.getByRole("log")
				.getByText(reply, { exact: true })
				.waitFor({ timeout: 20000 });
			expect(model.requests).toEqual([
				"project_inspect",
				"command_propose",
				"command_apply",
				"reply",
			]);
			// the work between the words and the answer is one line, with what Pi ran under it
			await dock.getByRole("button", { name: "작업 3단계" }).click();
			expect(await dock.locator("[data-status=done]").count()).toBe(3);
			// this port has no undo of its own: the person asks Pi for it
			expect(await phone.getByTestId("phone-ai-edit").count()).toBe(0);
			// and its menu leaves the video's name and its place in the lists alone (#2714)
			await page.getByRole("button", { name: "AI 작업실 메뉴" }).click();
			const menu = phone.getByRole("dialog");
			await menu.getByRole("button", { name: "프로젝트 정보" }).waitFor();
			for (const name of ["이름 바꾸기", "완료로 옮기기", "목록에서 빼기"])
				expect(await menu.getByRole("button", { name }).count(), name).toBe(0);
			await menu.getByRole("button", { name: "닫기" }).click();
			await menu.waitFor({ state: "detached" });
			const placed = (await doc(a.id)).tracks
				.flatMap((t) => t.segments)
				.find((s) => s.asset_id === assetId);
			expect(placed?.duration_us).toBe(2000000);
			expect((await doc(b.id)).assets).toHaveLength(0);
			expect(
				await phone.evaluate(
					() => document.documentElement.scrollWidth <= innerWidth,
				),
			).toBe(true);
			await browser.shot("phone-ai-chat.png", phone);
			// back to the list and into the video again: the transcript is the daemon's, so it is there
			await phone.getByTestId("back-to-projects").click();
			await card.click();
			await dock.getByRole("log").getByText(reply, { exact: true }).waitFor();
			await noEditing("back again");
			await page
				.getByRole("button", { name: "대화 기록", exact: true })
				.click();
			await phone
				.getByTestId("agent-conversation-history")
				.locator("button[data-conversation-id]")
				.first()
				.click();
			await dock.getByRole("log").getByText(reply, { exact: true }).waitFor();
			await changeGrant(false);
			await dock.waitFor({ state: "detached" });
			await phone.getByTestId("mobile-ai-off").waitFor();
			expect((await context.request.get(api)).status()).toBe(403);
			await phone.reload();
			await phone.getByTestId("mobile-ai-off").waitFor();
			expect(await dock.count()).toBe(0);
			await noEditing("after reload");

			const scoped = (await daemon.socketJson(`/api/phone-pairing/${a.id}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}",
			})) as { url: string };
			const single = await browser.browser.newContext({
				isMobile: true,
				hasTouch: true,
				viewport: { width: 390, height: 844 },
			});
			const scopedPhone = await single.newPage();
			await scopedPhone.goto(scoped.url);
			await scopedPhone.getByRole("button", { name: "이 휴대폰 연결" }).click();
			await scopedPhone.getByTestId("preview-canvas").waitFor();
			expect(await scopedPhone.getByTestId("ai-dock-toggle").count()).toBe(0);
			expect((await single.request.get(api)).status()).toBeGreaterThanOrEqual(
				400,
			);
			await single.close();
			const full = await context.newPage();
			await full.goto(await daemon.launchUrl());
			await full.goto(`${daemon.url}/#/p/${a.id}`);
			await full.getByTestId("ai-dock-toggle").click();
			await full.getByRole("log").getByText(reply, { exact: true }).waitFor();
			await full.close();
			await settings
				.getByRole("button", { name: "연결 해제", exact: true })
				.click();
			await settings.getByText("연결된 휴대폰이 없습니다.").waitFor();
			// a disconnected phone's page says so instead of showing the video
			await page.getByRole("alert").waitFor();
			await phone.getByTestId("preview-canvas").waitFor({ state: "detached" });
			await context.close();
		} finally {
			await browser.close();
			await daemon.stop();
			model.server.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90000,
);
