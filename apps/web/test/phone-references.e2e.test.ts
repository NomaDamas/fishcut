// proof: heavy browser
// 레퍼런스 찾기 on a phone the Mac allowed (#2717): a search and a link, the memo and 저장, 팔로우, and 가져가 분석 into a
// video that is there or a new one, up to the prompt Pi gets. The daemon and its download jobs are real, the search and
// the downloader stand in, Pi is faked. No request of any page is refused by the daemon. Every account, channel and link
// here is made up.
import { expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DiscoveryRegistry, importedCandidate } from "@fishcut/core/discovery";
import axe from "axe-core";
import type { Locator, Page } from "playwright";
import { FAKE_DOWNLOAD_FACTS } from "../../../packages/core/providers/test/fake-download.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import {
	fakePictureServer,
	fakeYtDlp,
	PNG,
} from "../../server/test/thumbnail-stand-ins.ts";
import { fakePi } from "./fake-pi.ts";
import {
	PHONE,
	REMOTE_NAME,
	remoteSetup,
	standInKeyboard,
	TAILNET,
	watchRefused,
} from "./remote-setup.ts";

const CLIP = resolve(
	import.meta.dir,
	"../../../scripts/proof/bench/compositor/fixtures/clip-a.mp4",
);
const DOWNLOADER = resolve(
	import.meta.dir,
	"../../../packages/core/providers/test/fake-download.ts",
);
const DOWNLOADS = {
	FISHCUT_PROVIDER_MODULES: DOWNLOADER,
	FISHCUT_FAKE_DOWNLOAD_FILE: CLIP,
};
const TITLE = "아침에 물부터 마시면";
/** What the downloaded video is called in the document. */
const REFERENCE = FAKE_DOWNLOAD_FACTS.title;
const FIRST = "youtube:abcdefghijk";
const TIKTOK =
	"https://www.tiktok.com/@fixture_account/video/7000000000000000001";
const reel = (n: number) => `https://www.instagram.com/reel/FixtureCard${n}/`;
/** A day of this year, so that a card says it without the year. */
const DAY = new Date(new Date().getFullYear(), 0, 5, 12).toISOString();

const found = (id: string, title: string, views: number) => {
	const c = importedCandidate(`https://www.youtube.com/shorts/${id}`);
	return {
		...c,
		title,
		creator: "지어낸 채널",
		published_at: DAY,
		metrics: { ...c.metrics, views, observed_at: DAY },
	};
};
const search = () =>
	new DiscoveryRegistry().register({
		id: "youtube-data-api",
		name: "YouTube Data API",
		platforms: ["youtube"],
		available: () => true,
		limitation: "fixture",
		search: async () => [
			found("abcdefghijk", TITLE, 820_000),
			found("bcdefghijkl", "출근 전 20분 루틴", 410_000),
		],
	});

/** What axe holds against the part `selector` names. */
async function violations(page: Page, selector: string) {
	await page.context().route("**/phone-references-axe.js", (route) =>
		route.fulfill({
			body: axe.source,
			contentType: "application/javascript",
		}),
	);
	await page.addScriptTag({ url: "/phone-references-axe.js" });
	return page.evaluate(async (part) => {
		const scan = (globalThis as typeof globalThis & { axe: typeof axe }).axe;
		const result = await scan.run(part, {
			runOnly: {
				type: "tag",
				values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
			},
		});
		return result.violations.map((issue) => ({
			id: issue.id,
			nodes: issue.nodes.map((node) => node.target),
		}));
	}, selector);
}

/** The pressed button is gone with what it was in, and the focus is in what came: not back at the top of the page. */
const focusStays = (phone: Page, what: string) =>
	until(
		() =>
			phone.evaluate(() => {
				const at = document.activeElement;
				return at !== null && at !== document.body;
			}),
		`the focus after ${what}`,
	);

/** A phone on the Tailscale address, on 레퍼런스 찾기, and what of it the daemon refused. */
async function onReferences(setup: Awaited<ReturnType<typeof remoteSetup>>) {
	const context = await setup.browser.browser.newContext({
		...PHONE,
		extraHTTPHeaders: TAILNET,
	});
	const refused: string[] = [];
	watchRefused(context, refused);
	const keyboard = await standInKeyboard(context);
	const phone = await context.newPage();
	phone.setDefaultTimeout(15_000);
	await phone.goto(`${setup.origin}/`);
	await phone.getByTestId("phone-sidebar").tap();
	await phone.getByTestId("nav-references").tap();
	const page = phone.getByTestId("projects-page");
	const field = page.getByRole("searchbox", { name: "검색어나 영상 링크" });
	const go = page.getByRole("button", { name: "찾기", exact: true });
	const sheet = phone.getByTestId("phone-candidate");
	const card = (id: string) => page.locator(`[data-candidate-id="${id}"]`);
	await field.waitFor();
	// the lists are read: what the field holds from here on is the person's
	await page.getByText("목록 불러오는 중").waitFor({ state: "detached" });
	const find = async (words: string) => {
		await field.fill(words);
		await go.tap();
	};
	return { phone, page, field, go, sheet, card, find, refused, keyboard };
}

browserTest(
	"a phone searches, keeps a candidate with its memo, brings a link and follows an account",
	async () => {
		const pi = fakePi();
		let close = async () => {};
		try {
			const setup = await remoteSetup({ discovery: search() });
			close = setup.close;
			const { phone, page, field, go, sheet, card, find, refused, keyboard } =
				await onReferences(setup);
			const stored = (id: string) =>
				setup.daemon.referenceDiscovery.candidate(id);
			const followed = () =>
				setup.daemon.referenceDiscovery.follow.list().map((a) => a.id);

			await page
				.getByText("찾거나 링크를 넣으면 여기에 후보가 나옵니다.")
				.waitFor();
			expect(await go.count()).toBe(0);
			await find("아침 루틴");
			await card(FIRST).getByText("82만 회, 1월 5일").waitFor();
			await page.getByRole("tab", { name: "찾은 후보 2" }).waitFor();
			// the text has been sent: its button is gone, until the person is at the field again
			expect(await go.count()).toBe(0);
			await field.tap();
			await go.tap();
			await until(async () => (await go.count()) === 0, "it is sent again");
			expect(await violations(phone, '[data-testid="projects-page"]')).toEqual(
				[],
			);

			await card(FIRST).tap();
			await sheet.getByRole("heading", { name: TITLE }).waitFor();
			await sheet.getByText("지어낸 채널").waitFor();
			expect(
				await sheet
					.getByRole("link", { name: "원본 열기" })
					.getAttribute("href"),
			).toBe("https://www.youtube.com/shorts/abcdefghijk");
			const memo = sheet.getByRole("textbox", { name: "후보 메모" });
			// an iPhone's keyboard and Safari's bars leave room for a part of the sheet: the memo and the button that saves it
			const save = sheet.getByRole("button", { name: "저장", exact: true });
			const inSight = async (what: Locator) => {
				const [head, box] = await Promise.all([
					sheet.getByRole("button", { name: "닫기" }).boundingBox(),
					what.boundingBox(),
				]);
				return (
					head &&
					box &&
					box.y >= head.y + head.height &&
					box.y + box.height <= PHONE.viewport.height - 480
				);
			};
			await memo.tap();
			await keyboard(phone, 480);
			await until(() => inSight(memo), "the memo over the keyboard");
			await until(() => inSight(save), "its button over the keyboard");
			await memo.fill("첫 컷이 빠르다");
			await keyboard(phone, 0);
			await save.tap();
			await sheet.getByRole("button", { name: "저장함" }).waitFor();
			// the line stands over the open sheet, where it can be read
			await sheet
				.getByTestId("phone-sheet-notice")
				.getByText("저장함")
				.waitFor();
			expect(stored(FIRST)).toMatchObject({
				saved: true,
				user_notes: "첫 컷이 빠르다",
			});
			expect(
				await violations(phone, '[data-testid="phone-candidate"]'),
			).toEqual([]);
			// new words are saved by the same button; it does not let the candidate go
			await memo.fill("자막이 크다");
			await sheet.getByRole("button", { name: "메모 저장" }).tap();
			await sheet.getByRole("button", { name: "저장함" }).waitFor();
			expect(stored(FIRST)).toMatchObject({
				saved: true,
				user_notes: "자막이 크다",
			});
			await sheet.getByRole("button", { name: "저장함" }).tap();
			await sheet.getByRole("button", { name: "저장", exact: true }).waitFor();
			expect(stored(FIRST).saved).toBe(false);
			await sheet.getByRole("button", { name: "닫기" }).tap();

			// a link that is no video says so under the field and is not searched
			await find("https://example.com/video");
			await page
				.getByRole("alert")
				.getByText("지원하지 않는 링크입니다.")
				.waitFor();

			// a video's link is brought, saved and opened, and its account can be followed from the sheet
			await find(TIKTOK);
			await sheet.getByRole("button", { name: "저장함" }).waitFor();
			await until(
				async () => (await field.inputValue()) === "",
				"the field lets the link go",
			);
			expect(
				await page
					.getByTestId("discovery-tab-saved")
					.getAttribute("aria-selected"),
			).toBe("true");
			await sheet.getByRole("button", { name: "계정 팔로우" }).tap();
			await sheet.getByRole("button", { name: "팔로우함" }).waitFor();
			expect(followed()).toEqual(["tiktok:fixture_account"]);
			await sheet.getByRole("button", { name: "팔로우함" }).tap();
			await sheet.getByRole("button", { name: "계정 팔로우" }).waitFor();
			expect(followed()).toEqual([]);
			await sheet.getByRole("button", { name: "닫기" }).tap();

			// the accounts tab has its own field
			await page.getByTestId("discovery-tab-accounts").tap();
			await page.getByText("팔로우한 계정 없음").waitFor();
			await page
				.getByRole("textbox", { name: "팔로우할 계정 링크" })
				.fill("https://www.tiktok.com/@fixture_other");
			await page.getByRole("button", { name: "팔로우", exact: true }).tap();
			await page.getByRole("button", { name: "확인함으로 표시" }).tap();
			await phone
				.getByTestId("phone-notice")
				.getByText("확인함으로 표시")
				.waitFor();
			await page.getByRole("button", { name: "모든 팔로우 계정" }).tap();
			await focusStays(phone, "going back to every account");
			await page.locator('[data-account-id="tiktok:fixture_other"]').tap();
			await focusStays(phone, "opening an account");
			await page.getByRole("button", { name: "팔로우 해제" }).tap();
			await page.getByText("팔로우한 계정 없음").waitFor();
			await focusStays(phone, "letting an account go");
			expect(followed()).toEqual([]);
			expect(refused).toEqual([]);
		} finally {
			pi.restore();
			await close();
		}
	},
	90_000,
);

browserTest(
	"가져가 분석 puts the reference in a video, and the next prompt is about it",
	async () => {
		const pi = fakePi();
		let close = async () => {};
		try {
			const setup = await remoteSetup({
				videos: ["가을 산책"],
				discovery: search(),
				env: DOWNLOADS,
			});
			close = setup.close;
			const video = setup.videos[0]?.id ?? "";
			const { phone, page, sheet, card, find, refused } =
				await onReferences(setup);
			const references = (id: string) =>
				setup.daemon.projects
					.get(id)
					.doc.assets.filter((a) => a.kind === "reference");
			const project = phone.getByTestId("mobile-project");
			const reference = project.getByTestId("phone-reference");
			const prompt = phone.getByRole("textbox", { name: "프롬프트" });

			await find("아침 루틴");
			await card(FIRST).tap();
			await sheet.getByRole("button", { name: "가져가 분석" }).tap();
			await sheet
				.getByRole("heading", { name: "어느 영상에 넣을까요?" })
				.waitFor();
			await focusStays(phone, "가져가 분석");
			await sheet.locator(`button[data-project-id="${video}"]`).tap();

			// it ended with its sheet open: the app is on that video, with the reference over the prompt
			await reference.getByText(REFERENCE).waitFor();
			await reference.getByText(/^레퍼런스, \d+:\d{2}$/).waitFor();
			expect(new URL(phone.url()).hash).toBe(`#/p/${video}`);
			const [asset, ...more] = references(video);
			expect(more).toEqual([]);
			expect(setup.daemon.referenceDiscovery.candidate(FIRST).saved).toBe(true);
			expect(await prompt.getAttribute("placeholder")).toBe(
				"이 레퍼런스로 무엇을 할까요?",
			);
			await project
				.getByRole("button", { name: "이 자막 모양으로 바꿔 줘" })
				.waitFor();
			await project
				.getByRole("button", { name: "구성과 컷 길이를 분석해 줘" })
				.tap();
			await until(async () => pi.prompts.length === 1, "Pi has the request");
			expect(pi.prompts[0]).toMatchObject({
				project: video,
				text: `구성과 컷 길이를 분석해 줘\n레퍼런스 (에셋 ID: ${asset?.id})`,
			});
			// what was said shows the line as a card, and the reference is no longer waiting
			const said = project.getByRole("log").getByTestId("phone-reference");
			await said.getByText(REFERENCE).waitFor();
			expect(await project.getByRole("log").textContent()).not.toContain(
				"에셋 ID",
			);
			await until(
				async () => (await reference.count()) === 1,
				"only the card of what was said",
			);
			expect(await prompt.getAttribute("placeholder")).not.toBe(
				"이 레퍼런스로 무엇을 할까요?",
			);

			// into a new video: named after the candidate, and it can be taken off again. The first take saved the
			// candidate, so it is in the saved list now
			await phone.getByTestId("back-to-projects").tap();
			await page.getByTestId("discovery-tab-saved").tap();
			await card(FIRST).tap();
			await sheet.getByRole("button", { name: "가져가 분석" }).tap();
			await sheet.getByRole("button", { name: "새 영상" }).tap();
			await reference.getByText(REFERENCE).waitFor();
			const made = setup.daemon.projects
				.list()
				.find((p) => p.doc.name === TITLE);
			expect(made && references(made.id)).toHaveLength(1);
			// an empty video has no captions to change
			expect(
				await project
					.getByRole("button", { name: "이 자막 모양으로 바꿔 줘" })
					.count(),
			).toBe(0);
			expect(
				await violations(phone, '[data-testid="phone-reference"]'),
			).toEqual([]);
			await project.getByRole("button", { name: "레퍼런스 빼기" }).tap();
			await reference.waitFor({ state: "detached" });
			await focusStays(phone, "레퍼런스 빼기");
			expect(await page.count()).toBe(0);
			expect(refused).toEqual([]);
		} finally {
			pi.restore();
			await close();
		}
	},
	90_000,
);

browserTest(
	"a download goes on when its sheet is closed, and the phone says when it is there",
	async () => {
		const pi = fakePi();
		let close = async () => {};
		try {
			const setup = await remoteSetup({
				videos: ["가을 산책"],
				discovery: search(),
				env: { ...DOWNLOADS, FISHCUT_FAKE_DOWNLOAD_DELAY_MS: "4000" },
			});
			close = setup.close;
			const video = setup.videos[0]?.id ?? "";
			const { phone, page, sheet, card, find, refused } =
				await onReferences(setup);
			const notice = phone.getByTestId("phone-notice");

			await find("아침 루틴");
			await card(FIRST).tap();
			await sheet.getByRole("button", { name: "가져가 분석" }).tap();
			await sheet.locator(`button[data-project-id="${video}"]`).tap();
			await sheet.getByRole("heading", { name: "내려받는 중" }).waitFor();
			await sheet
				.getByText("이 화면을 닫아도 계속합니다.", { exact: false })
				.waitFor();
			const bar = sheet.getByRole("progressbar", { name: "내려받기" });
			await until(
				async () => (await bar.getAttribute("aria-valuenow")) === "45",
				"the job's progress",
			);
			await sheet.getByRole("button", { name: "닫기" }).tap();

			await notice.getByText("「가을 산책」에 레퍼런스를 넣었습니다").waitFor();
			// the person is where they were
			await page.getByRole("heading", { name: "레퍼런스 찾기" }).waitFor();
			await notice.getByRole("button", { name: "열기" }).tap();
			const project = phone.getByTestId("mobile-project");
			await project
				.getByTestId("phone-reference")
				.getByText(REFERENCE)
				.waitFor();
			expect(refused).toEqual([]);
		} finally {
			pi.restore();
			await close();
		}
	},
	90_000,
);

browserTest(
	"a TikTok or Instagram card on screen has its picture: one the Mac holds at once, another when the Mac has fetched it",
	async () => {
		const pi = fakePi();
		const tmp = mkdtempSync("/tmp/fishcut-phone-pictures.");
		let close = async () => {};
		try {
			const address =
				"https://p16-common-sign.tiktokcdn.com/obj/fixture.jpg?x-sig=one";
			const tool = fakeYtDlp(tmp);
			tool.perLink(
				{
					[reel(2)]: {
						err: "ERROR: HTTP Error 429: Too Many Requests",
						code: 1,
					},
				},
				{ out: address },
			);
			const pictures = fakePictureServer({ [address]: { body: PNG } });
			let answer = () => {};
			const answered = new Promise<void>((done) => {
				answer = done;
			});
			const setup = await remoteSetup({
				discovery: search(),
				thumbnailFetch: {
					program: tool.program,
					// the picture server keeps the Mac waiting until the test has seen a card that waits
					fetch: async (...request) => {
						await answered;
						return pictures.fetch(...request);
					},
					gapMs: 40,
					pauseAfter: 1,
				},
			});
			close = setup.close;
			const service = setup.daemon.referenceDiscovery;
			// more cards than the screen shows
			for (let n = 0; n < 16; n++)
				service.import({
					url: `https://www.tiktok.com/@fixture_account/video/${7_000_000_000_000_000_000n + BigInt(n)}`,
					title: `지어낸 틱톡 ${n}`,
				});
			const cover = join(tmp, "cover.png");
			writeFileSync(cover, PNG);
			const held = service.import({
				url: reel(1),
				title: "지어낸 릴스",
				thumbnail: cover,
			}).id;

			const { phone, page, sheet, card, find, refused } =
				await onReferences(setup);
			const asked: string[] = [];
			const outside: string[] = [];
			phone.on("request", (r) => {
				const { hostname, pathname } = new URL(r.url());
				if (hostname !== REMOTE_NAME) outside.push(r.url());
				if (pathname === "/api/discover/thumbnails")
					asked.push(...r.postDataJSON().ids);
			});
			const drawn = (where: Locator) =>
				until(
					async () =>
						(
							await where
								.getByTestId("candidate-picture")
								.evaluateAll((all) =>
									all.map((img) => (img as HTMLImageElement).naturalWidth > 0),
								)
						).join() === "true",
					"a picture that is drawn",
					// it asks again every 3 seconds, and a request that was lost goes 3 seconds later
					20_000,
				);
			const none = (where: Locator) => where.getByText("미리보기 없음");
			const order = await page
				.locator("[data-candidate-id]")
				.evaluateAll((all) =>
					all.map((el) => el.getAttribute("data-candidate-id") ?? ""),
				);
			const first = order.find((id) => id !== held) ?? "";
			const last = order.findLast((id) => id !== held) ?? "";

			await card(held).scrollIntoViewIfNeeded();
			await drawn(card(held));
			// on its way a picture has its shape, and is not said to be missing
			await card(first).scrollIntoViewIfNeeded();
			await card(first).locator("span > span:empty").waitFor();
			expect(await none(card(first)).count()).toBe(0);
			answer();
			await drawn(card(first));
			// the Mac's own file; nothing was run for the picture it held
			expect(
				await card(first).getByTestId("candidate-picture").getAttribute("src"),
			).toMatch(
				/^\/api\/discover\/candidates\/.+\/thumbnail\?f=[0-9a-f]{32}\.png$/,
			);
			expect(tool.calls().map((call) => call.args.at(-1))).not.toContain(
				reel(1),
			);

			// a card that is not on screen has not asked; one whose request is lost asks again, and so does one whose file is
			expect(asked).not.toContain(last);
			let reads = 0;
			await phone.route(
				({ pathname }) => decodeURIComponent(pathname).includes(`/${last}/`),
				(route) => (reads++ === 0 ? route.abort() : route.fallback()),
			);
			await phone.context().setOffline(true);
			await card(last).scrollIntoViewIfNeeded();
			await until(async () => asked.includes(last), "the request that is lost");
			expect(await none(card(last)).count()).toBe(0);
			await phone.context().setOffline(false);
			await drawn(card(last));
			expect(reads).toBe(2);

			// a link that is brought asks from its sheet; the service refuses, and the page says so over the cards
			await find(reel(2));
			await sheet.getByRole("button", { name: "저장함" }).waitFor();
			await none(sheet).waitFor();
			await sheet.getByRole("button", { name: "닫기" }).tap();
			await page.getByText(/^Instagram 그림 받기를 .+까지 쉽니다/).waitFor();
			expect(await violations(phone, '[data-testid="projects-page"]')).toEqual(
				[],
			);
			expect(outside).toEqual([]);
			expect(refused).toEqual([]);
		} finally {
			pi.restore();
			await close();
			rmSync(tmp, { recursive: true, force: true });
		}
	},
	90_000,
);

browserTest(
	"a phone that may not use the AI 작업실 sees the page read only",
	async () => {
		let close = async () => {};
		try {
			const setup = await remoteSetup({ discovery: search() });
			close = setup.close;
			// the picture the Mac holds of a card is not for it either: the page neither asks nor is told
			const cover = join(setup.daemon.dataDir, "cover.png");
			writeFileSync(cover, PNG);
			setup.daemon.referenceDiscovery.import({
				url: reel(1),
				title: "지어낸 릴스",
				thumbnail: cover,
			});
			// without the proof of its device, as a request that did not come through Tailscale Serve's tailnet
			const context = await setup.browser.browser.newContext(PHONE);
			const refused: string[] = [];
			watchRefused(context, refused);
			const phone = await context.newPage();
			phone.setDefaultTimeout(15_000);
			const asked: string[] = [];
			phone.on("request", (r) => {
				if (r.url().includes("/thumbnail")) asked.push(r.url());
			});
			await phone.goto(`${setup.origin}/#/references`);
			await phone.getByTestId("discovery-read-only").waitFor();
			await phone.getByTestId("discovery-tab-found").tap();
			await phone.getByText("지어낸 릴스").waitFor();
			await phone.getByText("미리보기 없음").waitFor();
			// longer than a page gathers its cards before it asks
			await Bun.sleep(1000);
			expect(asked).toEqual([]);
			expect(
				await phone
					.getByRole("searchbox", { name: "검색어나 영상 링크" })
					.count(),
			).toBe(0);
			expect(refused).toEqual([]);
		} finally {
			await close();
		}
	},
	90_000,
);
