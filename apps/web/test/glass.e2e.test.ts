// proof: heavy browser
// 유리 (#2624): what floats over something that scrolls, on a phone and in the Mac's window. Its words are read over the
// darkest and the brightest picture; it is solid for a person who asked for that; the list under it ends above it, also
// when the prompt grows or the dock is a drawer; and no glass is inside another, where it would see nothing.
import { expect } from "bun:test";
import type { Locator, Page } from "playwright";
import { PNG } from "pngjs";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { fakePi } from "./fake-pi.ts";
import { PHONE, remoteSetup, TAILNET } from "./remote-setup.ts";
import { pixelLuminance } from "./text-contrast-helpers.ts";

/** Small enough that the videos of the home reach under its prompt. */
const SMALL_PHONE = { ...PHONE, viewport: { width: 390, height: 664 } };
const LONG = Array.from({ length: 14 }, (_, n) => [
	{ role: "user" as const, text: `${n + 1}번째 요청` },
	{
		role: "assistant" as const,
		text: `${n + 1}번째 답입니다.\n\n[${n + 1}번째 안내](https://example.com/${n + 1})를 따랐습니다.`,
	},
]).flat();

/** Eight videos with a long conversation each, on the remote address and in the Mac's own window. */
async function open() {
	const pi = fakePi();
	const setup = await remoteSetup({
		videos: Array.from({ length: 8 }, (_, n) => `${n + 1}번째 영상`),
	}).catch((error) => {
		pi.restore();
		throw error;
	});
	const ids = setup.videos.map((doc) => doc.id);
	for (const id of ids) pi.talkOf(id).messages = LONG;
	const page = async (where: "phone" | "mac", more = {}) => {
		const context = await setup.browser.browser.newContext({
			locale: "ko-KR",
			reducedMotion: "reduce",
			...(where === "phone"
				? { ...SMALL_PHONE, extraHTTPHeaders: TAILNET }
				: { viewport: { width: 1440, height: 860 } }),
			...more,
		});
		const made = await context.newPage();
		made.setDefaultTimeout(15_000);
		return made;
	};
	return {
		pi,
		ids,
		page,
		phone: `${setup.origin}/`,
		mac: setup.daemon.launchUrl,
		close: async () => {
			pi.restore();
			await setup.close();
		},
	};
}

/**
 * Marks every part that is glass now, which is what filters the page behind it, with `data-pane`, and what holds its words
 * with `data-words`: the part itself, or its parent where the glass is a strip beside them (the head of the dock).
 */
const markPanes = (page: Page) =>
	page.evaluate(() => {
		const all = document.querySelectorAll<HTMLElement>("body *");
		for (const el of all) {
			delete el.dataset.pane;
			delete el.dataset.words;
		}
		for (const el of all) {
			const { backdropFilter, visibility } = getComputedStyle(el);
			if (backdropFilter === "none" || visibility === "hidden") continue;
			el.dataset.pane = "";
			const words = el.ariaHidden === "true" ? el.parentElement : el;
			if (words) words.dataset.words = "";
		}
		return document.querySelectorAll("[data-pane]").length;
	});

/**
 * The words on the glass of `within` with the least contrast against the pixels under them, once the words are hidden, and
 * how bright those pixels are on the whole.
 */
async function weakest(page: Page, within = "body") {
	expect(await markPanes(page), "glass on the page").toBeGreaterThan(0);
	const words = await page
		.locator(`${within}[data-pane], ${within} [data-pane]`)
		.evaluateAll((panes) => {
			const brush = document
				.createElement("canvas")
				.getContext("2d", { willReadFrequently: true });
			if (!brush) throw new Error("canvas context unavailable");
			return panes.flatMap((pane) => {
				const edge = pane.getBoundingClientRect();
				const holder = pane.closest("[data-words]");
				if (!holder) return [];
				return [holder, ...holder.querySelectorAll("*")].flatMap((el) => {
					const field = el instanceof HTMLTextAreaElement;
					const text = field
						? el.value || el.placeholder
						: [...el.childNodes]
								.filter((node) => node.nodeType === Node.TEXT_NODE)
								.map((node) => node.textContent?.trim())
								.join("");
					if (!text || el.closest(":disabled")) return [];
					const range = document.createRange();
					range.selectNodeContents(el);
					const own = el.getBoundingClientRect();
					const box = field ? own : range.getBoundingClientRect();
					// a field's words stand inside its padding, which reaches into the round corners of the glass; a text
					// that is longer than its box, or there for a screen reader only, is cut by the box
					const pad = getComputedStyle(el);
					const inset = (side: string) =>
						field
							? Number.parseFloat(pad.getPropertyValue(`padding-${side}`))
							: 0;
					const x = Math.max(box.left + inset("left"), own.left, edge.left, 0);
					const y = Math.max(box.top + inset("top"), own.top, edge.top, 0);
					const right = Math.min(
						box.right - inset("right"),
						own.right,
						edge.right,
						innerWidth,
					);
					const bottom = Math.min(
						box.bottom - inset("bottom"),
						own.bottom,
						edge.bottom,
						innerHeight,
					);
					if (right - x < 2 || bottom - y < 2) return [];
					brush.clearRect(0, 0, 1, 1);
					brush.fillStyle = getComputedStyle(
						el,
						field && !el.value ? "::placeholder" : null,
					).color;
					brush.fillRect(0, 0, 1, 1);
					const ink = [...brush.getImageData(0, 0, 1, 1).data];
					return [{ text, ink, x, y, right, bottom }];
				});
			});
		});
	expect(words.length, "words on the glass").toBeGreaterThan(0);
	const under = PNG.sync.read(
		await page.screenshot({
			scale: "css",
			animations: "disabled",
			caret: "hide",
			style:
				"[data-words], [data-words] * { color: transparent !important } [data-words] ::placeholder { color: transparent !important } [data-words] :is(svg, img) { visibility: hidden !important }",
		}),
	);
	let least = { text: "", ratio: Number.POSITIVE_INFINITY };
	let light = 0;
	let dots = 0;
	const dot = new PNG({ width: 1, height: 1 });
	for (const { text, ink, x, y, right, bottom } of words) {
		const [alpha = 255] = ink.slice(3);
		for (let j = Math.ceil(y); j < Math.floor(bottom); j++)
			for (let i = Math.ceil(x); i < Math.floor(right); i++) {
				// an ink that lets the ground through is as dark or as bright as the two together
				const at = 4 * (j * under.width + i);
				for (let c = 0; c < 3; c++)
					dot.data[c] = Math.round(
						((ink[c] ?? 0) * alpha +
							(under.data[at + c] ?? 0) * (255 - alpha)) /
							255,
					);
				const own = pixelLuminance(dot, 0, 0);
				const ground = pixelLuminance(under, i, j);
				const ratio =
					(Math.max(own, ground) + 0.05) / (Math.min(own, ground) + 0.05);
				if (ratio < least.ratio) least = { text, ratio };
				light += ground;
				dots++;
			}
	}
	return { ...least, ground: light / Math.max(1, dots) };
}

/** Moves the page's list, the one `part` is in, to `top`. */
const listTo = (part: Locator, top: number) =>
	part.evaluate((el, top) => {
		let box: Element | null = el;
		while (box && getComputedStyle(box).overflowY !== "auto")
			box = box.parentElement;
		box?.scrollTo({ top });
	}, top);

browserTest(
	"the words on the glass keep 4.5:1 over a black and over a white picture, in both themes",
	async () => {
		const { pi, ids, page, phone, mac, close } = await open();
		const [quiet, working, asking] = ids;
		if (!quiet || !working || !asking) throw new Error("three videos");
		pi.talkOf(working).running = true;
		pi.talkOf(asking).running = true;
		pi.approvals.set(asking, {
			id: "paid-1",
			operation: "video.generate",
			model: "fixture/video",
			provider: "fixture",
			estimated_usd: 0.42,
			max_cost_usd: 0.6,
		});
		try {
			for (const colorScheme of ["light", "dark"] as const) {
				/** Where a picture stands behind the glass: how bright the ground was over black, then over white. */
				const grounds = new Map<string, number[]>();
				for (const [name, value] of [
					["black", 0],
					["white", 255],
				] as const) {
					const picture = new PNG({ width: 9, height: 16 });
					for (let i = 0; i < picture.data.length; i++)
						picture.data[i] = i % 4 === 3 ? 255 : value;
					const frame = `canvas { filter: brightness(0) invert(${value / 255}) !important }`;
					const read = async (
						p: Page,
						at: string,
						within?: string,
						over: "a picture" | "words" = "a picture",
					) => {
						const { text, ratio, ground } = await weakest(p, within);
						expect(
							ratio,
							`${colorScheme}, ${name} picture, ${at}: ${text}`,
						).toBeGreaterThanOrEqual(4.5);
						if (over === "a picture")
							grounds.set(at, [...(grounds.get(at) ?? []), ground]);
					};

					// the home of a phone: its videos' posters go by under the prompt, the suggestions and a notice
					const small = await page("phone", { colorScheme });
					await small.route(/\/poster(\?|$)/, (route) =>
						route.fulfill({
							contentType: "image/png",
							body: PNG.sync.write(picture),
						}),
					);
					await small.goto(phone);
					const home = small.getByTestId("phone-home");
					await home.locator("button[data-project-id] img").first().waitFor();
					const last = home.locator("button[data-project-id]").last();
					for (const top of [0, 25, 50]) {
						await listTo(last, top);
						await read(small, `home at ${top}px`);
					}
					// over the same posters: the drawer, and a sheet
					await home.getByTestId("phone-sidebar").tap();
					await read(small, "drawer", '[data-testid="phone-drawer"]');
					await small.keyboard.press("Escape");
					await small.getByTestId("phone-drawer").waitFor({ state: "hidden" });
					await home.getByTestId("phone-target").tap();
					const targets = small.getByTestId("phone-targets");
					await read(small, "sheet", '[data-testid="phone-targets"]');
					await targets.locator(`button[data-project-id="${working}"]`).tap();
					await home.getByText("Pi가 이 영상에서 작업 중입니다.").waitFor();
					await targets.waitFor({ state: "hidden" });
					for (const top of [0, 25, 50]) {
						await listTo(last, top);
						await read(small, `notice at ${top}px`);
					}
					// a request that did not arrive is told in red
					await small.route("**/agent/workspace/conversations", (route) =>
						route.abort(),
					);
					await home.getByTestId("phone-target").tap();
					await targets.getByRole("button", { name: "새 영상" }).tap();
					await targets.waitFor({ state: "hidden" });
					await home.getByRole("textbox", { name: "프롬프트" }).fill("새 영상");
					await home.getByRole("button", { name: "전송", exact: true }).tap();
					await home.getByRole("alert").waitFor();
					for (const top of [0, 25, 50]) {
						await listTo(last, top);
						await read(small, `error at ${top}px`);
					}

					// a paid step waits over the conversation
					await small.goto(`${phone}#/p/${asking}`);
					await small.addStyleTag({ content: frame });
					await small.getByTestId("pi-production-approval").waitFor();
					await read(small, "approval", undefined, "words");
					await small.context().close();

					// a phone that may not use the AI 작업실 is told why over its videos
					const locked = await page("phone", {
						colorScheme,
						extraHTTPHeaders: {},
					});
					await locked.route(/\/poster(\?|$)/, (route) =>
						route.fulfill({
							contentType: "image/png",
							body: PNG.sync.write(picture),
						}),
					);
					await locked.goto(phone);
					const row = locked.locator("button[data-project-id]").last();
					await locked.locator("button[data-project-id] img").first().waitFor();
					await row.waitFor();
					await read(locked, "locked home");
					await locked.context().close();

					// the Mac's window: the lists of the prompt open over the preview beside it
					const wide = await page("mac", { colorScheme });
					await wide.goto(`${mac}#/p/${quiet}`);
					await wide.addStyleTag({ content: frame });
					await wide.getByTestId("preview-canvas").waitFor();
					const dock = wide.getByTestId("ai-dock");
					await dock.getByText("14번째 답입니다.").waitFor();
					for (const [role, label, within, over] of [
						["combobox", "모델", "[data-agent-model-picker]", "a picture"],
						["combobox", "추론 강도", "[data-agent-thinking-picker]", "words"],
						["combobox", "권한 모드", "[data-permission-mode-picker]", "words"],
						["button", "스킬", "[data-agent-skill-picker]", "words"],
					] as const) {
						await dock.getByRole(role, { name: label }).first().click();
						await wide.locator(within).waitFor();
						await read(wide, label, within, over);
						await wide.keyboard.press("Escape");
						await wide.locator(within).waitFor({ state: "detached" });
					}
					if (name === "black") {
						// beside the preview, over the conversation alone: one picture is enough
						const log = dock.getByRole("log");
						const own = '[data-testid="ai-dock"]';
						const latest = dock.getByRole("button", { name: "최근 메시지" });
						for (const top of [0, 20, 40, 1e4]) {
							await listTo(log, top);
							// its button goes at the end of the talk: gone between the reading of the words and the picture, it is
							// weighed against what it stood over (#2811)
							await latest.waitFor({
								state: top === 1e4 ? "hidden" : "visible",
							});
							await read(wide, `dock at ${top}px`, own, "words");
						}
						await dock.getByRole("button", { name: "대화 기록" }).click();
						await dock.getByTestId("agent-conversation-history").waitFor();
						await read(wide, "history", own, "words");
						await dock.getByRole("button", { name: "대화 기록" }).click();
						await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
						await read(wide, "menu", ".popover", "words");
						await wide.getByRole("button", { name: "프로젝트 정보" }).click();
						await dock.getByTestId("ai-dock-info").waitFor();
						await read(wide, "info", own, "words");
					}
					await wide.context().close();
				}
				for (const [at, [black = 0, white = 0]] of grounds)
					expect(
						white - black,
						`${colorScheme}: the picture stands behind ${at}`,
					).toBeGreaterThan(0.0002);
			}
		} finally {
			await close();
		}
	},
	120_000,
);

const boxOf = async (part: Locator) => {
	const box = await part.boundingBox();
	if (!box) throw new Error("not on the screen");
	return { ...box, right: box.x + box.width, bottom: box.y + box.height };
};

/** Glass inside glass. */
const nested = async (page: Page) => {
	await markPanes(page);
	return page
		.locator("[data-pane] [data-pane]")
		.evaluateAll((panes) => panes.map((el) => el.className));
};

browserTest(
	"the glass is solid for a person who asked for less transparency or more contrast, and never inside another",
	async () => {
		const { ids, page, phone, mac, close } = await open();
		try {
			const small = await page("phone");
			const wide = await page("mac");
			await small.goto(`${phone}#/p/${ids[0]}`);
			await small.getByRole("button", { name: "더 넣기" }).tap();
			for (const [label, within] of [
				["모델", "[data-agent-model-picker]"],
				["추론 강도", "[data-agent-thinking-picker]"],
			] as const) {
				await small
					.getByTestId("phone-add")
					.getByRole("combobox", { name: label })
					.tap();
				await small.locator(within).waitFor();
				expect(await nested(small)).toEqual([]);
				await small.locator(`${within}[data-pane]`).waitFor({ timeout: 1000 });
				await small.keyboard.press("Escape");
				await small.locator(within).waitFor({ state: "detached" });
			}
			// words that stand in a page and float over nothing are on no glass
			const locked = await page("phone", { extraHTTPHeaders: {} });
			await locked.goto(`${phone}#/metrics`);
			await locked.getByTestId("ai-dock-locked").waitFor();
			expect(await markPanes(locked), "glass on a page's own words").toBe(0);
			await locked.context().close();
			await small.goto(phone);
			await small.getByTestId("phone-target").waitFor();
			expect(await nested(small)).toEqual([]);
			await wide.goto(`${mac}#/assistant/${ids[0]}`);
			const dock = wide.getByTestId("ai-dock");
			await dock.getByText("14번째 답입니다.").waitFor();
			await dock.getByRole("button", { name: "AI 작업실 메뉴" }).click();
			expect(await nested(wide)).toEqual([]);
			await wide.getByRole("button", { name: "프로젝트 정보" }).click();
			await dock.getByTestId("ai-dock-info").waitFor();
			await dock.getByRole("button", { name: "대화 기록" }).click();
			await dock.getByTestId("agent-conversation-history").waitFor();
			expect(await nested(wide)).toEqual([]);

			for (const p of [small, wide]) {
				const see = () =>
					p.locator("[data-pane]").evaluateAll((panes) => {
						const brush = document.createElement("canvas").getContext("2d");
						if (!brush) throw new Error("canvas context unavailable");
						return panes.map((el) => {
							const style = getComputedStyle(el);
							brush.clearRect(0, 0, 1, 1);
							brush.fillStyle = style.backgroundColor;
							brush.fillRect(0, 0, 1, 1);
							return {
								filtered: style.backdropFilter !== "none",
								opaque: brush.getImageData(0, 0, 1, 1).data[3] === 255,
							};
						});
					});
				const glass = await see();
				expect(glass.length).toBeGreaterThan(2);
				for (const part of glass)
					expect(part).toEqual({ filtered: true, opaque: false });
				const solid = glass.map(() => ({ filtered: false, opaque: true }));
				const cdp = await p.context().newCDPSession(p);
				for (const [name, value] of [
					["prefers-reduced-transparency", "reduce"],
					["prefers-contrast", "more"],
				] as const) {
					await cdp.send("Emulation.setEmulatedMedia", {
						features: [{ name, value }],
					});
					expect(await see(), name).toEqual(solid);
				}
				await cdp.send("Emulation.setEmulatedMedia", { features: [] });
				expect(await see()).toEqual(glass);
				await p.evaluate(() => {
					document.documentElement.dataset.contrast = "high";
				});
				expect(await see(), "data-contrast").toEqual(solid);
			}
		} finally {
			await close();
		}
	},
	60_000,
);

browserTest(
	"what is read ends above the prompt that floats over it, on a phone and in the dock, however it is drawn",
	async () => {
		const { pi, ids, page, phone, mac, close } = await open();
		const lines = (n: number) =>
			Array.from({ length: n }, (_, i) => `${i + 1}번째 줄`).join("\n");
		/** At the end of the conversation of `scope`: the last words, and how far over the prompt they stop. */
		const gap = async (scope: Locator) =>
			(await boxOf(scope.locator("form"))).y -
			(await boxOf(scope.getByRole("log"))).bottom;
		const scroll = (scope: Locator, up: number) =>
			scope.getByRole("log").evaluate((log, up) => {
				let box: Element | null = log;
				while (box && getComputedStyle(box).overflowY !== "auto")
					box = box.parentElement;
				box?.scrollBy({ top: -up });
			}, up);
		/** A prompt of many lines leaves the end over it, and what is read further up where it is. */
		const grows = async (scope: Locator) => {
			const field = scope.getByRole("textbox", { name: "프롬프트" });
			await until(async () => (await gap(scope)) >= 0, "the end over it");
			const low = (await boxOf(scope.locator("form"))).height;
			await field.fill(lines(5));
			await until(
				async () => (await boxOf(scope.locator("form"))).height > low + 40,
				"a higher prompt",
			);
			await until(async () => (await gap(scope)) >= 0, "the end over it still");
			await scroll(scope, 260);
			const latest = scope.getByRole("button", { name: "최근 메시지" });
			await latest.waitFor();
			// a phone's picture folds meanwhile
			await scope.page().waitForTimeout(500);
			const read = scope.getByText("12번째 요청");
			const before = (await boxOf(read)).y;
			await field.fill(lines(2));
			await until(
				async () => (await boxOf(scope.locator("form"))).height < low + 40,
				"a lower prompt",
			);
			// the room under the words follows the prompt a frame later
			await scope.page().waitForTimeout(100);
			expect(Math.abs((await boxOf(read)).y - before)).toBeLessThan(2);
			await field.fill(lines(6));
			await until(
				async () => (await boxOf(scope.locator("form"))).height > low + 40,
				"a higher prompt again",
			);
			await scope.page().waitForTimeout(100);
			expect(Math.abs((await boxOf(read)).y - before)).toBeLessThan(2);
			expect((await boxOf(latest)).bottom).toBeLessThanOrEqual(
				(await boxOf(scope.locator("form"))).y,
			);
			await field.fill("");
			await latest.click();
		};
		try {
			const small = await page("phone");
			await small.goto(phone);
			const home = small.getByTestId("phone-home");
			const last = home.locator("button[data-project-id]").last();
			await last.scrollIntoViewIfNeeded();
			const chips = small.getByRole("list", { name: "추천 요청" });
			await until(
				async () =>
					(await boxOf(last)).bottom <=
					(await boxOf(chips.getByRole("button").first())).y,
				"the last video over the suggestions",
			);
			// the settings hide the page, and with it the height of all that floats: the list comes back where it was
			await listTo(last, 40);
			const video = (await boxOf(last)).y;
			await home.getByTestId("phone-sidebar").tap();
			await small.getByTestId("app-settings").tap();
			await small.getByTestId("settings-back").tap();
			await last.waitFor();
			expect((await boxOf(last)).y).toBe(video);
			await small.goto(`${phone}#/p/${ids[0]}`);
			const talk = small.getByTestId("ai-dock");
			await talk.getByText("14번째 답입니다.").waitFor();
			await grows(talk);
			// a phone on its side keeps the height for the words
			await chips.waitFor();
			await small.setViewportSize({ width: 844, height: 390 });
			await chips.waitFor({ state: "hidden" });

			// a new video's page is named by what was asked, which may be long: the name is cut, in the window
			await small.setViewportSize(SMALL_PHONE.viewport);
			await small.goto(phone);
			const asked =
				"비 오는 날 창가에서 듣기 좋은 노래를 소개하는 영상을 만들어 줘";
			await home.getByRole("textbox", { name: "프롬프트" }).fill(asked);
			await home.getByRole("button", { name: "전송", exact: true }).tap();
			const name = small
				.getByTestId("phone-new-video")
				.getByRole("heading", { name: asked });
			expect((await boxOf(name)).right).toBeLessThanOrEqual(390 - 12);
			expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
				true,
			);
			// a phone that may not use the AI 작업실 has 홈 in the bar, and its search at the end of it all the same
			const locked = await page("phone", { extraHTTPHeaders: {} });
			await locked.goto(phone);
			await locked.getByRole("heading", { name: "홈" }).waitFor();
			const find = locked.getByRole("button", { name: "영상 찾기" });
			expect((await boxOf(find)).right).toBe(390 - 12);

			// the dock beside the page, from its least width to its largest: the history opens inside it
			const wide = await page("mac");
			await wide.goto(`${mac}#/assistant/${ids[0]}`);
			const dock = wide.getByTestId("ai-dock");
			const history = dock.getByRole("button", { name: "대화 기록" });
			const inside = async (width?: number) => {
				const own = await boxOf(dock);
				if (width) expect(Math.round(own.width)).toBe(width);
				await history.click();
				const list = await boxOf(
					dock.getByTestId("agent-conversation-history"),
				);
				expect(list.x).toBeGreaterThan(own.x);
				expect(list.right).toBeLessThan(own.right);
				expect(list.width).toBeLessThanOrEqual(320);
				await history.click();
			};
			for (const [window, width] of [
				[1120, 320],
				[1182, 331],
				[1440, 400],
			] as const) {
				await wide.setViewportSize({ width: window, height: 860 });
				await dock.getByText("14번째 답입니다.").waitFor();
				await inside(width);
			}
			// only the words scroll: the hidden names of who speaks once took the dock along, with its head and its prompt
			await scroll(dock, 1e4);
			expect(
				await dock.evaluate((el) => el.scrollHeight - el.clientHeight),
			).toBe(0);
			// and they begin under what the head opens, then under the head again
			const start = async () => (await boxOf(dock.getByRole("log"))).y;
			const under = await start();
			const info = dock.getByTestId("ai-dock-info");
			const toggleInfo = async () => {
				const menu = dock.getByRole("button", { name: "AI 작업실 메뉴" });
				await menu.click();
				await wide.getByRole("button", { name: "프로젝트 정보" }).click();
				// the menu gives the focus back when it is gone
				await until(
					() => menu.evaluate((el) => el === document.activeElement),
					"the focus back on the menu",
				);
			};
			await toggleInfo();
			await info.waitFor();
			await until(
				async () => (await start()) >= (await boxOf(info)).bottom,
				"the words under the info",
			);
			await toggleInfo();
			await until(async () => (await start()) === under, "under the head");
			// what the keyboard goes to comes out from under the glass, with the 4px of its ring
			const link = (n: number) =>
				dock.getByRole("link", { name: `${n}번째 안내` });
			const head = await boxOf(dock.locator("header"));
			const prompt = await boxOf(dock.locator("form"));
			await link(6).focus();
			await scroll(dock, head.bottom - 8 - (await boxOf(link(5))).y);
			await wide.keyboard.press("Shift+Tab");
			await until(
				async () => (await boxOf(link(5))).y - 4 >= head.bottom,
				"the ring clear of the head",
			);
			await link(8).focus();
			await scroll(dock, prompt.y + 8 - (await boxOf(link(9))).bottom);
			await wide.keyboard.press("Tab");
			await until(
				async () => (await boxOf(link(9))).bottom + 4 <= prompt.y,
				"the ring clear of the prompt",
			);
			await dock.getByRole("button", { name: "최근 메시지" }).click();
			await scroll(dock, 90);
			const said = dock.getByText("13번째 답입니다.");
			const { y: place } = await boxOf(said);
			await wide.getByTestId("app-settings").click();
			await wide.getByTestId("settings-back").click();
			await said.waitFor();
			expect((await boxOf(said)).y).toBe(place);
			await dock.getByRole("button", { name: "최근 메시지" }).click();
			await grows(dock);
			// in a narrow window it is a drawer over the page
			await wide.setViewportSize({ width: 1000, height: 860 });
			await dock.waitFor({ state: "detached" });
			await wide.getByTestId("ai-dock-toggle").click();
			await dock.getByText("14번째 답입니다.").waitFor();
			await inside();
			await grows(dock);
			await wide.setViewportSize({ width: 1440, height: 860 });
			await wide.locator("aside[data-testid='ai-dock']").waitFor();
			await dock.getByText("14번째 답입니다.").waitFor();
			await until(async () => (await gap(dock)) >= 0, "the end, in a column");
			// the notice of an old build lifts the prompt by its padding alone, and the words go up with it. It comes after the
			// first frames, in which every height is told anyway
			await wide.waitForTimeout(200);
			const { y } = await boxOf(dock.locator("form"));
			await wide.evaluate(() => {
				document.documentElement.dataset.buildBanner = "shown";
			});
			await until(
				async () => (await boxOf(dock.locator("form"))).y < y - 90,
				"the prompt over the notice",
			);
			await until(async () => (await gap(dock)) >= 0, "the end over both");
			expect(pi.prompts.map(({ text }) => text)).toEqual([asked]);
		} finally {
			await close();
		}
	},
	120_000,
);

browserTest(
	"a finger reaches the list beside the glass and nothing that has faded away under it, and the keyboard's focus shows on it",
	async () => {
		const { pi, ids, page, phone, mac, close } = await open();
		/** Whether a touch at that point lands in the list that `part` is in. */
		const lands = (part: Locator, x: number, y: number) =>
			part.evaluate(
				(el, [x = 0, y = 0]) => {
					let box: Element | null = el;
					while (box && getComputedStyle(box).overflowY !== "auto")
						box = box.parentElement;
					return !!box?.contains(document.elementFromPoint(x, y));
				},
				[x, y],
			);
		/** What scrolls and takes no touch of its own: iPhone Safari does not scroll it, though its parts take theirs. */
		const stuck = (p: Page) =>
			p.evaluate(() =>
				[...document.querySelectorAll("body *")]
					.filter((el) => {
						const { overflowX, overflowY, pointerEvents } =
							getComputedStyle(el);
						return (
							/auto|scroll/.test(overflowX + overflowY) &&
							pointerEvents === "none"
						);
					})
					.map((el) => el.className),
			);
		const edge = (part: Locator) =>
			part.evaluate((el) => getComputedStyle(el).boxShadow);
		try {
			const small = await page("phone");
			await small.goto(phone);
			const video = small.locator("button[data-project-id]").last();
			await video.waitFor();
			const chips = small.getByRole("list", { name: "추천 요청" });
			const row = await boxOf(chips);
			expect(row.right, "room beside a short row").toBeLessThan(388);
			expect(await lands(video, (row.right + 390) / 2, row.y + 20)).toBe(true);
			expect(await lands(video, row.x + 20, row.y + 20)).toBe(false);
			expect(await lands(video, 195, 664 - 4), "under the prompt").toBe(false);
			expect(await stuck(small)).toEqual([]);

			// a sheet that the keyboard opens takes the focus itself, and keeps the edge of its glass
			const target = small.getByTestId("phone-target");
			await target.focus();
			await small.keyboard.press("Enter");
			const sheet = small.locator(
				"[data-testid='phone-targets'] [data-autofocus]",
			);
			await sheet.waitFor();
			expect(await sheet.evaluate((el) => el.matches(":focus-visible"))).toBe(
				true,
			);
			expect(await edge(sheet)).not.toBe("none");
			await small.keyboard.press("Escape");
			await sheet.waitFor({ state: "detached" });
			await small.keyboard.press("Tab");
			await chips.getByRole("button").first().focus();
			expect(await edge(chips.getByRole("button").first())).toContain(
				"0px 0px 0px 6px",
			);

			await small.goto(`${phone}#/p/${ids[0]}`);
			const talk = small.getByTestId("ai-dock");
			await talk.getByText("14번째 답입니다.").waitFor();
			expect(await lands(talk.getByRole("log"), 195, 664 - 4)).toBe(false);
			expect(await stuck(small)).toEqual([]);

			// in a new video's talk the focus comes out from under the bar, with the 4px of its ring
			await small.goto(phone);
			await small.getByRole("textbox", { name: "프롬프트" }).fill("새 영상");
			await small.getByRole("button", { name: "전송", exact: true }).tap();
			const made = small.getByTestId("phone-new-video");
			await made.waitFor();
			const sent = pi.prompts.at(-1);
			if (!sent) throw new Error("the new video was not asked for");
			Object.assign(pi.talkOf(sent.project, sent.conversation), {
				messages: LONG,
				running: false,
			});
			await made.getByText("14번째 답입니다.").waitFor();
			const link = (n: number) =>
				made.getByRole("link", { name: `${n}번째 안내` });
			const bar = await boxOf(made.locator("header"));
			await link(6).focus();
			await link(5).evaluate((el, top) => {
				let box: Element | null = el;
				while (box && getComputedStyle(box).overflowY !== "auto")
					box = box.parentElement;
				box?.scrollBy({ top: el.getBoundingClientRect().top - top });
			}, bar.bottom - 8);
			await small.keyboard.press("Shift+Tab");
			await until(
				async () => (await boxOf(link(5))).y - 4 >= bar.bottom,
				"the ring clear of the bar",
			);

			const wide = await page("mac");
			await wide.goto(`${mac}#/p/${ids[0]}`);
			const dock = wide.getByTestId("ai-dock");
			await dock.getByText("14번째 답입니다.").waitFor();
			const box = await boxOf(dock);
			const log = dock.getByRole("log");
			expect(await lands(log, box.x + box.width / 2, box.bottom - 4)).toBe(
				false,
			);
			expect(await stuck(wide)).toEqual([]);
			// the ring of F6 goes all around the dock, over the head's glass too
			for (let n = 0; n < 8; n++) {
				await wide.keyboard.press("F6");
				if (await wide.locator("#ai-dock[data-region-focus]").count()) break;
			}
			await wide.locator("#ai-dock[data-region-focus]").waitFor();
			const ring = PNG.sync.read(await wide.screenshot({ scale: "css" }));
			const dot = (x: number, y: number) => {
				const at = 4 * (Math.round(y) * ring.width + Math.round(x));
				return [...ring.data.subarray(at, at + 3)];
			};
			expect(dot(box.x + box.width / 2, box.y + 0.5), "its upper edge").toEqual(
				// inside the hairline at the dock's start
				dot(box.x + 2, box.y + box.height / 2),
			);
			await listTo(log, 0);
			const latest = dock.getByRole("button", { name: "최근 메시지" });
			await latest.waitFor();
			await latest.focus();
			expect(await edge(latest)).toContain("0px 0px 0px 6px");
		} finally {
			await close();
		}
	},
	60_000,
);
