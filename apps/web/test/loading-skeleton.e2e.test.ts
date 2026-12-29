// The waiting states (#2619) on a real daemon and headless Chromium. The page's read is held open, so the skeleton
// (glossary 스켈레톤) is there to look at, and then let through:
//   - 지표: the skeleton in the place of the numbers, the graph and the table; the content takes its place; a read that
//     fails leaves the error and no skeleton
//   - 설정 > 모델과 연결: the skeleton of the provider list and the loading icon of the model line, both moving, and both
//     still with the system's 움직임 줄이기 or the page's own `data-motion`
//   - 홈: 이어서 만들기 keeps its place with cards of the real size, so nothing below moves when the list arrives (#2726)
//   - the editor whose event stream is refused: the error and no skeleton (#2726)
//   - 레퍼런스 찾기: the skeleton of the cards, and while its reads fail it does not say there is nothing (#2726)
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
} from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";

setDefaultTimeout(120_000);

const tmp = mkdtempSync(join(tmpdir(), "loading-ui."));
let web = "";
beforeAll(async () => {
	web = await buildWeb(join(tmp, "dist"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Holds every answer to `url` until the returned function is called; `status` then answers in the daemon's place. */
async function hold(page: Page, url: RegExp) {
	let open!: (status: number | undefined) => void;
	const gate = new Promise<number | undefined>((resolve) => {
		open = resolve;
	});
	await page.route(url, async (route) => {
		const status = await gate;
		if (status === undefined) return route.continue();
		return route.fulfill({
			status,
			contentType: "application/json",
			body: JSON.stringify({ error: { code: "test", message: "시험 오류" } }),
		});
	});
	return (status?: number) => open(status);
}

const style = (element: Locator, name: string): Promise<string> =>
	element.evaluate(
		(el, property) => getComputedStyle(el).getPropertyValue(property),
		name,
	);

async function session(width: number) {
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	const browser = await openBrowser({
		outDir: join(tmp, "shots"),
		viewport: { width, height: 800 },
	});
	await browser.page.goto(`${await daemon.launchUrl()}#/library`);
	await browser.page.getByTestId("nav-videos").waitFor();
	/** A new project, as a program makes one; returns its id. */
	const make = async (name: string) =>
		(
			(await daemon.json("/api/projects/open", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ create: true, name }),
			})) as { project: { id: string } }
		).project.id;
	return {
		...browser,
		daemon,
		make,
		async done() {
			await browser.close();
			await daemon.stop();
		},
	};
}

describe("waiting for a read", () => {
	browserTest(
		"지표 shows the shape of the page until the read is answered, and no shape after a failed one",
		async () => {
			const { page, errors, done } = await session(1000);
			try {
				const answer = await hold(page, /\/api\/publishing\/metrics(\?.*)?$/);
				await page.getByTestId("nav-metrics").click();
				const skeleton = page.getByTestId("skeleton");
				// a screen reader gets the words only; the shapes come in after a short wait
				const status = page
					.getByRole("status")
					.filter({ hasText: "지표를 불러오는 중" });
				await status.waitFor();
				expect(await status.ariaSnapshot()).toBe(
					"- status: 지표를 불러오는 중...",
				);
				const shapes = skeleton.locator('[aria-hidden="true"]').first();
				await shapes.waitFor();
				expect(await style(shapes, "animation-delay")).toBe("0.2s");
				expect((await skeleton.boundingBox())?.height).toBeGreaterThan(300);
				// the period needs no data and stands while the numbers are read; it goes once there is no channel (#2657)
				const period = page.getByTestId("metrics-range");
				expect(await period.isVisible()).toBe(true);
				expect(await page.getByTestId("metrics-sync-all").isDisabled()).toBe(
					true,
				);

				answer();
				await page.getByText("연결된 채널이 없습니다.").waitFor();
				expect(await skeleton.count()).toBe(0);
				expect(await period.count()).toBe(0);
				expect(errors).toEqual([]);

				await page.unrouteAll({ behavior: "wait" });
				const fail = await hold(page, /\/api\/publishing\/metrics(\?.*)?$/);
				await page.reload();
				await skeleton.waitFor();
				fail(500);
				await page
					.getByRole("alert")
					.filter({ hasText: "지표를 불러오지 못했습니다" })
					.waitFor();
				expect(await skeleton.count()).toBe(0);
				expect(await period.count()).toBe(0);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"with less motion asked for, the skeleton and the loading icon stand still and stay visible",
		async () => {
			const { page, errors, done } = await session(390);
			try {
				const providers = await hold(page, /\/api\/providers$/);
				const models = await hold(page, /\/api\/agent\/models$/);
				const services = await hold(page, /\/api\/agent\/providers$/);
				await page.evaluate(() => {
					location.hash = "#/library?settings=providers";
				});
				const skeleton = page
					.getByTestId("skeleton")
					.filter({ hasText: "목록 읽는 중" });
				// a shape that pulses, not the row round it
				const bone = skeleton
					.locator('[aria-hidden="true"] :not(:has(*))')
					.first();
				const spinner = page
					.getByRole("status")
					.filter({ hasText: "모델을 읽는 중" })
					.locator("svg");
				const connected = page
					.getByTestId("skeleton")
					.filter({ hasText: "연결을 읽는 중" });
				await bone.waitFor();
				await spinner.waitFor();
				await connected.waitFor();
				const shapes = skeleton.locator('[aria-hidden="true"]').first();
				// the fade that brings the shapes in, their pulse and the icon's turn
				const moving = async () => [
					await style(shapes, "animation-duration"),
					await style(bone, "animation-duration"),
					await style(spinner, "animation-duration"),
				];
				const full = ["0.16s", "0.9s", "0.8s"];
				const still = ["0s", "0s", "0s"];
				expect(await moving()).toEqual(full);

				// the system's setting
				await page.emulateMedia({ reducedMotion: "reduce" });
				expect(await moving()).toEqual(still);
				await bone.waitFor({ state: "visible" });
				expect(await bone.evaluate((el) => el.getAnimations().length)).toBe(0);

				// the page's own switch
				await page.emulateMedia({ reducedMotion: "no-preference" });
				expect(await moving()).toEqual(full);
				await page.evaluate(() => {
					document.documentElement.dataset.motion = "reduced";
				});
				expect(await moving()).toEqual(still);
				await bone.waitFor({ state: "visible" });

				providers();
				models();
				services();
				await skeleton.waitFor({ state: "detached" });
				await connected.waitFor({ state: "detached" });
				expect(errors).toEqual([]);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"홈 keeps the place of 이어서 만들기 until the list is read, so what is under it does not move",
		async () => {
			const { page, errors, daemon, make, done } = await session(1360);
			try {
				const videos = [await make("아침 산책"), await make("고양이 카페")];
				const waiting = page.getByTestId("continue-wait");
				const row = page.getByTestId("continue-row");
				const under = async () =>
					(await page.locator("#cards-heading").boundingBox())?.y;
				/** Where the part under the row is while the list is held back, and once it is there. */
				const places = async () => {
					const answer = await hold(page, /\/api\/projects$/);
					await page.reload();
					await page.getByTestId("template-card").first().waitFor();
					await waiting
						.getByRole("heading", { name: "이어서 만들기" })
						.waitFor();
					await waiting.getByTestId("skeleton").waitFor();
					expect(await waiting.locator(".project-item").count()).toBe(4);
					await page.waitForTimeout(500);
					const before = await under();
					answer();
					await row.locator("[data-project-id]").first().waitFor();
					expect(await waiting.count()).toBe(0);
					await page.waitForTimeout(500);
					const after = await under();
					await page.unrouteAll({ behavior: "wait" });
					return [before, after] as const;
				};

				// no video has a frame: no card has a 틀 이름
				const [before, after] = await places();
				expect(after).toBe(before as number);

				// one is: its card has a line more
				await daemon.json(`/api/projects/${videos[0]}/apply`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						commands: [{ type: "frame.apply", params: { frame: "letterbox" } }],
					}),
				});
				const [framedBefore, framedAfter] = await places();
				expect(framedAfter).toBe(framedBefore as number);
				expect(framedBefore).toBe(before as number);
				expect(errors).toEqual([]);

				const fail = await hold(page, /\/api\/projects$/);
				await page.reload();
				await waiting.waitFor();
				fail(500);
				await page.getByTestId("list-error").waitFor();
				expect(await waiting.count()).toBe(0);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"an editor that cannot reach the daemon says so and shows no skeleton",
		async () => {
			const { page, make, done } = await session(1360);
			try {
				const id = await make("끊긴 영상");
				// a window's events come over a WebSocket, else as a stream beside reads of the project
				// (shared/api/window-events.ts): all are refused before the first `hello`
				const project = new RegExp(`/api/projects/${id}(/events)?$`);
				await page.routeWebSocket(project, (socket) => socket.close());
				await page.route(project, (route) =>
					route.fulfill({ status: 500, body: "" }),
				);
				await page.evaluate((hash) => {
					location.hash = hash;
				}, `#/p/${id}`);
				await page.reload();
				await page.getByText("데몬과의 연결이 끊겼습니다").first().waitFor();
				expect(await page.getByTestId("skeleton").count()).toBe(0);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"레퍼런스 찾기 shows the shape of the cards while it reads, and does not say there is nothing before it has read",
		async () => {
			const { page, done } = await session(1360);
			try {
				const answer = await hold(page, /\/api\/discover\/browse\?/);
				await page.getByTestId("nav-references").click();
				const screen = page.getByTestId("references-page");
				const skeleton = screen.getByTestId("skeleton");
				await screen
					.getByRole("status")
					.filter({ hasText: "둘러보기 목록 불러오는 중" })
					.waitFor();
				expect(await screen.getByTestId("browse-empty").count()).toBe(0);
				answer();
				await screen.getByTestId("browse-empty").waitFor();
				expect(await skeleton.count()).toBe(0);

				await page.unrouteAll({ behavior: "wait" });
				await page.route(/\/api\/discover\//, (route) =>
					route.fulfill({
						status: 500,
						contentType: "application/json",
						body: JSON.stringify({
							error: { code: "test", message: "시험 오류" },
						}),
					}),
				);
				await page.reload();
				await screen.getByTestId("browse-error").waitFor();
				expect(await screen.getByTestId("browse-empty").count()).toBe(0);
				await page.getByTestId("references-shelf").click();
				await screen.getByRole("alert").first().waitFor();
				expect(await screen.getByTestId("shelf-empty").count()).toBe(0);
				await page.getByTestId("references-browse").click();
				await page.getByTestId("group-follow").click();
				await screen.getByRole("alert").first().waitFor();
				expect(await screen.getByTestId("references-no-account").count()).toBe(
					0,
				);

				// the page reads again by itself, every 15 s, and then the lists are empty for real
				await page.unrouteAll({ behavior: "wait" });
				await screen
					.getByTestId("references-no-account")
					.waitFor({ timeout: 30_000 });
				await page.getByTestId("group-all").click();
				await screen.getByTestId("browse-empty").waitFor();
				await page.getByTestId("references-shelf").click();
				await screen.getByTestId("shelf-empty").waitFor();
			} finally {
				await done();
			}
		},
	);
});
