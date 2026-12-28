// proof: heavy browser
// A phone on the Tailscale address (#2520). The first test runs the real Pi against a scripted local model: a video begun
// from the home is a conversation of its own, becomes its video's page when Pi makes the project, and the edit Pi made
// there is taken back and done again. The others fake Pi, so that the home can show every state at once: which video
// waits for an approval, which one Pi works on, and where the answer the person waited for is; and so that a request can be
// lost, or Pi can finish, at the moment that would take words from the person. No request of any is refused by the daemon's
// remote list.
import { expect, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type PiAgentState, splitRequest } from "@fishcut/core/agent";
import {
	createDocument,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { ffmpegCache } from "@fishcut/core/ffmpeg";
import { PublishingStore } from "@fishcut/core/publishing";
import type { Locator, Page, Route } from "playwright";
import { openBrowser, until } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import type { Daemon } from "../../server/src/daemon.ts";
import { LOCAL_BUILTIN_TOOLS } from "../../server/src/pi-agent.ts";
import { buildWeb } from "../build.ts";
import { fakePi } from "./fake-pi.ts";
import {
	PHONE,
	REMOTE_NAME,
	remoteSetup,
	TAILNET,
	watchRefused,
} from "./remote-setup.ts";

const WORDS = "고양이 카페 소개 영상을 만들어 줘";
/** It goes with the first words, and is an asset of the project Pi makes later (#2718). */
const PHOTO = {
	name: "가게 창가.png",
	mimeType: "image/png",
	buffer: Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAJUbY98AAAAASUVORK5CYII=",
		"base64",
	),
};
const QUESTION = "가게 이름과 분위기를 알려 주세요.";
const ANSWER = "이름은 고양이 카페, 조용한 분위기로";
const VIDEO = "고양이 카페";
const RENAMED = "고양이 카페 여는 날";
const DONE = "제목을 여는 날에 맞췄습니다.";
const IN_ENGLISH = "영어판으로 만들어 줘";
const ENGLISH = "Cat cafe opening";
const VERSION_DONE = "영어판을 만들었습니다. 원본은 그대로 두었습니다.";
/** The one model there is, as a list says it: its name and its service. */
const MODEL = "테스트 모델 · 합성 서버";

interface Message {
	role: string;
	content: unknown;
	tool_calls?: { function: { name: string } }[];
}

/**
 * Asks before it makes the project; in the project it renames the video through the same tools a real model has, and makes
 * a language version when it is asked for one. `offered` is every tool Pi has offered it.
 */
function scriptedModel(offered: Set<string>) {
	const answer = (output: string | { name: string; args: object }) => {
		const chunk = (delta: object, reason: string | null) =>
			`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "phone", choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
		const delta =
			typeof output === "string"
				? { content: output }
				: {
						tool_calls: [
							{
								index: 0,
								id: `call_${crypto.randomUUID()}`,
								type: "function",
								function: {
									name: output.name,
									arguments: JSON.stringify(output.args),
								},
							},
						],
					};
		return new Response(
			`${chunk({ role: "assistant", ...delta }, null)}${chunk({}, typeof output === "string" ? "stop" : "tool_calls")}data: [DONE]\n\n`,
			{ headers: { "Content-Type": "text/event-stream" } },
		);
	};
	return Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const { tools, messages } = (await req.json()) as {
				tools: { function: { name: string } }[];
				messages: Message[];
			};
			for (const tool of tools) offered.add(tool.function.name);
			const last = messages.at(-1);
			const result = JSON.stringify(last?.content ?? "").replaceAll('\\"', '"');
			const ran =
				last?.role === "tool"
					? messages.findLast((m) => m.role === "assistant")?.tool_calls?.at(-1)
							?.function.name
					: undefined;
			if (tools.some((tool) => tool.function.name === "project_create")) {
				if (ran) return answer("영상을 만들었습니다.");
				return result.includes(ANSWER)
					? answer({ name: "project_create", args: { name: VIDEO } })
					: answer(QUESTION);
			}
			switch (ran) {
				case undefined:
					return result.includes(IN_ENGLISH)
						? answer({
								name: "fishcut_cli",
								args: { argv: ["create", "--lang", "en", "--name", ENGLISH] },
							})
						: answer({ name: "project_inspect", args: {} });
				case "fishcut_cli":
					return answer(VERSION_DONE);
				case "project_inspect":
					return answer({
						name: "command_propose",
						args: {
							revision: Number(/"revision"\s*:\s*(\d+)/.exec(result)?.[1]),
							label: "제목 바꾸기",
							commands: [
								{ type: "document.set_name", params: { name: RENAMED } },
							],
						},
					});
				case "command_propose":
					return answer({
						name: "command_apply",
						args: {
							proposal_id: /"proposal_id"\s*:\s*"([^"]+)"/.exec(result)?.[1],
						},
					});
				default:
					return answer(DONE);
			}
		},
	});
}

browserTest(
	"a video begun on a phone is a conversation first, then its own page, where Pi's last edit is taken back",
	async () => {
		const tmp = mkdtempSync("/tmp/fc-phone-home.");
		const pi = join(tmp, "pi");
		mkdirSync(pi);
		const offered = new Set<string>();
		const model = scriptedModel(offered);
		const connect = (id: string, name: string) =>
			writeFileSync(
				join(pi, "models.json"),
				JSON.stringify({
					providers: {
						local: {
							name: "합성 서버",
							baseUrl: `${model.url.origin}/v1`,
							api: "openai-completions",
							apiKey: "fixture",
							models: [{ id, name, reasoning: true }],
						},
					},
				}),
			);
		connect("phone", "테스트 모델");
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
				FISHCUT_PUBLIC_URL: `http://${REMOTE_NAME}:{port}`,
				FISHCUT_TEST_TAILNET: "1",
			},
		});
		const browser = await openBrowser({
			outDir: tmp,
			args: [`--host-resolver-rules=MAP ${REMOTE_NAME} 127.0.0.1`],
		});
		const refused: string[] = [];
		try {
			const names = async () =>
				(
					(await daemon.socketJson("/api/projects")) as {
						projects: { name: string }[];
					}
				).projects.map((project) => project.name);
			const context = await browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
			});
			watchRefused(context, refused);
			const phone = await context.newPage();
			phone.setDefaultTimeout(15_000);
			await phone.goto(`http://${REMOTE_NAME}:${daemon.port}/`);

			// the first screen is the prompt, also while there is no video
			const home = phone.getByTestId("phone-home");
			await home
				.getByRole("heading", { name: "어떤 영상을 만들까요?" })
				.waitFor();
			await home.getByTestId("phone-no-videos").waitFor();
			const field = phone.getByRole("textbox", { name: "프롬프트" });
			const send = phone.getByRole("button", { name: "전송", exact: true });
			await phone.getByRole("button", { name: "더 넣기" }).tap();
			await phone.getByLabel("사진 또는 영상 첨부").setInputFiles(PHOTO);
			await phone.getByRole("button", { name: `${PHOTO.name} 빼기` }).waitFor();
			await field.fill(WORDS);
			await send.tap();

			// Pi asks first: there is a conversation and no project yet, and the page loaded again is the same one
			const begun = phone.getByTestId("phone-new-video");
			await begun.getByText(QUESTION).waitFor();
			await begun
				.getByRole("log")
				.getByRole("img", { name: PHOTO.name })
				.waitFor();
			expect(new URL(phone.url()).hash).toMatch(/^#\/new\/.+/);
			expect(await names()).toEqual([]);
			await phone.reload();
			await begun.getByRole("log").getByText(WORDS, { exact: true }).waitFor();
			// the picture itself was this page's: now there is its name
			await begun.getByRole("log").getByText(PHOTO.name).waitFor();
			await begun.getByText(QUESTION).waitFor();

			// the home keeps it among the videos, with what Pi said last
			await phone.getByRole("button", { name: "뒤로" }).tap();
			const row = home.locator("button[data-conversation-id]");
			await row.getByText(WORDS, { exact: true }).waitFor();
			await row.getByText(QUESTION).waitFor();
			await row.tap();
			await begun.getByText(QUESTION).waitFor();

			// the answer makes the project: the page becomes the video's, and the request goes on there
			await field.fill(ANSWER);
			await send.tap();
			const video = phone.getByTestId("mobile-project");
			await video.waitFor();
			expect(new URL(phone.url()).hash).toMatch(/^#\/p\/.+/);
			const id = new URL(phone.url()).hash.slice("#/p/".length);
			// the photo of the first words is the project's now, as they name it
			const { agent } = (await daemon.socketJson(
				`/api/projects/${id}/agent`,
			)) as { agent: PiAgentState };
			const [photo] = splitRequest(agent.messages[0]?.text ?? "").files;
			expect(photo?.name).toBe(PHOTO.name);
			const { doc } = (await daemon.socketJson(`/api/projects/${id}`)) as {
				doc: VideoDocument;
			};
			expect(doc.assets.map((asset) => [asset.id, asset.kind])).toEqual([
				[photo?.asset_id ?? "", "image"],
			]);
			await video.getByRole("log").getByText(DONE).waitFor();
			await until(
				async () => (await names()).join() === RENAMED,
				"Pi's edit of the document",
			);

			// what Pi changed last is under its answer, with the way back and forth
			const edit = phone.getByTestId("phone-ai-edit");
			await edit.getByText("제목 바꾸기").waitFor();
			await phone.getByRole("heading", { name: RENAMED }).waitFor();
			await edit.getByRole("button", { name: "실행 취소" }).tap();
			await edit.getByText("실행 취소함").waitFor();
			await phone.getByRole("heading", { name: VIDEO, exact: true }).waitFor();
			expect(await names()).toEqual([VIDEO]);
			await edit.getByRole("button", { name: "다시 실행" }).tap();
			await edit.getByRole("button", { name: "실행 취소" }).waitFor();
			expect(await names()).toEqual([RENAMED]);

			// another language is a video of its own (#2716): the answer has a card that opens it, and this one stays as it is
			await field.fill(IN_ENGLISH);
			await send.tap();
			const log = video.getByRole("log");
			await log.getByText(VERSION_DONE).waitFor();
			expect((await names()).sort()).toEqual([ENGLISH, RENAMED].sort());
			const card = log.getByRole("button", { name: ENGLISH });
			await card.getByText("영어판").waitFor();
			const asked = phone.url();
			await card.tap();
			await phone.getByRole("heading", { name: ENGLISH }).waitFor();
			expect(phone.url()).not.toBe(asked);
			// it begins with its source's words, and back is the conversation it was asked in
			await video.getByRole("button", { name: "대본을 영어로" }).tap();
			expect(await field.inputValue()).toStartWith(
				"대본과 화면 글자를 영어로 옮겨 줘.",
			);
			await phone.getByTestId("back-to-projects").tap();
			await phone.getByRole("heading", { name: RENAMED }).waitFor();
			await log.getByText(VERSION_DONE).waitFor();

			// back is the home, not the conversation the video came from, and the video has one row
			await phone.getByTestId("back-to-projects").tap();
			await home
				.locator("button[data-project-id]", { hasText: RENAMED })
				.waitFor();
			await until(async () => (await row.count()) === 0, "one row for it");
			// its prompt begins the next video
			await home.getByRole("button", { name: /^새 영상/ }).waitFor();
			expect(await field.inputValue()).toBe("");
			// its list of models names the service they come from, as the Mac's does (#2590)
			await home.getByRole("button", { name: "더 넣기" }).tap();
			await phone.getByRole("combobox", { name: "모델" }).tap();
			await phone.getByRole("option", { name: MODEL }).waitFor();
			await phone.getByRole("option", { name: "기본값 사용" }).tap();
			await phone
				.getByTestId("phone-add")
				.getByRole("button", { name: "닫기" })
				.tap();

			// the model and the reasoning a conversation begins with are the Mac's own, changed from here (#2715)
			const settings = async () => {
				await phone.getByTestId("phone-sidebar").tap();
				await phone.getByTestId("app-settings").tap();
			};
			await settings();
			const defaults = phone.getByTestId("phone-model-defaults");
			const notice = phone.getByTestId("phone-notice");
			const choose = async (
				what: string,
				option: string | RegExp,
				said: string,
			) => {
				await defaults.getByRole("combobox", { name: what }).tap();
				await phone.getByRole("option", { name: option }).tap();
				await notice.getByText(said).waitFor();
			};
			await choose("기본 모델", MODEL, "기본 모델을 바꿨습니다");
			await choose("기본 추론 강도", /^높음/, "기본 추론 강도를 바꿨습니다");
			expect(await daemon.socketJson("/api/agent/models")).toMatchObject({
				default_model: "local/phone",
				default_thinking_level: "high",
			});
			await phone.getByTestId("settings-back").tap();
			await home.waitFor();
			// one that is not connected any more is said to be gone, as the Mac's settings say it
			connect("other", "다른 모델");
			await settings();
			await defaults.getByText("저장한 모델을 사용할 수 없습니다.").waitFor();
			await phone.getByTestId("settings-back").tap();
			await home.waitFor();
			expect(refused).toEqual([]);
			// a video begun on a phone is made with Fishcut's tools: this Mac's shell and files are for its own window (#2565)
			expect([...offered]).toContain("project_create");
			expect([...offered]).toContain("command_apply");
			for (const tool of LOCAL_BUILTIN_TOOLS)
				expect([...offered]).not.toContain(tool);
		} finally {
			await browser.close();
			await daemon.stop();
			model.stop(true);
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90_000,
);

const heightOf = async (part: Locator) =>
	Math.round((await part.boundingBox())?.height ?? 0);

/** One channel with one post and its numbers, as a sync on the Mac keeps them. */
function seedMetrics(dataDir: string) {
	const store = new PublishingStore(join(dataDir, "publishing"));
	const at = new Date(Date.now() - 86_400_000).toISOString();
	store.saveChannel({
		id: "ig",
		platform: "instagram",
		name: "test_channel",
		createdAt: at,
	});
	store.saveRecord({
		id: "record-1",
		project: "/p",
		channelId: "ig",
		platform: "instagram",
		filename: "a.mp4",
		sha256: "0",
		bytes: 1,
		title: "합성 게시물",
		privacy: "public",
		postId: "post-1",
		url: "https://www.instagram.com/reel/fixture",
		status: "complete",
		approval: "a",
		createdAt: at,
	});
	store.saveSnapshot({
		recordId: "record-1",
		platform: "instagram",
		fetchedAt: at,
		values: { views: 12_345, likes: 678 },
		gaps: [],
	});
}

/** 지표 and its 동기화 on a phone. The service is a read this holds back until it says how many views there are. */
async function syncsFromAfar(phone: Page, daemon: Daemon) {
	const { publisher } = daemon;
	const page = phone.getByTestId("metrics-page");
	const sync = page.getByRole("button", { name: "동기화" });
	const said = phone.getByTestId("phone-notice");
	const views = (count: string) => page.getByText(count).first().waitFor();
	await page.getByText("합성 게시물").first().waitFor();
	await views("12,345");
	// a channel is connected on the Mac
	for (const name of ["채널 연결", "연결"])
		expect(await page.getByRole("button", { name }).count(), name).toBe(0);

	let reading = Promise.withResolvers<number>();
	const read = spyOn(publisher, "syncChannel").mockImplementation(
		async (channelId) => {
			const attemptedAt = new Date().toISOString();
			const count = await reading.promise;
			publisher.store.saveSnapshot({
				recordId: "record-1",
				platform: "instagram",
				fetchedAt: attemptedAt,
				values: { views: count, likes: 678 },
				gaps: [],
			});
			publisher.store.updateChannelAnalysis(channelId, () => ({
				channelId,
				videos: [],
				stats: [],
				errors: [],
				sync: { attemptedAt, syncedAt: attemptedAt, listed: 1, added: 1 },
			}));
			reading = Promise.withResolvers();
			return {
				channelId,
				platform: "instagram",
				name: "test_channel",
				attemptedAt,
				status: "synced",
				listed: 1,
				added: 1,
				observed: 1,
				errors: [],
			};
		},
	);
	/** A press that cannot reach the Mac: the reason, which goes by itself, over the numbers that were read. */
	const unreachable = async (shown: string) => {
		await sync.tap();
		await said.getByText("Mac에 연결할 수 없습니다.").waitFor();
		expect(await said.locator("[data-failed]").count()).toBe(1);
		await page.getByRole("alert").waitFor();
		await views(shown);
	};
	const again = async () => {
		await page.getByRole("alert").waitFor({ state: "detached" });
		await until(async () => (await said.textContent()) === "", "it goes");
	};
	/** What becomes of the requests of 동기화: the press alone, or each one. */
	const path = /\/publishing\/sync$/;
	const pressed = (what: (route: Route) => Promise<void>) =>
		phone.route(path, (route) =>
			route.request().method() === "POST" ? what(route) : route.fallback(),
		);
	try {
		await sync.tap();
		await page.getByText("채널 1개 읽는 중").waitFor();
		expect(await sync.isEnabled()).toBe(false);
		reading.resolve(23_456);
		await said.getByText("1개 채널을 읽었습니다. 새 영상 1개").waitFor();
		await views("23,456");
		await until(() => sync.isEnabled(), "it can be pressed again");

		// the Mac is out of reach until it answers again; so it is when Fishcut is not running and Tailscale answers for it
		await phone.context().setOffline(true);
		await unreachable("23,456");
		await phone.context().setOffline(false);
		await again();
		await phone.route(path, (route) => route.fulfill({ status: 502 }));
		await unreachable("23,456");
		await phone.unroute(path);
		await again();
		expect(read).toHaveBeenCalledTimes(1);

		// only the answer is lost, as to a phone that slept: the Mac reads on, and the page sees its end
		await pressed(async (route) => {
			void daemon.channelSync.syncAll();
			await route.abort("connectionfailed");
		});
		await sync.tap();
		await until(() => sync.isEnabled(), "the press is over");
		await page.getByText("채널 1개 읽는 중").waitFor();
		expect(await said.textContent()).toBe("");
		await phone.unroute(path);
		// what the page last read is no answer to a press that does not reach the Mac
		await phone.context().setOffline(true);
		await unreachable("23,456");
		await phone.context().setOffline(false);
		await again();
		reading.resolve(34_567);
		await views("34,567");
		await page.getByText("채널 1개 읽는 중").waitFor({ state: "detached" });

		// or the Mac was done by the time the phone could ask. No service answers sooner than the Mac tells the phone how
		// things stood as it was pressed
		const before = phone
			.waitForRequest((r) => path.test(r.url()) && r.method() === "GET")
			.then((r) => r.response());
		await pressed(async (route) => {
			await before;
			reading.resolve(45_678);
			await daemon.channelSync.syncAll();
			await route.abort("connectionfailed");
		});
		await sync.tap();
		await views("45,678");
		await until(() => sync.isEnabled(), "the press is over");
		expect(await said.textContent()).toBe("");
		await phone.unroute(path);
	} finally {
		read.mockRestore();
	}
}

browserTest(
	"a phone's home says what Pi does in every video and takes the person to the answer it waits for",
	async () => {
		const pi = fakePi();
		const refused: string[] = [];
		let close = async () => {};
		try {
			const setup = await remoteSetup({
				videos: ["유료 장면", "작업 중인 영상", "조용한 영상"],
				seed: seedMetrics,
			});
			close = setup.close;
			const [asking, working, quiet] = setup.videos.map((doc) => doc.id);
			if (!asking || !working || !quiet) throw new Error("three videos");
			// the Mac went on in a second conversation, and Pi waits there
			const second = "0b9d7c1e-3f2a-4c5d-8e6f-7a8b9c0d1e2f";
			pi.talkOf(asking).messages = [{ role: "user", text: "첫 대화" }];
			Object.assign(pi.talkOf(asking, second), {
				messages: [{ role: "user", text: "로봇 손 장면을 만들어 줘" }],
				running: true,
			});
			pi.approvals.set(asking, {
				id: "paid-1",
				operation: "video.generate",
				model: "fixture/video",
				provider: "fixture",
				estimated_usd: 0.42,
				max_cost_usd: 0.6,
			});
			Object.assign(pi.talkOf(working), {
				messages: [{ role: "user", text: "컷을 다듬어 줘" }],
				running: true,
			});
			Object.assign(pi.talkOf(quiet, second), {
				messages: [
					{ role: "user", text: "제목을 줄여 줘" },
					{ role: "assistant", text: "**제목**을 줄였습니다." },
				],
			});

			const context = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
			});
			watchRefused(context, refused);
			const phone = await context.newPage();
			phone.setDefaultTimeout(15_000);
			await phone.goto(`${setup.origin}/`);
			const home = phone.getByTestId("phone-home");
			const page = phone.getByTestId("mobile-project");
			const row = (id: string) =>
				home.locator(`button[data-project-id="${id}"]`);
			const kind = (id: string) => row(id).getAttribute("data-kind");
			const back = async () => {
				await phone.getByTestId("back-to-projects").tap();
				await home.waitFor();
			};

			// the one that waits for the person is first, with the most it can cost
			await row(asking).getByText("승인 기다림, 최대 $0.60").waitFor();
			await row(working).getByText("Pi 작업 중").waitFor();
			await row(quiet).getByText("제목을 줄였습니다.").waitFor();
			expect(
				await home
					.locator("button[data-project-id]")
					.evaluateAll((rows) =>
						rows.slice(0, 2).map((el) => el.getAttribute("data-project-id")),
					),
			).toEqual([asking, working]);

			// it opens on the conversation that waits, not on the video's first one, and is answered there
			await row(asking).tap();
			await page.getByRole("log").getByText("로봇 손 장면을").waitFor();
			const approval = page.getByTestId("pi-production-approval");
			await approval.getByText("영상 만들기, 최대 $0.60").waitFor();
			expect(await page.getByRole("textbox").count()).toBe(0);
			await approval.getByRole("button", { name: "1회 승인" }).tap();
			await approval.waitFor({ state: "detached" });
			expect(pi.resolved).toEqual([
				{ project: asking, id: "paid-1", approved: true },
			]);
			await back();

			// words for a video Pi works on wait: they can be typed, and go when it is done
			const field = home.getByRole("textbox", { name: "프롬프트" });
			const send = home.getByRole("button", { name: "전송", exact: true });
			const target = home.getByTestId("phone-target");
			await field.fill("자막도 키워 줘");
			await target.tap();
			await phone
				.getByTestId("phone-targets")
				.locator(`button[data-project-id="${working}"]`)
				.tap();
			await home.getByText("Pi가 이 영상에서 작업 중입니다.").waitFor();
			expect(await field.inputValue()).toBe("자막도 키워 줘");
			expect(await send.isEnabled()).toBe(false);
			pi.finish(working, "컷을 다듬었습니다.");
			// the person was not there: its answer is news until the video is opened
			await row(working).getByText("새 답, 컷을 다듬었습니다.").waitFor();
			expect(await kind(working)).toBe("answer");
			await send.tap();
			await page.getByRole("log").getByText("자막도 키워 줘").waitFor();
			expect(pi.prompts).toEqual([
				{ project: working, conversation: "default", text: "자막도 키워 줘" },
			]);
			pi.finish(working, "자막을 키웠습니다.");
			await page.getByRole("log").getByText("자막을 키웠습니다.").waitFor();
			// the picture lies over the conversation's list, and a short one begins under it
			const picture = page.locator("#mobile-preview");
			const over = await picture.boundingBox();
			const first = await page.getByRole("log").boundingBox();
			expect(first?.y).toBeGreaterThanOrEqual(
				(over?.y ?? Number.NaN) + (over?.height ?? Number.NaN),
			);
			// what may be asked next is the same for every video: an AI's edit and a length over a minute bring no other words
			const moved = setup.daemon.projects.get(working).apply({
				commands: {
					type: "segment.move",
					params: { segment_id: "seg-caption", at_us: 60_000_000 },
				},
				actor: "ai",
				label: "자막 옮기기",
			});
			expect(moved.ok).toBe(true);
			await page
				.getByTestId("phone-ai-edit")
				.getByText("자막 옮기기")
				.waitFor();
			expect(
				await page
					.getByRole("list", { name: "추천 요청" })
					.getByRole("button")
					.allInnerTexts(),
			).toEqual(["첫 3초를 더 세게", "나레이션을 차분하게"]);
			await back();
			// read on its page: no news, and the home's prompt is for a new video again
			await until(
				async () => (await kind(working)) === "quiet",
				"the answer is read",
			);
			expect(await field.inputValue()).toBe("");
			expect(await target.textContent()).toBe("새 영상");

			// a long conversation: reading back folds the picture, new words at the end move nothing that is read, and the
			// way to the end gives the picture back for good (it once folded and opened again without end). The list keeps its
			// own height meanwhile: an iPhone counts a list's place from the top while a finger moves it, so one that grows as
			// the picture folds is thrown back to its end (iOS 27.2, which no browser here shows)
			const long = pi.talkOf(quiet, second);
			long.messages = Array.from({ length: 12 }, (_, n) => [
				{ role: "user" as const, text: `${n + 1}번째 요청` },
				{
					role: "assistant" as const,
					text: "한 줄을 바꿨습니다.\n\n".repeat(4),
				},
			]).flat();
			long.running = true;
			await row(quiet).tap();
			const tall = await heightOf(picture);
			await page.getByRole("log").getByText("12번째 요청").waitFor();
			/** Moves the list, if a place is given, and says how high it is. */
			const list = (top?: number) =>
				page.getByRole("log").evaluate((log, top) => {
					let box = log.parentElement;
					while (box && getComputedStyle(box).overflowY !== "auto")
						box = box.parentElement;
					if (top !== undefined) box?.scrollTo({ top });
					return box?.clientHeight;
				}, top);
			const room = await list(-900);
			await until(
				async () => (await heightOf(picture)) < 70,
				"the picture folds",
			);
			expect(await list()).toBe(room);
			const read = page.getByText("8번째 요청");
			const place = async () => (await read.boundingBox())?.y ?? Number.NaN;
			const before = await place();
			pi.finish(quiet, "새로 온 답입니다.\n\n".repeat(6), second);
			await page.getByText("새로 온 답입니다.").last().waitFor();
			expect(Math.abs((await place()) - before)).toBeLessThan(2);
			await page.getByRole("button", { name: "최근 메시지" }).tap();
			await until(
				async () => (await heightOf(picture)) === tall,
				"the picture is whole again",
			);
			await phone.waitForTimeout(800);
			expect(await heightOf(picture)).toBe(tall);
			await back();

			// the sidebar is the home's own: the browser's forward under it leaves it behind
			await phone.getByTestId("phone-sidebar").tap();
			await phone.getByTestId("phone-drawer").waitFor();
			await phone.goForward();
			await page.waitFor();
			expect(await phone.getByTestId("phone-drawer").count()).toBe(0);
			await back();
			expect(await phone.getByTestId("phone-drawer").count()).toBe(0);

			// 지표: the Mac's numbers, and the button that has the Mac read its channels again (#2719)
			await phone.getByTestId("phone-sidebar").tap();
			await phone.getByTestId("nav-metrics").tap();
			await syncsFromAfar(phone, setup.daemon);
			await phone.getByRole("button", { name: "뒤로" }).tap();

			// the phone's own settings are the theme; what needs the Mac is named, not offered
			await phone.getByTestId("phone-sidebar").tap();
			await phone.getByTestId("app-settings").tap();
			await phone.getByRole("button", { name: "어두운 화면" }).tap();
			expect(
				await phone.evaluate(() => document.documentElement.dataset.theme),
			).toBe("dark");
			await phone.getByTestId("settings-back").tap();
			await home.waitFor();
			expect(refused).toEqual([]);
		} finally {
			pi.restore();
			await close();
		}
	},
	90_000,
);

browserTest(
	"what a person types on a phone stays with what it was typed for",
	async () => {
		const pi = fakePi();
		const WORKSPACE = "fishcut:workspace";
		const refused: string[] = [];
		let close = async () => {};
		try {
			const setup = await remoteSetup({ videos: ["유료 장면"] });
			close = setup.close;
			const video = setup.videos[0]?.id ?? "";
			const older = "0b9d7c1e-3f2a-4c5d-8e6f-7a8b9c0d1e2f";
			pi.talkOf(video, older).messages = [
				{ role: "user", text: "처음 말" },
				{ role: "assistant", text: "처음 답" },
			];
			pi.talkOf(video).messages = [
				{ role: "user", text: "나중 말" },
				{ role: "assistant", text: "나중 답" },
			];

			const context = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
			});
			watchRefused(context, refused);
			const phone = await context.newPage();
			phone.setDefaultTimeout(15_000);
			await phone.goto(`${setup.origin}/`);
			const home = phone.getByTestId("phone-home");
			const begun = phone.getByTestId("phone-new-video");
			const page = phone.getByTestId("mobile-project");
			const field = phone.getByRole("textbox", { name: "프롬프트" });
			const send = phone.getByRole("button", { name: "전송", exact: true });
			const stop = phone.getByRole("button", { name: "중지" });
			const back = async () => {
				await phone.getByRole("button", { name: "뒤로" }).tap();
				await home.waitFor();
			};
			const lose = (path: RegExp) =>
				phone.route(path, (route) => route.abort("connectionfailed"), {
					times: 1,
				});
			const row = (id: string) =>
				home.locator(`button[data-conversation-id="${id}"]`);
			/** Sends the home's words for a new video; the conversation it is begun in. */
			const begin = async (words: string) => {
				await send.tap();
				await begun.getByRole("log").getByText(words).waitFor();
				return new URL(phone.url()).hash.slice("#/new/".length);
			};

			// no conversation could be opened for the new video: its words stay, with the reason
			await lose(/\/workspace\/conversations/);
			await field.fill("바다 영상");
			await send.tap();
			await home.getByRole("alert").waitFor();
			expect(await field.inputValue()).toBe("바다 영상");
			// the first request is lost: they are back on its page, and the home says so
			await lose(/\/workspace\/prompt/);
			await send.tap();
			await begun.getByRole("alert").waitFor();
			expect(await field.inputValue()).toBe("바다 영상");
			await back();
			await home.getByText("보내지 못했습니다").tap();
			const sea = await begin("바다 영상");

			// Pi plans it: the next new video waits, and a read that is lost does not take its row away
			await back();
			await row(sea).getByText("Pi 작업 중").waitFor();
			await field.fill("산 영상");
			await home.getByText("Pi가 앞의 새 영상을 구상하고 있습니다.").waitFor();
			expect(await send.isEnabled()).toBe(false);
			const read = /\/api\/agent\/workspace\?/;
			await lose(read);
			await phone.waitForEvent("requestfailed", (r) => read.test(r.url()));
			await phone.waitForResponse(read);
			expect(await row(sea).count()).toBe(1);
			pi.finish(WORKSPACE, "바다는 몇 초로 할까요?", sea);
			await row(sea).getByText("바다는 몇 초로 할까요?").waitFor();
			// the 추론 강도 chosen on the home goes with the words
			await home.getByRole("button", { name: "더 넣기" }).tap();
			await phone.getByRole("combobox", { name: "추론 강도" }).tap();
			await phone.getByRole("option", { name: "높음" }).tap();
			await phone
				.getByTestId("phone-add")
				.getByRole("button", { name: "닫기" })
				.tap();
			const hill = await begin("산 영상");
			expect(pi.prompts).toEqual([
				{ project: WORKSPACE, conversation: sea, text: "바다 영상" },
				{
					project: WORKSPACE,
					conversation: hill,
					text: "산 영상",
					thinking: "high",
				},
			]);
			pi.finish(WORKSPACE, "산은 몇 초로 할까요?", hill);
			await begun.getByText("산은 몇 초로 할까요?").waitFor();

			// each of them keeps its own words
			await field.fill("30초로");
			await back();
			await row(sea).tap();
			await begun.getByText("바다는 몇 초로 할까요?").waitFor();
			expect(await field.inputValue()).toBe("");
			await back();
			await row(hill).tap();
			await begun.getByText("산은 몇 초로 할까요?").waitFor();
			expect(await field.inputValue()).toBe("30초로");
			await back();

			// a video opens on the conversation where words of the person wait, not on the one used last
			const open = () =>
				home.locator(`button[data-project-id="${video}"]`).tap();
			await open();
			await page.getByText("나중 답").waitFor();
			await phone.getByRole("button", { name: "대화 기록" }).tap();
			await phone.getByRole("dialog").getByText("처음 말").tap();
			await page.getByText("처음 답").waitFor();
			await field.fill("자막을 키워 줘");
			await back();
			await open();
			await page.getByText("처음 답").waitFor();
			expect(await field.inputValue()).toBe("자막을 키워 줘");
			// what is typed while Pi works is not written over when the person stops it
			await send.tap();
			await stop.waitFor();
			await field.fill("음악은 조용하게");
			await stop.tap();
			await stop.waitFor({ state: "detached" });
			expect(await field.inputValue()).toBe("음악은 조용하게");

			// a paid step comes up where 중지 was: a tap that was on its way there must not approve it
			await send.tap();
			await stop.waitFor();
			await phone.evaluate(() => {
				new MutationObserver((_, watch) => {
					const yes = document.querySelector<HTMLButtonElement>(
						'[data-testid="pi-production-approval"] button:last-child',
					);
					if (!yes) return;
					watch.disconnect();
					document.body.dataset.approve = yes.disabled ? "off" : "on";
				}).observe(document.body, { childList: true, subtree: true });
			});
			pi.approvals.set(video, {
				id: "paid-1",
				operation: "video.generate",
				model: "fixture/video",
				max_cost_usd: 0.6,
			});
			const approval = page.getByTestId("pi-production-approval");
			await approval.waitFor();
			expect(await phone.evaluate(() => document.body.dataset.approve)).toBe(
				"off",
			);
			await approval.getByRole("button", { name: "거절" }).tap();
			await approval.waitFor({ state: "detached" });
			expect(pi.resolved).toEqual([
				{ project: video, id: "paid-1", approved: false },
			]);
			expect(refused).toEqual([]);
		} finally {
			pi.restore();
			await close();
		}
	},
	90_000,
);

/**
 * What `remoteSetup` writes for a video whose version is a project imported from its draft, as `capcut import` leaves
 * it. `counted` names the projects the daemon has as opened in the app.
 */
function videoAndItsVersion() {
	const video = createDocument({ name: "원본 영상" });
	const version = createDocument({ name: "copy-v1" });
	const seed = (dataDir: string) => {
		const tmp = dirname(dataDir);
		const draft = join(tmp, "com.lveditor.draft", "copy-v1");
		mkdirSync(draft, { recursive: true });
		writeFileSync(join(draft, "draft_info.json"), "{}");
		const put = (folder: string, path: string, text: string) => {
			const file = join(tmp, "projects", folder, path);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text);
		};
		put(
			"video",
			"document.json",
			serializeDocument({
				...video,
				draft_links: [
					{
						path: draft,
						name: "linked",
						linked_at: "2026-12-16T00:00:00.000Z",
						sounds: [],
					},
				],
			}),
		);
		put("copy", "document.json", serializeDocument(version));
		put(
			"copy",
			"capcut-source/draft_meta_info.json",
			JSON.stringify({ draft_fold_path: draft }),
		);
	};
	const counted = (daemon: {
		projects: {
			list(): readonly { appOpenedAt?: Date; doc: { name: string } }[];
		};
	}) =>
		daemon.projects
			.list()
			.filter((p) => p.appOpenedAt)
			.map((p) => p.doc.name)
			.sort();
	return { version, seed, counted, both: ["copy-v1", "원본 영상"].join() };
}

// #2726: the row of a video opens the version where Pi works. A draft project is not kept for the next daemon, so the
// daemon hears of the video too, as it does when the Mac opens a version.
browserTest(
	"a phone's tap on a video Pi works on in a version counts the video and the version as opened",
	async () => {
		const pi = fakePi();
		const refused: string[] = [];
		let close = async () => {};
		try {
			const { version, seed, counted, both } = videoAndItsVersion();
			const setup = await remoteSetup({ seed });
			close = setup.close;
			Object.assign(pi.talkOf(version.id), {
				messages: [{ role: "user", text: "이 판을 다듬어 줘" }],
				running: true,
			});

			const context = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
			});
			watchRefused(context, refused);
			const phone = await context.newPage();
			phone.setDefaultTimeout(15_000);
			await phone.goto(`${setup.origin}/`);
			const row = phone
				.getByTestId("phone-home")
				.locator(`button[data-project-id="${version.id}"]`);
			await row.getByText("Pi 작업 중").waitFor();
			expect(counted(setup.daemon)).toEqual([]);

			await row.tap();
			await phone.getByTestId("mobile-project").waitFor();
			await until(
				async () => counted(setup.daemon).join() === both,
				"both opens",
			);
			expect(refused).toEqual([]);
		} finally {
			pi.restore();
			await close();
		}
	},
	90_000,
);

// #2726: words sent from the home take the person into the video they are for
browserTest(
	"words sent from a phone's home to a video count the video and the version as opened",
	async () => {
		const pi = fakePi();
		const refused: string[] = [];
		let close = async () => {};
		try {
			const { version, seed, counted, both } = videoAndItsVersion();
			const setup = await remoteSetup({ seed });
			close = setup.close;
			Object.assign(pi.talkOf(version.id), {
				messages: [{ role: "user", text: "이 판을 다듬어 줘" }],
				running: true,
			});

			const context = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
			});
			watchRefused(context, refused);
			const phone = await context.newPage();
			phone.setDefaultTimeout(15_000);
			await phone.goto(`${setup.origin}/`);
			const home = phone.getByTestId("phone-home");
			const row = home.locator(`button[data-project-id="${version.id}"]`);
			await row.getByText("Pi 작업 중").waitFor();
			// its answer is news until the video is opened, so the home still leads to this version
			pi.finish(version.id, "다듬었습니다.");
			await row.getByText("새 답, 다듬었습니다.").waitFor();

			await home.getByTestId("phone-target").tap();
			await phone
				.getByTestId("phone-targets")
				.locator(`button[data-project-id="${version.id}"]`)
				.tap();
			await phone
				.getByRole("textbox", { name: "프롬프트" })
				.fill("자막도 키워 줘");
			expect(counted(setup.daemon)).toEqual([]);
			await phone.getByRole("button", { name: "전송", exact: true }).tap();
			await phone.getByTestId("mobile-project").waitFor();
			await until(
				async () => counted(setup.daemon).join() === both,
				"both opens",
			);
			expect(pi.prompts.map((p) => p.project)).toEqual([version.id]);
			expect(refused).toEqual([]);
		} finally {
			pi.restore();
			await close();
		}
	},
	90_000,
);

browserTest(
	"a phone lists no 분석 프로젝트, and the address of one opens its conversation to read on",
	async () => {
		const pi = fakePi();
		const refused: string[] = [];
		let close = async () => {};
		try {
			const setup = await remoteSetup({ videos: ["조용한 영상"] });
			close = setup.close;
			const video = setup.videos[0]?.id ?? "";
			// only the Mac makes one (#2542)
			const made = await fetch("http://localhost/api/projects", {
				unix: setup.socket,
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					analysis: { url: "https://www.instagram.com/reel/SYNTHETIC01/" },
				}),
			});
			const analysis = ((await made.json()) as { project: { id: string } })
				.project.id;
			expect(setup.daemon.projects.get(analysis).id).toBe(analysis);
			pi.talkOf(video).messages = [{ role: "user", text: "제목을 줄여 줘" }];
			Object.assign(pi.talkOf(analysis), {
				messages: [
					{ role: "user", text: "이 영상을 분석해 줘" },
					{ role: "assistant", text: "이 구성으로 만들까요?" },
				],
				template_proposal: {
					id: "one",
					name: "example-template",
					frame: "fullscreen",
					label: "비교 설명",
					summary: "둘을 번갈아 보인다",
					card_summary: "번갈아 보기",
					tone: ["짧게 말한다"],
					assets: [],
					source: {},
					steps: [
						{
							start_us: 0,
							end_us: 1_600_000,
							label: "문제",
							rule: "첫 화면에서",
						},
					],
				},
			});

			const context = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
			});
			watchRefused(context, refused);
			const phone = await context.newPage();
			phone.setDefaultTimeout(15_000);
			await phone.goto(`${setup.origin}/`);
			const home = phone.getByTestId("phone-home");
			await home.locator(`button[data-project-id="${video}"]`).waitFor();
			await phone.getByTestId("phone-sidebar").tap();
			const drawer = phone.getByTestId("phone-drawer");
			await drawer.getByText("제목을 줄여 줘").waitFor();
			expect(await drawer.getByText("이 영상을 분석해 줘").count()).toBe(0);
			expect(await drawer.getByTestId("nav-analysis").count()).toBe(0);
			await drawer.getByTestId("nav-videos").tap();
			await phone.locator(`button[data-project-id="${video}"]`).waitFor();
			expect(
				await phone.locator(`button[data-project-id="${analysis}"]`).count(),
			).toBe(0);

			// the Mac's address of it: its words and its 구성 제안, which is answered on the Mac, and no place for a picture
			await phone.goto(`${setup.origin}/#/analysis/${analysis}`);
			const page = phone.getByTestId("mobile-project");
			await page.getByRole("log").getByText("이 구성으로 만들까요?").waitFor();
			const proposal = page.getByTestId("template-proposal");
			await proposal.getByText("둘을 번갈아 보인다").waitFor();
			expect(await proposal.getByRole("button").count()).toBe(0);
			await page.getByRole("button", { name: "더 넣기" }).tap();
			const add = phone.getByTestId("phone-add");
			await add.getByText("모델", { exact: true }).first().waitFor();
			expect(await add.locator('input[type="file"]').count()).toBe(0);
			expect(refused).toEqual([]);
			if (process.env.FISHCUT_E2E_OUT) {
				await phone.keyboard.press("Escape");
				await add.waitFor({ state: "detached" });
				await phone.screenshot({
					path: join(process.env.FISHCUT_E2E_OUT, "phone-analysis.png"),
				});
			}
		} finally {
			pi.restore();
			await close();
		}
	},
	90_000,
);
