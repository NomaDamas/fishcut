// 채널의 기본 목소리 on the screen (#2290): set in the settings, read with in the 나레이션 step, seen in the 게시 panel. A
// real daemon in this process with fake speech providers, and headless Chromium. Channels and voices are made up; the
// rule itself is tested in apps/server/test/channel-voice.test.ts.
import { afterAll, beforeAll, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import {
	type BrowserSession,
	openBrowser,
	until,
} from "../../../scripts/proof/e2e/browser.ts";
import {
	browserTest,
	chromium,
} from "../../../scripts/proof/tests/e2e-tools.ts";
import { freePort } from "../../../scripts/test-port.ts";
import { Daemon } from "../../server/src/daemon.ts";
import { buildWeb } from "../build.ts";
import { narrationOutcome, openStep, REPO_ROOT } from "./edit-helpers.ts";

setDefaultTimeout(180_000);

const ENV = {
	// this process is the daemon: no keychain, no real service
	FISHCUT_KEY_STORE: "memory",
	FISHCUT_API_FAKE_ONLY: "1",
	FISHCUT_PROVIDER_MODULES: join(
		REPO_ROOT,
		"apps/server/test/fixtures/generation-provider.ts",
	),
};
const saved = Object.keys(ENV).map(
	(name) => [name, process.env[name]] as const,
);
const root = mkdtempSync("/tmp/fc-channel-voice.");
const socket = join(root, "d.sock");
let daemon: Daemon;
let browser: BrowserSession;
let page: Page;
let home: string;

// biome-ignore lint/suspicious/noExplicitAny: HTTP JSON is inspected in the assertions.
async function call(path: string, body?: unknown): Promise<any> {
	const res = await fetch(`http://localhost${path}`, {
		method: body === undefined ? "GET" : "POST",
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
		unix: socket,
	} as RequestInit);
	return res.json();
}
const channelOf = async (id: string) => {
	const { picked, channel, suggested } = await call(
		`/api/projects/${id}/publishing/channel`,
	);
	return { picked, channel, suggested };
};
const defaultVoice = (channel: string) =>
	daemon.publisher.store.findChannel(channel)?.defaults?.voicePreset;
/** What the narration of the document was made with. */
const madeWith = async (id: string) => {
	const { doc } = await call(`/api/projects/${id}`);
	const track = doc.tracks.find(
		(t: { id: string }) => t.id === "trk_narration",
	);
	return doc.assets.find(
		(a: { id: string }) => a.id === track.segments[0].asset_id,
	).provenance.params;
};
const project = async (frame: string, style: string, lines: string[]) => {
	const { project } = await call("/api/projects/open", { create: true });
	await call(`/api/projects/${project.id}/apply`, {
		commands: [
			{ type: "frame.apply", params: { frame, style } },
			{
				type: "script.set",
				params: { lines: lines.map((text, i) => ({ id: `l${i + 1}`, text })) },
			},
		],
		label: "대본",
	});
	return project.id as string;
};
const openNarration = async (id: string) => {
	await page.goto(`${home}/#/p/${id}`);
	await page.getByTestId("short-steps").waitFor();
	await openStep(page, "narration");
};

const channel = () => page.getByTestId("narration-channel");
const voice = () => page.getByTestId("narration-voice-pick");
const rule = () => page.getByTestId("narration-voice-rule");
const says = (text: string) =>
	until(
		async () => (await rule().innerText()) === text,
		`the line under the voice to say: ${text}`,
	).catch(async (e) => {
		throw new Error(`${e.message}; it says: ${await rule().innerText()}`);
	});
/** The open list of a picker; the page has other lists too. */
const options = () =>
	page
		.getByRole("listbox", { name: /^(올릴 채널|목소리)$/ })
		.getByRole("option");
const choose = async (picker: ReturnType<typeof channel>, name: string) => {
	await picker.click();
	await options().filter({ hasText: name }).first().click();
};
/** The words of a picker's list, line by line. */
const listed = async (picker: ReturnType<typeof channel>, name?: string) => {
	await picker.click();
	const texts = await options().allInnerTexts();
	if (name) await shot(name);
	await page.keyboard.press("Escape");
	return texts.map((t) => t.replace(/\s*\n\s*/g, " / "));
};
/** The colours of a channel picker's button and of the service's tile on it. */
const look = (picker: ReturnType<typeof channel>) =>
	picker.evaluate((button) =>
		[button, button.querySelector("[data-platform]")].map((e) => {
			const { color, backgroundColor, backgroundImage } = getComputedStyle(
				e as Element,
			);
			return { color, backgroundColor, backgroundImage };
		}),
	);
/** The word times come from the fake model; the voice is not touched by it. */
const fakeWordTimes = async () => {
	const settings = page.getByTestId("voice-settings");
	if (!(await settings.evaluate((e) => (e as HTMLDetailsElement).open)))
		await settings.locator("> summary").click();
	await page.getByTestId("align-model").selectOption("fake-align-model");
};
const make = async () => {
	const button = page.getByTestId("narration-run");
	await until(() => button.isEnabled(), "the narration button");
	await button.click();
	expect(await narrationOutcome(page, 60_000)).toEqual({
		state: "aligned",
		text: "",
	});
	await openStep(page, "narration");
};
const shot = (name: string) =>
	browser.shot(`channel-voice-${name}.png`).catch(() => "");

beforeAll(async () => {
	if (!chromium.ok) return;
	for (const [name, value] of Object.entries(ENV)) process.env[name] = value;
	const webDir = await buildWeb(join(root, "web"));
	daemon = Daemon.launch({
		dataDir: join(root, "data"),
		socket,
		port: freePort(),
		projectsRoot: join(root, "projects"),
		webDir,
		channelSync: { auto: false },
	});
	for (const [id, platform, name] of [
		["ch_ko", "youtube", "두부랩 한국"],
		["ch_ig", "instagram", "dubulab_kr"],
		["ch_en", "tiktok", "Dubu Lab"],
	] as const)
		daemon.publisher.store.saveChannel({
			id,
			platform,
			name,
			createdAt: "2026-12-01T00:00:00Z",
		});
	// saved within one millisecond they are listed by id, else by time: the same order either way
	for (const [id, label, model, name, rate] of [
		["my.a-dubu", "두부 목소리", "fake-tts-model", "y", 6],
		["my.b-duri", "두리 해설", "fake-tts-model", "x", 7],
		["my.c-paid", "유료 해설", "paid-text_to_speech", "x", 5],
	])
		await call("/api/voice-presets", {
			id,
			label,
			model,
			voice: name,
			rate,
			language: "ko",
		});
	browser = await openBrowser({
		outDir: process.env.FISHCUT_E2E_OUT ?? join(root, "out"),
		viewport: { width: 1440, height: 1000 },
		timeoutMs: 5000,
	});
	page = browser.page;
	const { url } = await call("/api/launch-url");
	home = new URL(url).origin;
	await page.goto(url);
});
afterAll(async () => {
	await browser?.close();
	await daemon?.stop();
	for (const [name, value] of saved)
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	rmSync(root, { recursive: true, force: true });
});

let first: string;

browserTest(
	"a video that goes to no channel is read with the template's voice, and the step says so",
	async () => {
		first = await project("letterbox", "dev-demo", [
			"두부를 굽습니다",
			"소금을 뿌립니다",
		]);
		await openNarration(first);
		await says("올릴 채널을 정하지 않아 템플릿의 목소리로 읽습니다.");
		expect(await channel().innerText()).toBe("정하지 않음");
		expect(await voice().innerText()).toMatch(
			/^한국어 기본: Supertonic 3 M1\s*초당 8.5음절$/,
		);
		expect(await listed(channel())).toEqual([
			"두부랩 한국 / 기본 목소리 없음",
			"dubulab_kr / 기본 목소리 없음",
			"Dubu Lab / 기본 목소리 없음",
			"정하지 않음",
			"채널 연결과 기본 목소리",
		]);
		await shot("1-no-channel");
	},
);

browserTest(
	"the settings give a channel its voice, several at once, after hearing it",
	async () => {
		await choose(channel(), "채널 연결과 기본 목소리");
		const line = (id: string) => page.getByTestId(`channel-voice-${id}`);
		await line("ch_ko").waitFor();
		expect(await line("ch_ko").innerText()).toMatch(
			/기본 목소리\s*정하지 않음/,
		);
		await page
			.getByRole("button", { name: "두부랩 한국의 기본 목소리 정하기" })
			.click();
		const dialog = page.getByRole("dialog", {
			name: "두부랩 한국의 기본 목소리",
		});
		await dialog.waitFor();
		expect(
			await dialog.getByRole("radio", { name: /^정하지 않음/ }).isChecked(),
		).toBe(true);
		// a voice of any language: which one reads a script is decided when there is a script
		for (const name of ["두부 목소리", "유료 해설", /^영어 기본/])
			expect(await dialog.getByRole("radio", { name }).count()).toBe(1);

		const heard = page.waitForResponse((r) =>
			r.url().endsWith("/api/voice-presets/my.a-dubu/sample"),
		);
		await dialog
			.getByRole("button", { name: "두부 목소리 시험 듣기", exact: true })
			.click();
		const sample = await heard;
		expect(sample.status()).toBe(200);
		expect(sample.headers()["content-type"]).toBe("audio/wav");

		await dialog.getByRole("radio", { name: "유료 해설" }).click();
		await dialog.getByText("매번 확인을 받습니다").waitFor();
		await dialog.getByRole("radio", { name: "두부 목소리" }).click();
		await dialog.getByRole("checkbox", { name: /dubulab_kr/ }).click();
		await shot("2-dialog");
		await dialog.getByRole("button", { name: "저장" }).click();
		await dialog.waitFor({ state: "detached" });
		for (const id of ["ch_ko", "ch_ig"]) {
			await line(id).getByText("두부 목소리").waitFor();
			expect(await line(id).innerText()).toMatch(/한국어, 초당 6음절/);
			expect(defaultVoice(id)).toBe("my.a-dubu");
		}
		expect(defaultVoice("ch_en")).toBeUndefined();
		expect(await line("ch_en").innerText()).toMatch(/정하지 않음/);
		await shot("3-settings");
		await page.getByTestId("settings-back").click();
	},
);

browserTest(
	"the window opened before the voices are here keeps the channel's own voice",
	async () => {
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route("**/api/voice-presets", async (route) => {
			await held;
			await route.continue();
		});
		await page.goto(`${home}/#/?settings=publishing`);
		await page.reload();
		await page
			.getByRole("button", { name: "두부랩 한국의 기본 목소리 바꾸기" })
			.click();
		const dialog = page.getByRole("dialog");
		const none = dialog.getByRole("radio", { name: /^정하지 않음/ });
		await none.waitFor();
		expect(await none.isChecked()).toBe(false);
		release();
		const own = dialog.getByRole("radio", { name: "두부 목소리" });
		await own.waitFor();
		await until(() => own.isChecked(), "the channel's own voice");
		await dialog.getByRole("checkbox", { name: /Dubu Lab/ }).click();
		await dialog.getByRole("button", { name: "취소" }).click();
		await dialog.waitFor({ state: "detached" });
		await page.unroute("**/api/voice-presets");
		await openNarration(first);
	},
);

browserTest(
	"the channel picked in the step reads the narration with its voice",
	async () => {
		await openStep(page, "narration");
		await choose(channel(), "두부랩 한국");
		await says("두부랩 한국의 기본 목소리입니다.");
		expect(await voice().innerText()).toMatch(/^두부 목소리\s*초당 6음절$/);
		// YouTube's red, not the bare glyph
		expect((await look(channel()))[1]?.backgroundColor).toBe(
			"rgb(229, 50, 45)",
		);
		expect(await channelOf(first)).toMatchObject({
			picked: true,
			channel: "ch_ko",
		});
		// the word-time model alone is no voice of this video
		await fakeWordTimes();
		await says("두부랩 한국의 기본 목소리입니다.");
		expect(await page.getByTestId("tts-model").inputValue()).toBe(
			"fake-tts-model",
		);
		expect(await page.getByTestId("tts-voice").inputValue()).toBe("y");

		const sample = page.getByTestId("voice-sample");
		await sample.click();
		await until(
			async () => (await sample.getAttribute("data-sample")) || undefined,
			"the sample",
			30_000,
		);
		await shot("4-channel");
		await make();
		expect(await madeWith(first)).toMatchObject({
			voice_from: "channel",
			model: "fake-tts-model",
			voice: { name: "y" },
			rate: 6,
		});
		expect(await page.getByTestId("narration-voice").innerText()).toBe(
			"두부 목소리로 만든 나레이션이 들어 있습니다.",
		);
		// the line the person listened to was not read again
		expect((await madeWith(first)).line_spans[0].cached).toBe(true);
	},
);

browserTest(
	"a voice for this video only stays with the video, and can become the channel's",
	async () => {
		expect(await listed(voice(), "5-voices")).toEqual([
			"채널의 기본 / 두부랩 한국, 두부 목소리",
			"두부 목소리 / 내 목소리 프리셋, 초당 6음절",
			"두리 해설 / 내 목소리 프리셋, 초당 7음절",
			"유료 해설 유료 / 내 목소리 프리셋, 초당 5음절",
			"한국어 기본: Supertonic 3 M1 / 공용, 초당 8.5음절",
		]);
		await choose(voice(), "두리 해설");
		await says("이 영상에만 쓰는 목소리입니다.");
		expect(await page.getByTestId("narration-voice").innerText()).toBe(
			"만들어 둔 나레이션은 두부 목소리입니다. 그대로 두거나 두리 해설 목소리로 다시 만들 수 있습니다.",
		);
		await shot("5-own");
		await make();
		expect(await madeWith(first)).toMatchObject({
			voice_from: "video",
			voice: { name: "x" },
			rate: 7,
		});
		// a new page knows it from the narration
		await page.reload();
		await openNarration(first);
		await says("이 영상에만 쓰는 목소리입니다.");
		expect(await voice().innerText()).toMatch(/^두리 해설\s*초당 7음절$/);
		// back to the channel's, and to this one again
		await choose(voice(), "채널의 기본");
		await says("두부랩 한국의 기본 목소리입니다.");
		await choose(voice(), "두리 해설");
		await page
			.getByRole("button", { name: "두부랩 한국의 기본으로 저장" })
			.click();
		await says("두부랩 한국의 기본 목소리입니다.");
		expect(await voice().innerText()).toMatch(/^두리 해설/);
		expect(defaultVoice("ch_ko")).toBe("my.b-duri");
	},
);

browserTest("a pick made elsewhere reaches the open window", async () => {
	await call(`/api/projects/${first}/publishing/channel`, { channel: null });
	await says("올릴 채널을 정하지 않아 템플릿의 목소리로 읽습니다.");
	await call(`/api/projects/${first}/publishing/channel`, {
		channel: "dubulab_kr",
	});
	await says("dubulab_kr의 기본 목소리입니다.");
});

browserTest(
	"the next video shows the channel picked last, and keeps it once its narration is made",
	async () => {
		const second = await project("letterbox", "dev-demo", [
			"다음 영상입니다",
			"채널은 그대로입니다",
		]);
		await openNarration(second);
		await says("dubulab_kr의 기본 목소리입니다.");
		expect(await channelOf(second)).toEqual({
			picked: false,
			channel: null,
			suggested: "ch_ig",
		});
		await fakeWordTimes();
		await make();
		expect(await channelOf(second)).toMatchObject({
			picked: true,
			channel: "ch_ig",
		});
		expect(await madeWith(second)).toMatchObject({
			voice_from: "channel",
			voice: { name: "y" },
		});
		// what was made with the channel's voice goes on following the channel, in a new page too
		await says("dubulab_kr의 기본 목소리입니다.");
		await page.reload();
		await openNarration(second);
		await page.getByTestId("narration-voice").waitFor();
		await until(
			async () => /^두부 목소리/.test(await voice().innerText()),
			"the channel's voice",
		);
		await says("dubulab_kr의 기본 목소리입니다.");
	},
);

browserTest(
	"a narration from before #2290 keeps the voice picked for it, and follows the rule when the template gave it",
	async () => {
		const video = await project("letterbox", "dev-demo", ["예전 영상입니다"]);
		const { job } = await call(`/api/projects/${video}/jobs`, {
			type: "speech.synthesize",
			params: { preset: "my.b-duri" },
		});
		await until(
			async () => (await call(`/api/jobs/${job.id}`)).job.status === "done",
			"the narration",
		);
		const { projects } = await call("/api/projects");
		const { path } = projects.find((p: { id: string }) => p.id === video);
		/** Opens the video again with a narration that does not say who gave its voice. */
		const reopen = async (voice: Record<string, unknown>) => {
			await page.goto(`${home}/#/`);
			await call(`/api/projects/${video}/close`, {});
			const file = join(path, "document.json");
			const doc = JSON.parse(readFileSync(file, "utf8"));
			const { params } = doc.assets.find(
				(a: { kind: string }) => a.kind === "audio",
			).provenance;
			delete params.voice_from;
			Object.assign(params, voice);
			writeFileSync(file, JSON.stringify(doc));
			await call("/api/projects/open", { path });
			const made = await madeWith(video);
			expect(made).toMatchObject(voice);
			expect(made.voice_from).toBeUndefined();
			await openNarration(video);
		};
		await reopen({});
		await says("이 영상에만 쓰는 목소리입니다.");
		expect(await voice().innerText()).toMatch(/^두리 해설\s*초당 7음절$/);
		await reopen({
			model: "supertonic-3",
			voice: { mode: "preset", name: "M1" },
			rate: 8.5,
		});
		await says("dubulab_kr의 기본 목소리입니다.");
		expect(await page.getByTestId("narration-voice").innerText()).toBe(
			"만들어 둔 나레이션은 한국어 기본: Supertonic 3 M1 목소리입니다. 그대로 두거나 두부 목소리로 다시 만들 수 있습니다.",
		);
	},
);

browserTest(
	"a channel without a voice gets one from the step, and one that speaks another language does not read",
	async () => {
		const english = await project("fullscreen", "hey-claude", [
			"This is tofu",
			"It is good",
		]);
		await openNarration(english);
		// the channel of the Korean videos is not what an English one begins with (#2944)
		await says("올릴 채널을 정하지 않아 템플릿의 목소리로 읽습니다.");
		await choose(channel(), "dubulab_kr");
		await says(
			"dubulab_kr의 기본 목소리는 한국어라서 영어 대본을 읽지 못합니다. 템플릿의 목소리로 읽습니다.",
		);
		expect(await voice().innerText()).toMatch(/^영어 기본: Qwen3-TTS ryan/);
		await shot("6-language");
		await choose(channel(), "Dubu Lab");
		await says("Dubu Lab에 정해 둔 목소리가 없어 템플릿의 목소리로 읽습니다.");
		await page.getByRole("button", { name: "기본 목소리 정하기" }).click();
		const dialog = page.getByRole("dialog", { name: "Dubu Lab의 기본 목소리" });
		await dialog.getByRole("radio", { name: /^영어 기본/ }).click();
		await dialog.getByRole("button", { name: "저장" }).click();
		await says("Dubu Lab의 기본 목소리입니다.");
		expect(defaultVoice("ch_en")).toBe("en-ryan-narrator");
	},
);

browserTest(
	"each language has its own channel to begin with, and an open window follows the script's (#2944)",
	async () => {
		const video = await project("fullscreen", "hey-claude", ["More tofu"]);
		await openNarration(video);
		await says("Dubu Lab의 기본 목소리입니다.");
		// another template, one for Korean videos: nobody touched the window
		await call(`/api/projects/${video}/apply`, {
			commands: [
				{
					type: "frame.apply",
					params: { frame: "fullscreen", style: "explainer" },
				},
			],
		});
		await says("dubulab_kr의 기본 목소리입니다.");
		expect(await channelOf(video)).toEqual({
			picked: false,
			channel: null,
			suggested: "ch_ig",
		});
	},
);

browserTest(
	"a paid voice of a channel waits for the confirmation, and the run says it was given",
	async () => {
		await call("/api/publishing/channels/ch_ko/defaults", {
			voice_preset: "my.c-paid",
		});
		const video = await project("letterbox", "dev-demo", ["유료 목소리입니다"]);
		await openNarration(video);
		await choose(channel(), "두부랩 한국");
		await says("두부랩 한국의 기본 목소리입니다.");
		const button = page.getByTestId("narration-run");
		const confirm = page.getByTestId("narration-paid");
		await confirm.waitFor();
		expect(await button.isDisabled()).toBe(true);
		expect(await page.getByTestId("voice-sample").isDisabled()).toBe(true);
		await confirm.check();
		await until(() => button.isEnabled(), "the narration button");
		const asked = page.waitForRequest(
			(r) => r.method() === "POST" && r.url().endsWith(`/${video}/jobs`),
		);
		await button.click();
		expect((await asked).postDataJSON()).toMatchObject({
			type: "speech.synthesize",
			params: { confirm_paid: true },
		});
		// the fake service reads nothing; what matters is that the daemon took the confirmation
		expect((await narrationOutcome(page)).text).not.toMatch(/confirm|확인/);
	},
);

browserTest(
	"a channel whose voice is gone reads nothing until another is chosen",
	async () => {
		const video = await project("letterbox", "dev-demo", ["없어진 목소리"]);
		await openNarration(video);
		await says("두부랩 한국의 기본 목소리입니다.");
		// the file is gone, as when the data folder came from another computer
		rmSync(join(root, "data/voice-presets/my.c-paid.json"));
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await says(
			"채널에 정해 둔 목소리가 이 컴퓨터에 없습니다. 채널의 기본 목소리를 다시 고르세요.",
		);
		expect(await page.getByTestId("narration-run").isDisabled()).toBe(true);
		expect(
			await page.getByTestId("voice-settings").locator("> summary").innerText(),
		).toBe("음성 설정");
		await shot("7-gone");
		await page.getByRole("button", { name: "기본 목소리 정하기" }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByText("이 컴퓨터에 없습니다").waitFor();
		// nothing is chosen for the person: saving now would take the voice away
		const save = dialog.getByRole("button", { name: "저장" });
		expect(await save.isDisabled()).toBe(true);
		await dialog.getByRole("radio", { name: "두부 목소리" }).click();
		await save.click();
		await says("두부랩 한국의 기본 목소리입니다.");
		expect(await voice().innerText()).toMatch(/^두부 목소리/);
	},
);

browserTest(
	"the 게시 panel shows the same channel, and changing it there leaves the narration as it is",
	async () => {
		await openNarration(first);
		await says("이 영상에만 쓰는 목소리입니다.");
		const inStep = await look(channel());
		await page.getByTestId("rail-publish").click();
		const target = page.getByTestId("publish-channel");
		await target.waitFor();
		expect(await look(target)).toEqual(inStep);
		expect(await target.innerText()).toBe("dubulab_kr");
		const made = page.getByTestId("publish-narration");
		await until(
			async () => /두리 해설/.test(await made.innerText()),
			"the narration's voice",
		);
		// it is made with another voice than this channel's
		await page.getByTestId("publish-narration-stays").waitFor();
		expect(await listed(target)).toEqual([
			"두부랩 한국 / YouTube, 다시 연결 필요",
			"dubulab_kr / Instagram, 다시 연결 필요",
			"Dubu Lab / TikTok, 다시 연결 필요",
			"채널 연결과 기본 목소리",
		]);
		await shot("8-publish");
		await choose(target, "Dubu Lab");
		await until(
			async () => (await target.innerText()) === "Dubu Lab",
			"the channel to change",
		);
		expect(await page.getByTestId("publish-narration-stays").count()).toBe(0);
		expect(await channelOf(first)).toMatchObject({ channel: "ch_en" });
		expect(await madeWith(first)).toMatchObject({ voice: { name: "x" } });
		await page.getByTestId("rail-make").click();
		await openStep(page, "narration");
		expect(await channel().innerText()).toBe("Dubu Lab");
	},
);

browserTest(
	"no page error, and no answer of the daemon that failed unasked",
	() => {
		const known = [
			// the rule of a channel whose voice is gone, and the paid job of a service that reads nothing
			/^http 409: \/api\/projects\/[^/]+\/speech\/voice$/,
			/^console: Failed to load resource: .* at \/api\/projects\/[^/]+\/speech\/voice$/,
		];
		expect(browser.errors.filter((e) => !known.some((k) => k.test(e)))).toEqual(
			[],
		);
	},
);
