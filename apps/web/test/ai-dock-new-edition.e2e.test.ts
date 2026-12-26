// proof: heavy browser
// A 새 판 asked for in the window (#2725), through a real daemon; only the model provider is synthetic, and every video
// and post is invented. Asked in a video's editor, the request goes on in the new project's conversation and the editor's
// AI 작업실 stays on the video. Asked in the start window, the dock beside the page goes there with the request.

import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import { PublishingStore } from "@fishcut/core/publishing";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

const POST = "instagram:edition-a";
const ASK = "이 영상 새 판 만들어서 첫 마디를 고쳐 줘";
const ASK_AT_HOME = "올린 영상의 새 판을 만들어서 다시 올리자";
const made = (name: string) =>
	`「${name}」을 만들었습니다. 홈에서 열 수 있습니다.`;
const WENT_ON = "새 판에서 첫 마디를 고치겠습니다.";

type Message = { role: string; content: unknown };

function modelEndpoint() {
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "edition-fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const { messages, tools } = (await req.json()) as {
				messages: Message[];
				tools: { function: { name: string } }[];
			};
			const at = messages.findLastIndex((m) => m.role === "user");
			const said = JSON.stringify(messages[at]?.content);
			const answer = messages.slice(at + 1).find((m) => m.role === "tool");
			// the start window's conversation has no video of its own: it names the post
			const startWindow = tools.some(
				(t) => t.function.name === "project_create",
			);
			const call = {
				tool_calls: [
					{
						index: 0,
						id: `call_${messages.length}`,
						type: "function",
						function: {
							name: "fishcut_cli",
							arguments: JSON.stringify({
								argv: startWindow
									? ["create", "--edition", "--post", POST]
									: ["create", "--edition"],
							}),
						},
					},
				],
			};
			const delta = said.includes("Fishcut notice")
				? { content: WENT_ON }
				: !said.includes("새 판")
					? { content: "네." }
					: answer
						? // the name the daemon answered with is what the person is told
							{ content: made(JSON.parse(String(answer.content)).name) }
						: call;
			return new Response(
				chunk({ role: "assistant", ...delta }, null) +
					chunk({}, "tool_calls" in delta ? "tool_calls" : "stop") +
					"data: [DONE]\n\n",
				{ headers: { "Content-Type": "text/event-stream" } },
			);
		},
	});
}

browserTest(
	"a 새 판 asked for in an editor leaves it on the video, and one asked for at home takes the dock along",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-dock-edition.");
		const pi = join(tmp, "pi");
		mkdirSync(pi);
		const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "screens");
		mkdirSync(out, { recursive: true });
		const model = modelEndpoint();
		writeFileSync(
			join(pi, "models.json"),
			JSON.stringify({
				providers: {
					local: {
						baseUrl: `${model.url.origin}/v1`,
						api: "openai-completions",
						apiKey: "fixture",
						models: [{ id: "edition-fixture" }],
					},
				},
			}),
		);
		writeFileSync(
			join(pi, "settings.json"),
			JSON.stringify({
				defaultProvider: "local",
				defaultModel: "edition-fixture",
			}),
		);
		let daemon: DaemonSession | undefined;
		let session: Awaited<ReturnType<typeof openBrowser>> | undefined;
		try {
			daemon = await startDaemon({
				attach: false,
				env: {
					HOME: tmp,
					FISHCUT_FFMPEG_CACHE: ffmpegCache(),
					PI_OFFLINE: "1",
					PI_CODING_AGENT_DIR: pi,
					FISHCUT_WEB_DIR: await buildWeb(join(tmp, "web")),
					FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_CHANNEL_SYNC: "off",
					FISHCUT_WEB_SYNC: "off",
				},
			});
			const host = daemon;
			const post = (path: string, body: object) =>
				host.socketJson(path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
			const projects = async () =>
				(
					(await host.socketJson("/api/projects")) as {
						projects: { id: string; name: string; path: string }[];
					}
				).projects;
			const state = async (id: string, conversation?: string) =>
				(
					(await host.socketJson(
						`/api/projects/${id}/agent${conversation ? `?conversation=${conversation}` : ""}`,
					)) as { agent: PiAgentState }
				).agent;
			const wentOn = (id: string) =>
				until(async () => {
					const talk = await state(id);
					return talk.messages.at(-1)?.text === WENT_ON && !talk.running;
				}, "the request going on in the 새 판");
			const { project } = (await post("/api/projects/open", {
				create: true,
				name: "Edition demo",
			})) as { project: { id: string } };
			await post(`/api/projects/${project.id}/apply`, {
				commands: [
					{ type: "frame.apply", params: { frame: "letterbox" } },
					{
						type: "script.set",
						params: {
							lines: [
								{ id: "l1", text: "첫 마디" },
								{ id: "l2", text: "둘째 마디" },
							],
						},
					},
					{
						type: "frame.set_title",
						params: {
							frame: "letterbox",
							style: "dev-demo",
							lines: ["첫 마디", "둘째 마디"],
						},
					},
				],
			});
			// the post of this video, which the start window names it by
			const store = new PublishingStore(
				join(dirname(host.socket), "data", "publishing"),
			);
			const at = new Date(Date.now() - 86_400_000).toISOString();
			store.saveChannel({
				id: "ch_sample",
				platform: "instagram",
				name: "sample channel",
				createdAt: at,
			});
			store.saveRecord({
				id: "record-a",
				project: (await projects())[0]?.path as string,
				channelId: "ch_sample",
				platform: "instagram",
				filename: "x.mp4",
				sha256: "a",
				bytes: 1,
				title: "first words",
				privacy: "public",
				postId: "edition-a",
				url: "https://www.instagram.com/reel/AAAAAAAAAAA/",
				status: "complete",
				approval: "a",
				createdAt: at,
			});

			session = await openBrowser({
				outDir: out,
				viewport: { width: 1440, height: 900 },
			});
			const page = session.page;
			const dock = page.getByTestId("ai-dock");
			const field = dock.getByRole("textbox", { name: "프롬프트" });
			const log = dock.getByRole("log");
			// clicked, not Enter: the button is off until the dock has read the conversation, and a key pressed before that
			// sends nothing
			const send = (within = dock) =>
				within.getByRole("button", { name: "전송", exact: true }).click();

			// ---- a video's editor: its AI 작업실 stays on the video, and the answer names the 새 판
			await page.goto(await host.launchUrl());
			await page.goto(`${host.url}/#/p/${project.id}`);
			await page.getByTestId("editor").waitFor();
			const editor = page.url();
			// a conversation of its own has an id, which is what the start window's handoff goes by
			const [started] = await Promise.all([
				page.waitForResponse(
					(r) =>
						new URL(r.url()).pathname.endsWith("/agent/conversations") &&
						r.request().method() === "POST",
				),
				dock.getByRole("button", { name: "새 대화", exact: true }).click(),
			]);
			const conversation = ((await started.json()) as { agent: PiAgentState })
				.agent.conversation_id as string;
			await field.fill(ASK);
			await send();
			await log
				.getByText(made("Edition demo 새 판"), { exact: true })
				.waitFor();
			const first = (await state(project.id, conversation))
				.created_project_id as string;
			await wentOn(first);
			// the next words are the video's conversation's, in the same window: a window that had moved would show neither
			await field.fill("고마워");
			await send();
			await log.getByText("네.", { exact: true }).waitFor();
			await log.getByText(ASK, { exact: true }).waitFor();
			expect(await log.getByText(WENT_ON, { exact: true }).count()).toBe(0);
			expect(page.url()).toBe(editor);
			expect(session.context.pages()).toHaveLength(1);
			await session.shot("editor-after-new-edition.png", page);

			// ---- the start window: the dock beside the page opens on the 새 판 and the request goes on there
			await page.goto(`${host.url}/#/`);
			const hero = page.getByTestId("ai-hero");
			await hero.getByRole("textbox", { name: "프롬프트" }).fill(ASK_AT_HOME);
			await send(hero);
			await log.getByText(WENT_ON, { exact: true }).waitFor();
			await log.getByText(ASK_AT_HOME, { exact: true }).waitFor();
			await log
				.getByText(made("Edition demo 새 판 2"), { exact: true })
				.waitFor();
			const second = (await projects()).find(
				(p) => p.name === "Edition demo 새 판 2",
			);
			expect(
				await dock
					.getByRole("combobox", { name: "영상", exact: true })
					.textContent(),
			).toContain("Edition demo 새 판 2");
			// what is said next in that dock is said to the 새 판
			await wentOn(second?.id as string);
			await field.fill("고마워");
			await send();
			await log.getByText("네.", { exact: true }).waitFor();
			expect(
				(await state(second?.id as string)).messages.map((m) => m.text),
			).toContain("고마워");
			await session.shot("home-after-new-edition.png", page);
		} finally {
			await session?.close();
			await daemon?.stop();
			model.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90_000,
);
