// proof: heavy browser
// 권한 모드 in the AI 작업실 (#2572): the picker and the card over the real daemon, its gate and its sandbox. Only the model
// is scripted. What each mode allows is agent-permission.e2e.test.ts of the daemon; here it is what a person does. The
// approval cards of the script and the draft (#2791) are answered in the same place, so they are here too.
import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { PiAgentState } from "@fishcut/core/agent";
import { FFMPEG, ffmpegCache } from "@fishcut/core/ffmpeg";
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
import { openEditorPage } from "./edit-helpers.ts";

// the sandbox is macOS's: elsewhere every command is asked for another reason
const macTest = process.platform === "darwin" ? browserTest : test.skip;

type Call = readonly [tool: string, args: object];
/** What the model answers next: calls of tools, or its last words. */
type Step = readonly Call[] | string;

function scriptedModel() {
	const script: Step[] = [];
	let calls = 0;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch() {
			const step = script.shift() ?? "Nothing left to do.";
			const chunk = (delta: object, finish_reason: string | null) =>
				`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
			const output =
				typeof step === "string"
					? { content: step }
					: {
							tool_calls: step.map(([name, args], index) => ({
								index,
								id: `call_${++calls}`,
								type: "function",
								function: { name, arguments: JSON.stringify(args) },
							})),
						};
			return new Response(
				chunk({ role: "assistant", ...output }, null) +
					chunk({}, typeof step === "string" ? "stop" : "tool_calls") +
					"data: [DONE]\n\n",
				{ headers: { "content-type": "text/event-stream" } },
			);
		},
	});
	return { script, server };
}

interface Studio {
	page: Page;
	browser: BrowserSession;
	daemon: DaemonSession;
	script: Step[];
	/** A folder outside every project. */
	outside: string;
	/** The approval answers the page and the editor's window sent. */
	answers: unknown[];
}

async function studio(work: (studio: Studio) => Promise<void>) {
	const dir = realpathSync.native(mkdtempSync("/tmp/fc-permission-ui-"));
	const pi = join(dir, "pi");
	const outside = join(dir, "outside");
	for (const folder of [pi, outside]) mkdirSync(folder);
	const model = scriptedModel();
	writeFileSync(
		join(pi, "models.json"),
		JSON.stringify({
			providers: {
				local: {
					baseUrl: `${model.server.url.origin}/v1`,
					api: "openai-completions",
					apiKey: "fixture",
					models: [{ id: "fixture", name: "Fixture Editor" }],
				},
			},
		}),
	);
	writeFileSync(
		join(pi, "settings.json"),
		JSON.stringify({ defaultProvider: "local", defaultModel: "fixture" }),
	);
	let daemon: DaemonSession | undefined;
	let browser: BrowserSession | undefined;
	try {
		daemon = await startDaemon({
			attach: false,
			env: {
				HOME: dir,
				PI_CODING_AGENT_DIR: pi,
				PI_OFFLINE: "1",
				FISHCUT_WEB_DIR: await buildWeb(join(dir, "web")),
				FISHCUT_PROJECTS_DIR: join(dir, "projects"),
				FISHCUT_FFMPEG_CACHE: ffmpegCache(),
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_CHANNEL_SYNC: "off",
				OPENROUTER_API_KEY: "fixture-only",
			},
		});
		browser = await openBrowser({
			outDir: process.env.FISHCUT_E2E_OUT ?? join(dir, "screens"),
			viewport: { width: 1440, height: 900 },
			timeoutMs: 20_000,
		});
		const { page } = browser;
		const answers: unknown[] = [];
		page.context().on("request", (request) => {
			if (new URL(request.url()).pathname.endsWith("/agent/approval"))
				answers.push(request.postDataJSON());
		});
		try {
			await work({
				page,
				browser,
				daemon,
				script: model.script,
				outside,
				answers,
			});
		} catch (error) {
			console.error(browser.errors, answers, await focused(page));
			console.error((await page.locator("body").innerText()).slice(0, 3000));
			throw error;
		}
		expect(browser.errors).toEqual([]);
	} finally {
		await browser?.close();
		await daemon?.stop();
		model.server.stop(true);
		rmSync(dir, { recursive: true, force: true });
	}
}

const leave = (command: string): Call => [
	"bash",
	{ command, outside_sandbox: true, reason: "시험 파일을 씁니다." },
];
const paid: Call = [
	"fishcut_cli",
	{
		argv: [
			"job",
			"image.generate",
			"--params",
			JSON.stringify({ model: "openrouter-seedream-4-5", prompt: "sky" }),
		],
	},
];

/** The hands of a person on one conversation. */
function hands(page: Page, room: Locator) {
	const field = room.getByRole("textbox", { name: "프롬프트" });
	const picker = room.getByTestId("ai-permission-mode");
	const mode = async (expected: "default" | "yolo") =>
		until(
			async () =>
				(await picker.getAttribute("data-permission-mode")) === expected &&
				(await picker.getAttribute("aria-busy")) === null,
			`the mode ${expected}`,
			15_000,
		);
	return {
		field,
		picker,
		mode,
		card: room.getByTestId("pi-permission-request"),
		approval: room.getByTestId("pi-stage-approval"),
		paid: room.getByTestId("pi-production-approval"),
		async send(text = "해 줘") {
			await field.fill(text);
			await field.press("Enter");
		},
		reads: (text: string) =>
			room.getByRole("log", { name: "대화" }).getByText(text).waitFor(),
		async choose(next: "default" | "yolo") {
			await picker.click();
			await page
				.locator(
					`[data-permission-mode-picker] [role="option"][data-permission-mode="${next}"]`,
				)
				.click();
			await mode(next);
		},
	};
}

const focused = (page: Page) =>
	page.evaluate(() => ({
		tag: document.activeElement?.tagName,
		text: document.activeElement?.textContent ?? "",
	}));

async function accessible(page: Page, selector: string) {
	await page.route("**/permission-axe.js", (route) =>
		route.fulfill({ body: axe.source, contentType: "application/javascript" }),
	);
	await page.addScriptTag({ url: "/permission-axe.js" });
	for (const colorScheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
		const found = await page.evaluate(async (root) => {
			const scan = (globalThis as typeof globalThis & { axe: typeof axe }).axe;
			const { violations } = await scan.run(root, {
				runOnly: {
					type: "tag",
					values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
				},
			});
			return violations.map(({ id, nodes }) => ({
				id,
				nodes: nodes.map((node) => node.failureSummary),
			}));
		}, selector);
		expect({ colorScheme, found }).toEqual({ colorScheme, found: [] });
	}
	await page.emulateMedia({ colorScheme: null, reducedMotion: null });
}

macTest(
	"a person answers the agent's requests in the conversation, and the mode decides what is asked",
	() =>
		studio(async ({ page, daemon, script, outside, answers }) => {
			const wrote = (name: string) => existsSync(join(outside, name));
			const { project } = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "하늘 브이로그" }),
			})) as { project: { id: string } };
			await page.goto(`${await daemon.launchUrl()}#/assistant/${project.id}`);
			const dock = page.getByTestId("ai-dock");
			const me = hands(page, dock);
			await me.mode("default");
			expect(await me.picker.innerText()).toBe("권한 기본");

			// ---- this once, while the person is typing the next message
			script.push(
				[leave(`echo one > '${outside}/once' # **한 번**`)],
				"첫 일을 마쳤습니다.",
			);
			await me.send();
			await me.field.pressSequentially("다음에는 ");
			await me.card.waitFor();
			expect((await focused(page)).tag).toBe("TEXTAREA");
			await page.keyboard.type("자막도");
			await page.keyboard.press("Enter");
			await Bun.sleep(700);
			await page.keyboard.press("Enter");
			expect(await me.field.inputValue()).toBe("다음에는 자막도");
			expect(answers).toEqual([]);
			expect(wrote("once")).toBe(false);
			expect(await me.card.innerText()).toContain(
				`echo one > '${outside}/once' # **한 번**`,
			);
			expect(await me.card.innerText()).toContain("시험 파일을 씁니다.");
			expect(await dock.getByText("Pi 작업 중").count()).toBe(0);
			const once = me.card.getByRole("button", { name: "이번만 실행" });
			await until(
				() =>
					once.evaluate(
						(button) =>
							!(button as HTMLButtonElement).disabled &&
							button.getAnimations().length === 0 &&
							getComputedStyle(button).opacity === "1",
					),
				"the card to take an answer",
			);
			await accessible(
				page,
				'[data-testid="pi-permission-request"], [data-testid="ai-permission-mode"]',
			);
			await me.card.getByRole("button", { name: "이번만 실행" }).click();
			await me.reads("첫 일을 마쳤습니다.");
			expect(wrote("once")).toBe(true);
			expect(await me.field.inputValue()).toBe("다음에는 자막도");

			// ---- the same command in this conversation is asked once
			const again = `echo x >> '${outside}/again'`;
			script.push([leave(again)], [leave(again)], "두 번 했습니다.");
			await me.send();
			await me.card
				.getByRole("button", { name: "이 대화에서 같은 명령 허용" })
				.click();
			await me.reads("두 번 했습니다.");
			expect(readFileSync(join(outside, "again"), "utf8")).toBe("x\nx\n");
			expect(answers).toHaveLength(2);

			// ---- three calls, with the keyboard: an Enter pressed again does not answer the next request
			script.push(
				[
					leave(`echo a > '${outside}/first'`),
					["write", { path: join(outside, "second"), content: "둘째 줄" }],
					["read", { path: join(outside, "again") }],
				],
				"셋을 물었습니다.",
			);
			await me.send();
			await me.card.getByText("outside/first").waitFor();
			const no = me.card.getByRole("button", { name: "거절" });
			await until(() => no.isEnabled(), "the card to take an answer");
			await no.focus();
			await page.keyboard.press("Enter");
			await page.keyboard.press("Enter");
			await me.card.getByText("둘째 줄").waitFor();
			await page.keyboard.press("Enter");
			await Bun.sleep(700);
			await page.keyboard.press("Enter");
			expect(answers).toHaveLength(3);
			expect((await focused(page)).tag).not.toBe("BUTTON");
			await me.card.getByRole("button", { name: "이번만 쓰기" }).click();
			await me.card.getByRole("button", { name: "이번만 읽기" }).click();
			await me.reads("셋을 물었습니다.");
			expect([wrote("first"), wrote("second")]).toEqual([false, true]);
			// nothing waits any more: the keyboard is back in the prompt
			await until(
				async () => (await focused(page)).tag === "TEXTAREA",
				"the focus in the prompt",
				15_000,
			);

			// ---- YOLO while a request waits: it runs, and so do the next ones; the turn is stopped by nobody
			script.push(
				[leave(`echo a > '${outside}/released'`)],
				[leave(`echo a > '${outside}/free'`)],
				"묻지 않고 했습니다.",
			);
			await me.send();
			await me.card.waitFor();
			await me.choose("yolo");
			await me.reads("묻지 않고 했습니다.");
			expect([wrote("released"), wrote("free")]).toEqual([true, true]);
			expect(answers).toHaveLength(5);
			expect(await me.picker.innerText()).toBe("권한 YOLO");

			// ---- a paid job is asked in YOLO, and going back to YOLO does not answer it
			script.push([paid], "유료 작업을 물었습니다.");
			await me.send();
			await me.paid.waitFor();
			expect(await me.paid.innerText()).toContain("openrouter-seedream-4-5");
			await me.choose("default");
			await me.choose("yolo");
			expect(await me.paid.isVisible()).toBe(true);
			expect(await me.field.isEditable()).toBe(false);
			await me.paid.getByRole("button", { name: "거절" }).click();
			await me.reads("유료 작업을 물었습니다.");
			expect(answers.at(-1)).toMatchObject({ approved: false });

			// ---- 기본 again: the next command is asked, and a stopped turn takes its request away
			await me.choose("default");
			script.push([leave(`echo a > '${outside}/stopped'`)], "Not said.");
			await me.send();
			await me.card.waitFor();
			await dock.getByRole("button", { name: "중지", exact: true }).click();
			await me.card.waitFor({ state: "detached" });
			expect(wrote("stopped")).toBe(false);

			// ---- the narrowest column and the drawer: the mode is readable, and the open list leaves the dock its height
			await me.choose("yolo");
			for (const [width, height] of [
				[1030, 800],
				[960, 700],
			] as const) {
				await page.setViewportSize({ width, height });
				await page.reload();
				await me.mode("yolo");
				expect(
					await me.picker
						.locator("span")
						.evaluate((text) => text.scrollWidth <= text.clientWidth),
				).toBe(true);
				const send = await dock
					.getByRole("button", { name: "전송", exact: true })
					.boundingBox();
				const settings = await dock
					.getByRole("button", { name: "AI 모델 설정" })
					.boundingBox();
				if (!send || !settings) throw new Error("the tool row has no box");
				expect(send.x).toBeGreaterThan(settings.x + settings.width - 1);
				expect(
					Math.abs(send.y + send.height / 2 - settings.y - settings.height / 2),
				).toBeLessThan(4);
				await me.picker.click();
				await page.locator("[data-permission-mode-picker]").waitFor();
				expect((await dock.boundingBox())?.height).toBe(height);
				await page.keyboard.press("Escape");
				await page
					.locator("[data-permission-mode-picker]")
					.waitFor({ state: "detached" });
				expect(await dock.isVisible()).toBe(true);
			}
		}),
	180_000,
);

macTest(
	"a conversation without a project has the mode and the requests too, and the settings hold what a new one starts in",
	() =>
		studio(async ({ page, browser, daemon, script, outside }) => {
			await page.goto(await daemon.launchUrl());
			const me = hands(page, page.getByTestId("ai-hero"));
			await me.mode("default");

			// ---- the home's prompt: asked there, answered there
			script.push(
				[leave(`echo a > '${outside}/hero'`)],
				"홈에서 물었습니다.",
				[leave(`echo a > '${outside}/hero-free'`)],
				"홈에서 묻지 않았습니다.",
			);
			await me.send();
			await me.card.getByRole("button", { name: "이번만 실행" }).click();
			await me.reads("홈에서 물었습니다.");
			expect(existsSync(join(outside, "hero"))).toBe(true);

			// ---- a new conversation: the mode chosen before its first message holds from the first call
			await page.reload();
			await me.mode("default");
			await me.picker.focus();
			await page.keyboard.press("ArrowDown");
			const list = page.locator("[data-permission-mode-picker]");
			const opened = () =>
				until(
					() =>
						list
							.getByRole("listbox")
							.evaluate((box) => box === document.activeElement),
					"the open list to have the keyboard",
				);
			await opened();
			await accessible(page, "[data-permission-mode-picker]");
			expect(await list.getByRole("option").allInnerTexts()).toEqual([
				"기본\n프로젝트 안은 바로 실행, 밖은 승인",
				"YOLO\n승인 없이 실행. 유료 작업과 게시만 승인",
			]);
			await page.keyboard.press("Escape");
			await list.waitFor({ state: "detached" });
			await me.mode("default");

			// a prompt that takes the focus while the list is still closing keeps it, on a slow machine too (the models' list:
			// ai-dock.e2e.test.ts)
			const slow = await page.context().newCDPSession(page);
			await slow.send("Emulation.setCPUThrottlingRate", { rate: 8 });
			await me.picker.click();
			await opened();
			await me.field.evaluate((prompt) => {
				document
					.querySelector<HTMLElement>(
						'[data-permission-mode-picker] [data-permission-mode="default"]',
					)
					?.click();
				prompt.focus();
			});
			await list.waitFor({ state: "detached" });
			await page.evaluate(
				() => new Promise((next) => requestAnimationFrame(next)),
			);
			expect((await focused(page)).tag).toBe("TEXTAREA");
			await slow.send("Emulation.setCPUThrottlingRate", { rate: 1 });
			await slow.detach();

			await me.picker.focus();
			await page.keyboard.press("Enter");
			await opened();
			await page.keyboard.press("End");
			await page.keyboard.press("Enter");
			await me.mode("yolo");
			expect(
				await me.picker.evaluate((button) => button === document.activeElement),
			).toBe(true);
			await me.send();
			await me.reads("홈에서 묻지 않았습니다.");
			expect(existsSync(join(outside, "hero-free"))).toBe(true);

			// ---- the settings: only new conversations start in it
			await page.getByTestId("app-settings").click();
			await page.getByTestId("settings-section-providers").click();
			const setting = page.getByTestId("agent-default-permission");
			await setting.waitFor();
			expect(await setting.innerText()).toBe("기본");
			await setting.click();
			await list.getByRole("option", { name: /^YOLO/ }).click();
			const saved = async () =>
				(await daemon.socketJson("/api/agent/permission-mode")) as {
					default_permission_mode: string;
				};
			await until(
				async () => (await saved()).default_permission_mode === "yolo",
				"the saved default",
				15_000,
			);
			await until(
				async () => (await setting.innerText()) === "YOLO",
				"the setting to show it",
				15_000,
			);
			await page.goto(`${daemon.url}/`);
			await page.reload();
			await me.mode("yolo");
			const { project } = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "새 영상" }),
			})) as { project: { id: string } };
			const { agent } = (await daemon.socketJson(
				`/api/projects/${project.id}/agent`,
			)) as { agent: PiAgentState };
			expect(agent.permission_mode).toBe("yolo");

			// ---- what a screen reader is told: the name and the choice
			const session = await browser.context.newCDPSession(page);
			const { nodes } = (await session.send(
				"Accessibility.getFullAXTree",
			)) as unknown as {
				nodes: { name?: { value: string }; value?: { value: string } }[];
			};
			expect(
				nodes.find((node) => node.name?.value === "권한 모드")?.value?.value,
			).toBe("권한 YOLO");
		}),
	120_000,
);

const fishcut = (argv: string[], stdin?: string): Call => [
	"fishcut_cli",
	{ argv, ...(stdin === undefined ? {} : { stdin }) },
];

macTest(
	"a person approves the script and the draft on cards, in YOLO too, and only what the card showed is recorded",
	() =>
		studio(async ({ page, browser, daemon, script, answers, outside }) => {
			const { project } = (await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name: "하늘 브이로그" }),
			})) as { project: { id: string; path: string } };
			const api = `/api/projects/${project.id}`;
			const apply = (commands: object[]) =>
				daemon.json(`${api}/apply`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ commands }),
				});
			// a real picture on the timeline: what an editor measures when it opens must not end the approval
			const clip = join(outside, "sky.mp4");
			const drawn = Bun.spawnSync([
				...[FFMPEG, "-v", "error", "-f", "lavfi"],
				...["-i", "testsrc2=size=320x568:rate=30:duration=3", clip],
			]);
			expect(drawn.exitCode, drawn.stderr.toString()).toBe(0);
			const imported = (await daemon.json(`${api}/import?name=sky.mp4`, {
				method: "POST",
				headers: { "content-type": "application/octet-stream" },
				body: readFileSync(clip),
			})) as { asset: object };
			await apply([
				{ type: "track.add", params: { id: "trk_sky", type: "visual" } },
				{
					type: "segment.add",
					params: {
						track_id: "trk_sky",
						id: "seg_sky",
						at_us: 0,
						duration_us: 3_000_000,
						asset: imported.asset,
					},
				},
			]);
			const stages = () =>
				JSON.parse(readFileSync(join(project.path, "stages.json"), "utf8"))
					.stages;

			await page.goto(`${await daemon.launchUrl()}#/assistant/${project.id}`);
			const dock = page.getByTestId("ai-dock");
			const me = hands(page, dock);
			await me.mode("default");
			await me.choose("yolo");
			const lines = Array.from(
				{ length: 40 },
				(_, i) => `${i + 1}번째 문장은 **그대로** 보입니다.`,
			);
			script.push(
				(
					[
						["facts", "facts.md"],
						["plan_research", "plan.md"],
						["hook_cta_research", "hook-cta.md"],
						["script_listener_check", "review_1.md"],
						["visual_check", "visual_check.md"],
					] as const
				).flatMap(([stage, note]) => [
					fishcut(["production-file", "write", note], stage),
					fishcut(["stage", "done", stage, "--evidence", note]),
				]),
				[fishcut(["production-file", "write", "script.txt"], lines.join("\n"))],
				[
					fishcut([
						...["stage", "approve", "script_approval"],
						...["--script", "script.txt"],
					]),
				],
				[fishcut(["stage", "approve", "draft_approval"])],
				[fishcut(["stage", "approve", "draft_approval"])],
				"둘 다 승인받았습니다.",
			);
			await me.send();

			// ---- the script, in YOLO, while the person types: every line is there, and Enter answers nothing
			await me.field.pressSequentially("다음에는 ");
			await me.approval.waitFor();
			expect((await focused(page)).tag).toBe("TEXTAREA");
			await Bun.sleep(700);
			await page.keyboard.press("Enter");
			expect(answers).toEqual([]);
			expect(await me.field.inputValue()).toBe("다음에는 ");
			expect(await me.approval.getAttribute("data-kind")).toBe("script");
			expect(await me.approval.getByRole("listitem").allInnerTexts()).toEqual(
				lines,
			);
			expect(await me.approval.innerText()).toContain("대본 40줄");
			const box = me.approval.getByRole("region", { name: "대본 40줄" });
			await box.focus();
			await page.keyboard.press("End");
			await until(
				() =>
					box.evaluate(
						(el) => el.scrollHeight - el.clientHeight - el.scrollTop < 2,
					),
				"the last line of the script",
			);
			await accessible(page, '[data-testid="pi-stage-approval"]');

			// ---- another mode answers nothing; the card is the same one
			await me.choose("default");
			await me.choose("yolo");
			expect(await me.approval.getAttribute("data-kind")).toBe("script");
			expect(stages()).not.toHaveProperty("script_approval");

			// ---- with the keyboard: one Enter is one answer, and a second one does not reach the draft
			const yes = me.approval.getByRole("button", {
				name: "승인",
				exact: true,
			});
			await until(() => yes.isEnabled(), "the card to take an answer");
			await yes.focus();
			await page.keyboard.press("Enter");
			await page.keyboard.press("Enter");
			await page.locator('[data-kind="draft"]').waitFor();
			await Bun.sleep(700);
			await page.keyboard.press("Enter");
			expect(answers).toHaveLength(1);
			expect(answers[0]).toMatchObject({ stage_approved: true });
			expect(Object.keys(answers[0] as object).sort()).toEqual([
				"id",
				"stage_approved",
			]);
			expect(stages().script_approval).toMatchObject({
				via: "card",
				quote: "",
				script_lines: lines,
			});

			// ---- the draft was edited while its card waited: said over the prompt, and the agent asks again
			expect(await me.approval.innerText()).toContain("하늘 브이로그, 3초");
			expect(await me.approval.innerText()).toContain("visual_check.md");
			await accessible(page, '[data-testid="pi-stage-approval"]');
			await apply([
				{ type: "script.set", params: { lines: [{ text: "새 줄" }] } },
			]);
			await yes.click();
			await dock
				.getByRole("alert")
				.getByText("초안이나 확인 기록이 바뀌어 승인을 기록하지 않았습니다")
				.waitFor();
			expect(stages()).not.toHaveProperty("draft_approval");
			// the refusal is a 409, which the browser counts as an error twice: as the answer and on its console
			await until(async () => browser.errors.length === 2, "the refusal");
			for (const line of browser.errors.splice(0))
				expect(line).toMatch(/409.*\/agent\/approval$/);
			await until(() => yes.isEnabled(), "the new card");

			// ---- the editor opens in a window of its own, with the same request, and opening it is no edit
			const editor = await openEditorPage(page, () =>
				me.approval.getByRole("link", { name: "편집기에서 보기" }).click(),
			);
			await editor.waitForURL((url) => url.hash.startsWith("#/p/"));
			await editor.getByTestId("timeline").waitFor();
			const room = editor.getByTestId("ai-dock");
			if (!(await room.isVisible()))
				await editor.getByTestId("ai-dock-toggle").first().click();
			const there = hands(editor, room);
			await there.approval.waitFor();
			expect(
				await there.approval
					.getByRole("link", { name: "편집기에서 보기" })
					.count(),
			).toBe(0);
			expect(answers).toHaveLength(2);
			// what an opened editor reads and measures by itself has had its time
			await Bun.sleep(2_000);
			await there.approval
				.getByRole("button", { name: "승인", exact: true })
				.click();
			await there.reads("둘 다 승인받았습니다.");
			// answered there, it is over in the window it was asked in too
			await me.reads("둘 다 승인받았습니다.");
			expect(answers).toHaveLength(3);
			expect(stages().draft_approval).toMatchObject({ via: "card", quote: "" });
			expect(await there.approval.count()).toBe(0);
			expect(await me.approval.count()).toBe(0);
		}),
	180_000,
);
