// proof: heavy browser
// The video picked on 지표 (#2658) with nothing between the window and the daemon (#2793): the numbers are read from a
// publishing store, the prompt names the post, 새 판 copies the project and takes the words along, and 편집기에서 열기
// opens by post. Only the model provider is synthetic, and every video and post is invented.

import { expect } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import { PublishingStore } from "@fishcut/core/publishing";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import {
	type DaemonSession,
	startDaemon,
} from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { pickChannel } from "./metrics-picks.ts";

const FIRST = "처음 3초를 바꾸고 싶어";
const ASK = "새 판 만들어서 첫 마디를 고쳐 줘";
const WENT_ON = "새 판에서 첫 마디를 고치겠습니다.";
const VIEWS = "이 영상 조회는?";

type Message = { role: string; content: unknown };
type Project = {
	id: string;
	name: string;
	path: string;
	app_opened_at?: string;
};

/**
 * Answers `답: <what was said>`; asked for a 새 판 it makes one of the post the daemon told it about, and asked for the
 * views it runs the command the daemon told it and keeps what that answered.
 */
function modelEndpoint(asked: Message[][], reports: unknown[]) {
	const chunk = (delta: object, finish_reason: string | null) =>
		`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "picked-fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
	const text = (content: unknown) =>
		typeof content === "string"
			? content
			: ((content as { text?: string }[] | null)
					?.map((part) => part.text ?? "")
					.join("") ?? "");
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const { messages } = (await req.json()) as { messages: Message[] };
			asked.push(messages);
			const at = messages.findLastIndex((m) => m.role === "user");
			const said = text(messages[at]?.content);
			const answered = messages.slice(at + 1).some((m) => m.role === "tool");
			const post = messages
				.map((m) => text(m.content))
				.join("\n")
				.match(/picked the video of the post (instagram:[\w-]+)/)?.[1];
			const run = (argv: unknown) => ({
				tool_calls: [
					{
						index: 0,
						id: `call_${asked.length}`,
						type: "function",
						function: {
							name: "fishcut_cli",
							arguments: JSON.stringify({ argv }),
						},
					},
				],
			});
			const told = () =>
				messages
					.map((m) => text(m.content))
					.join("\n")
					.match(/read it with fishcut_cli \(argv \[[^\]]*\]/g)
					?.at(-1)
					?.replace(/^[^[]*/, "");
			if (said === VIEWS && answered)
				reports.push(
					JSON.parse(
						text(messages.findLast((m) => m.role === "tool")?.content),
					),
				);
			const delta = said.startsWith("Fishcut notice")
				? { content: WENT_ON }
				: said === VIEWS
					? answered
						? { content: "조회를 읽었습니다." }
						: run(JSON.parse(told() ?? "[]"))
					: said !== ASK
						? { content: `답: ${said}` }
						: answered
							? { content: "새 판을 만들었습니다." }
							: run(["create", "--edition", "--post", post]);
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
	"a picked video is talked about, made a 새 판 of and opened, all through the daemon",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-picked-daemon.");
		const pi = join(tmp, "pi");
		mkdirSync(pi);
		const out = process.env.FISHCUT_E2E_OUT ?? join(tmp, "screens");
		mkdirSync(out, { recursive: true });
		const asked: Message[][] = [];
		const reports: unknown[] = [];
		const model = modelEndpoint(asked, reports);
		writeFileSync(
			join(pi, "models.json"),
			JSON.stringify({
				providers: {
					local: {
						baseUrl: `${model.url.origin}/v1`,
						api: "openai-completions",
						apiKey: "fixture",
						models: [{ id: "picked-fixture" }],
					},
				},
			}),
		);
		writeFileSync(
			join(pi, "settings.json"),
			JSON.stringify({
				defaultProvider: "local",
				defaultModel: "picked-fixture",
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
			const send = (path: string, body: object) =>
				host.socketJson(path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
			const listed = async () =>
				((await host.socketJson("/api/projects")) as { projects: Project[] })
					.projects;
			/** A project with a video on its timeline, so that a 새 판 has something to copy. */
			const make = async (name: string) => {
				const { project } = (await send("/api/projects/open", {
					create: true,
					name,
				})) as { project: Project };
				await send(`/api/projects/${project.id}/apply`, {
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
				return project;
			};
			const kept = await make("남은 영상");
			const removed = await make("뺀 영상");
			const gone = await make("없어진 영상");
			const spread = await make("범위 영상");
			// a copy of a project that is open: the daemon refuses to open it, with a code of its own
			const twin = join(dirname(kept.path), "twin");
			cpSync(kept.path, twin, { recursive: true });

			const store = new PublishingStore(
				join(dirname(host.socket), "data", "publishing"),
			);
			const at = (hours: number) =>
				new Date(Date.now() - hours * 3_600_000).toISOString();
			for (const [id, name] of [
				["ch_sample", "sample channel"],
				["ch_other", "other channel"],
			] as const)
				store.saveChannel({
					id,
					platform: "instagram",
					name,
					createdAt: at(2000),
				});
			// 범위 영상 is posted three times: twice to one channel, 40 days apart, and once to the other
			const posts = [
				["kept", kept.path, "남긴 영상 이야기", "ch_sample", 30, 10],
				["removed", removed.path, "뺀 영상 이야기", "ch_sample", 40, 20],
				["gone", gone.path, "없어진 영상 이야기", "ch_sample", 50, 30],
				["twin", twin, "복사본 영상 이야기", "ch_sample", 60, 40],
				["old", spread.path, "범위 영상 이야기", "ch_sample", 40 * 24, 5000],
				["new", spread.path, "범위 영상 이야기", "ch_sample", 32, 100],
				["there", spread.path, "범위 영상 이야기", "ch_other", 34, 1000],
			] as const;
			for (const [id, project, title, channelId, hours, views] of posts) {
				store.saveRecord({
					id: `record-${id}`,
					project,
					channelId,
					platform: "instagram",
					filename: "x.mp4",
					sha256: id,
					bytes: 1,
					title,
					privacy: "public",
					postId: id,
					url: `https://example.invalid/watch/${id}`,
					status: "complete",
					approval: id,
					createdAt: at(hours),
				});
				store.saveSnapshot({
					recordId: `record-${id}`,
					platform: "instagram",
					fetchedAt: at(1),
					values: { views },
					gaps: [],
				});
			}
			await send(`/api/projects/${removed.id}/close`, {});
			rmSync(gone.path, { recursive: true, force: true });

			session = await openBrowser({
				outDir: out,
				viewport: { width: 1440, height: 900 },
			});
			const page = session.page;
			const dock = page.getByTestId("ai-dock");
			const card = page.getByTestId("metrics-card");
			const field = dock.getByRole("textbox", { name: "프롬프트" });
			const log = dock.getByRole("log");
			const words = (said: string) => log.getByText(said, { exact: true });
			const say = async (said: string) => {
				await field.fill(said);
				await dock.getByRole("button", { name: "전송", exact: true }).click();
			};
			const pick = async (id: string, title: string) => {
				await page
					.getByTestId(`metrics-video-${id}`)
					.locator("th button")
					.click();
				await page
					.getByTestId("metrics-card-name")
					.getByText(title, { exact: true })
					.waitFor();
			};
			const prompts: string[] = [];
			const bodies: object[] = [];
			page.on("request", (request) => {
				const { pathname } = new URL(request.url());
				if (request.method() === "POST" && pathname.endsWith("/prompt")) {
					prompts.push(pathname);
					bodies.push(request.postDataJSON());
				}
			});
			/** The words of the newest request the model was asked, system prompt and all. */
			const heard = () => JSON.stringify(asked.at(-1));
			await page.goto(await host.launchUrl());
			await page.goto(`${host.url}/#/metrics`);

			// ---- the video's conversation names its post to the model
			await pick("kept", "남긴 영상 이야기");
			expect(asked).toEqual([]);
			await say(FIRST);
			await words(`답: ${FIRST}`).waitFor();
			expect(heard()).toContain("picked the video of the post instagram:kept");

			// ---- 새 판: the project, the words and the focus go over, and the model is not asked
			const before = asked.length;
			await page.getByTestId("metrics-card-edition").click();
			const note = dock.getByTestId("metrics-made");
			await note.waitFor();
			expect(await note.innerText()).toContain(
				"「남은 영상 새 판」을 만들었습니다.",
			);
			await words(FIRST).waitFor();
			await words(`답: ${FIRST}`).waitFor();
			// after the words that came along
			expect(
				await words(`답: ${FIRST}`).evaluate(
					(answer) =>
						!!(
							answer.compareDocumentPosition(
								document.querySelector('[data-testid="metrics-made"]') as Node,
							) & Node.DOCUMENT_POSITION_FOLLOWING
						),
				),
			).toBe(true);
			await until(
				async () => field.evaluate((el) => el === document.activeElement),
				"the prompt of the 새 판 has the focus",
			);
			expect(asked.length).toBe(before);
			const edition = (await listed()).find(
				(p) => p.name === "남은 영상 새 판",
			);
			expect(edition?.app_opened_at).toBeString();
			await session.shot("picked-daemon-made.png", page);
			await say("새 판에서 한 마디");
			await words("답: 새 판에서 한 마디").waitFor();
			expect(prompts.at(-1)).toBe(`/api/projects/${edition?.id}/agent/prompt`);
			// the new project's conversation knows which post its original was
			expect(heard()).toContain(
				"new edition of the video published as the post instagram:kept",
			);
			// picked again, the video starts an empty conversation
			await pick("removed", "뺀 영상 이야기");
			await pick("kept", "남긴 영상 이야기");
			await field.waitFor();
			expect(await words(FIRST).count()).toBe(0);

			// ---- 편집기에서 열기: a video taken off the list comes back, a missing folder cannot, a refusal is Korean
			const open = page.getByTestId("metrics-card-open");
			await pick("removed", "뺀 영상 이야기");
			const [editor] = await Promise.all([
				session.context.waitForEvent("page"),
				open.click(),
			]);
			await editor.waitForURL((url) => url.hash === `#/p/${removed.id}`);
			await editor.getByTestId("editor").waitFor();
			await editor.close();
			expect((await listed()).map((p) => p.id)).toContain(removed.id);

			await pick("gone", "없어진 영상 이야기");
			await page.getByTestId("metrics-card-why").waitFor();
			expect(await open.isDisabled()).toBe(true);
			expect(await page.getByTestId("metrics-card-edition").isDisabled()).toBe(
				true,
			);

			await pick("twin", "복사본 영상 이야기");
			await open.click();
			const why = page.getByTestId("metrics-card-error");
			await why.waitFor();
			expect(await why.innerText()).toBe(
				"같은 문서 id의 프로젝트가 이미 열려 있습니다. 그 프로젝트를 먼저 닫으세요.",
			);

			// ---- a video's conversation makes its own 새 판 (#2725): the dock goes there with the request
			await pick("removed", "뺀 영상 이야기");
			await say(ASK);
			await words(WENT_ON).waitFor();
			await words(ASK).waitFor();
			expect(await card.count()).toBe(1);
			const made = (await listed()).find((p) => p.name === "뺀 영상 새 판");
			await say("이어서 한 마디");
			await words("답: 이어서 한 마디").waitFor();
			expect(prompts.at(-1)).toBe(`/api/projects/${made?.id}/agent/prompt`);
			await pick("kept", "남긴 영상 이야기");
			await pick("removed", "뺀 영상 이야기");
			await field.waitFor();
			expect(await words(ASK).count()).toBe(0);

			// ---- the numbers the talk reads are the card's, in the chosen channel and period (#2685)
			/** Asks for the views; what the command answered and what the card says. */
			const views = async () => {
				const before = reports.length;
				await say(VIEWS);
				await until(
					async () => reports.length > before,
					"the command of the notice answered",
				);
				const card = await page
					.getByTestId("metrics-card-views")
					.locator("td span")
					.first()
					.innerText();
				await dock.getByRole("button", { name: "전송", exact: true }).waitFor();
				return { card, report: reports.at(-1) };
			};
			// picked in 7 days, then looked at over 90: the row starts with the older post, which the talk names
			const row = async (videoId: string) =>
				until(
					async () =>
						(await page.getByTestId(`metrics-video-${videoId}`).count()) === 1,
					"the row of the period",
				);
			await page.getByTestId("metrics-range-7").click();
			await pick("there", "범위 영상 이야기");
			expect(await views()).toMatchObject({
				card: "1,100",
				report: { period_days: 7, video: { numbers: { views: 1100 } } },
			});
			expect(bodies.at(-1)).toEqual({
				text: VIEWS,
				post: "instagram:there",
				days: 7,
			});
			await page.getByTestId("metrics-range-90").click();
			await row("old");
			expect(await views()).toMatchObject({
				card: "6,100",
				report: { period_days: 90, video: { numbers: { views: 6100 } } },
			});
			expect(bodies.at(-1)).toEqual({
				text: VIEWS,
				post: "instagram:old",
				days: 90,
			});
			// one channel and 28 days: the same talk, over that channel's post
			await page.getByTestId("metrics-range-28").click();
			await pickChannel(page, "ch_sample");
			await pick("new", "범위 영상 이야기");
			expect(await views()).toMatchObject({
				card: "100",
				report: {
					period_days: 28,
					channel: { id: "ch_sample" },
					video: { numbers: { views: 100 } },
				},
			});
			expect(bodies.at(-1)).toEqual({
				text: VIEWS,
				post: "instagram:new",
				channel: "ch_sample",
				days: 28,
			});
			expect(await words(VIEWS).count()).toBe(3);
			expect(session.errors.filter((e) => !/409/.test(e))).toEqual([]);
		} finally {
			await session?.close();
			await daemon?.stop();
			model.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	180_000,
);
