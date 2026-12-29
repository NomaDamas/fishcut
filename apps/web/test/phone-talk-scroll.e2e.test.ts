// proof: heavy browser
// A phone's conversation under a finger while Pi's answer comes in (#2926). The list hangs from its end, so every new line
// there would push what the person reads up, against a finger that pulls it down. Real touches (CDP), Pi is faked.
import { expect } from "bun:test";
import type { CDPSession, Page } from "playwright";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { fakePi } from "./fake-pi.ts";
import { PHONE, remoteSetup, TAILNET, watchRefused } from "./remote-setup.ts";

const LINE = "답이 이어서 들어옵니다. 조용한 카페를 소개하는 문장입니다. ";
/** Where the finger goes down, clear of the picture and of the prompt. */
const FROM = { x: 180, y: 480 };
/** What the browser keeps of a finger's first way before it scrolls. */
const SLOP = 24;

/** How far down the screen the message `n` stands. */
const placeOf = (page: Page, n: number) =>
	page.evaluate((index) => {
		const lines = document.querySelectorAll("#ai-dock [role=log] > ol > li");
		const line = lines[index];
		if (!line) throw new Error(`no message ${index}`);
		return line.getBoundingClientRect().top;
	}, n);

/** One finger pulls `dy` down in small steps over a second; where the message stood after each. */
async function pull(cdp: CDPSession, page: Page, n: number, dy: number) {
	const at = (y: number) => [{ x: FROM.x, y, id: 1 }];
	const places = [await placeOf(page, n)];
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: at(FROM.y),
	});
	for (let step = 1; step <= 20; step++) {
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: at(FROM.y + (dy * step) / 20),
		});
		await Bun.sleep(50);
		places.push(await placeOf(page, n));
	}
	return {
		places,
		up: () =>
			cdp.send("Input.dispatchTouchEvent", {
				type: "touchEnd",
				touchPoints: [],
			}),
	};
}

browserTest(
	"what a person pulls down goes with the finger while an answer comes in, stays where it was let go, and the end is the newest line",
	async () => {
		const pi = fakePi();
		const refused: string[] = [];
		let close = async () => {};
		let coming: ReturnType<typeof setInterval> | undefined;
		try {
			const setup = await remoteSetup();
			close = setup.close;
			const talk = pi.talkOf(setup.doc.id);
			talk.messages = Array.from({ length: 24 }, (_, n) => ({
				role: n % 2 ? "assistant" : "user",
				text: `${n + 1}번째 말입니다. ${LINE.repeat(n % 2 ? 4 : 1)}`,
			}));
			talk.running = true;
			const context = await setup.browser.browser.newContext({
				...PHONE,
				extraHTTPHeaders: TAILNET,
			});
			watchRefused(context, refused);
			const page = await context.newPage();
			page.setDefaultTimeout(15_000);
			await page.goto(`${setup.origin}/#/p/${setup.doc.id}`);
			await page.getByText("24번째 말입니다.").waitFor();
			const cdp = await context.newCDPSession(page);
			const height = () =>
				page.evaluate(
					() =>
						document.querySelector("#ai-dock [role=log]")?.scrollHeight ?? 0,
				);

			let lines = 0;
			coming = setInterval(() => {
				const last = talk.messages.at(-1);
				if (!last) return;
				lines++;
				talk.messages = [
					...talk.messages.slice(0, -1),
					{ ...last, text: `${last.text}${LINE}` },
				];
			}, 120);
			const before = await height();
			await until(async () => (await height()) > before, "the answer comes in");

			const start = await height();
			const { places, up } = await pull(cdp, page, 20, 200);
			// the answer did grow under the finger: without that this says nothing
			expect((await height()) - start).toBeGreaterThan(40);
			const steps = places.slice(1).map((y, n) => y - (places[n] ?? y));
			expect(Math.min(...steps)).toBeGreaterThan(-2);
			const went = (places.at(-1) ?? 0) - (places[0] ?? 0);
			expect(went).toBeGreaterThan(200 - SLOP);
			expect(went).toBeLessThan(202);

			// let go: it stays there while more comes in
			await up();
			const left = await placeOf(page, 20);
			const then = await height();
			await until(async () => (await height()) > then + 60, "more comes in");
			await Bun.sleep(300);
			expect(Math.abs((await placeOf(page, 20)) - left)).toBeLessThan(2);

			// back at the end the newest words are there, none of them kept out below it
			await page.getByRole("button", { name: "최근 메시지" }).tap();
			await until(
				() =>
					page.evaluate(() => {
						const thread = document.querySelector<HTMLElement>(
							"#ai-dock [role=log]",
						)?.parentElement;
						const list = thread?.parentElement;
						if (!thread || !list) return false;
						const gap =
							thread.getBoundingClientRect().bottom -
							list.getBoundingClientRect().bottom;
						return Math.abs(list.scrollTop) < 1 && Math.abs(gap) < 1;
					}),
				"the end of the conversation",
			);
			expect(lines).toBeGreaterThan(5);
			expect(refused).toEqual([]);
		} finally {
			clearInterval(coming);
			await close();
			pi.restore();
		}
	},
	60_000,
);
