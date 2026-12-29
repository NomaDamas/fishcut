// What 지표 keeps while the reader is on it (#2655): the screen already read when a later read fails, the sync row and
// its button where they were pressed, and the focus on a sideways button of the table at its end. A real daemon serves
// the page; the read model and the sync state are invented answers (metrics-fixture.ts).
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
import type { Locator, Page, Route } from "playwright";
import { buildPublishingMetricsRead } from "../../../packages/core/publishing/index.ts";
import { openBrowser } from "../../../scripts/proof/e2e/browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { metricsFixture, pictureSvg, syncFixture } from "./metrics-fixture.ts";
import { pickChannel } from "./metrics-picks.ts";

setDefaultTimeout(120_000);

const tmp = mkdtempSync(join(tmpdir(), "metrics-reread."));
let web = "";
beforeAll(async () => {
	web = await buildWeb(join(tmp, "dist"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A window on the 지표 page of a fresh daemon; `routes` answer before the page asks. */
async function session(routes: (page: Page) => Promise<unknown>) {
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	const browser = await openBrowser({
		outDir: join(tmp, "shots"),
		viewport: { width: 1200, height: 800 },
	});
	await browser.page.route("**/api/publishing/pictures/**", (route) =>
		route.fulfill({
			contentType: "image/svg+xml",
			body: pictureSvg(new URL(route.request().url()).pathname),
		}),
	);
	await routes(browser.page);
	await browser.page.goto(`${await daemon.launchUrl()}#/metrics`);
	return {
		...browser,
		async done() {
			await browser.close();
			await daemon.stop();
		},
	};
}

/** What a press on a channel's sync button answers: its list was read and nothing was new. */
const synced = (channelId: string) => ({
	ok: true,
	results: [
		{
			channelId,
			platform: "instagram",
			name: "Paper Studio",
			status: "synced",
			attemptedAt: new Date().toISOString(),
			listed: 20,
			added: 0,
			observed: 0,
			errors: [],
		},
	],
});

/** Whether the row comes before the top numbers on the page. */
const rowAbove = (row: Locator) =>
	row.evaluate((el) => {
		const numbers = document.querySelector('[data-testid="metrics-summary"]');
		return (
			!!numbers &&
			!!(el.compareDocumentPosition(numbers) & Node.DOCUMENT_POSITION_FOLLOWING)
		);
	});

/** A door a route waits at until the test opens it. */
function gate() {
	let open!: () => void;
	const shut = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { shut, open };
}

type Answer = Parameters<Route["fulfill"]>[0];

const refusal = (message: string): Answer => ({
	status: 500,
	json: { error: { code: "test", message } },
});

/** A press on ig-a whose list was not read: tried at `attemptedAt`, for `reason`. */
const notRead = (
	status: "failed" | "skipped",
	reason: string,
	attemptedAt = new Date().toISOString(),
) => {
	const [result] = synced("ig-a").results;
	return {
		ok: true,
		results: [
			{
				...result,
				status,
				attemptedAt,
				errors: status === "failed" ? [{ scope: "sync", reason }] : [],
				error: { code: reason, message: "" },
			},
		],
	};
};

/**
 * The page with ig-a chosen, whose row stands under the table. The test says what a read of the sync state and a press
 * answer, and holds a press's answer with `held`.
 */
async function onRow() {
	const model = metricsFixture();
	const stored = syncFixture();
	const sync = {
		read: { json: stored } as Answer,
		press: { json: synced("ig-a") } as Answer,
		held: Promise.resolve(),
	};
	const opened = await session(async (page) => {
		await page.route("**/api/publishing/metrics*", (route) =>
			route.fulfill({ json: model }),
		);
		await page.route("**/api/publishing/sync", async (route) => {
			if (route.request().method() !== "POST") return route.fulfill(sync.read);
			await sync.held;
			await route.fulfill(sync.press);
		});
	});
	const { page } = opened;
	page.setDefaultTimeout(10_000);
	await page.getByTestId("channel-analysis").waitFor();
	await pickChannel(page, "ig-a");
	const row = page.getByTestId("metrics-sync-ig-a");
	await row.getByText(/새 영상 0개/).waitFor();
	const button = page.getByTestId("metrics-sync-button-ig-a");
	const idle = () =>
		page
			.locator(
				'[data-testid="metrics-sync-button-ig-a"]:not([aria-disabled="true"])',
			)
			.waitFor();
	/** Presses the row's button and waits for the press to end. */
	const press = async () => {
		await button.click();
		await idle();
	};
	await button.scrollIntoViewIfNeeded();
	return { ...opened, stored, sync, row, button, idle, press };
}

/** `stored` after a read of ig-a at `attemptedAt` that did not reach the service. */
const failedAt = (
	stored: ReturnType<typeof syncFixture>,
	attemptedAt: string,
) => ({
	...stored,
	channels: stored.channels.map((channel) =>
		channel.channelId === "ig-a"
			? {
					...channel,
					attemptedAt,
					errors: [{ scope: "sync" as const, reason: "network" }],
				}
			: channel,
	),
});

/** One invented YouTube channel with a video for each of `ages`, in days. */
function posted(ages: readonly number[]) {
	const at = (days: number) =>
		new Date(Date.now() - days * 86_400_000).toISOString();
	const channel = {
		id: "yt-a",
		platform: "youtube" as const,
		name: "Harbor Clips",
		createdAt: at(400),
		connected: true,
	};
	return buildPublishingMetricsRead(
		[channel],
		ages.map((days) => ({
			id: `record-${days}`,
			channelId: channel.id,
			project: `/sample/${days}`,
			platform: channel.platform,
			filename: "sample.mp4",
			sha256: `${days}`,
			bytes: 1,
			title: `Sample ${days}`,
			privacy: "public" as const,
			postId: `post-${days}`,
			status: "complete" as const,
			approval: "sample",
			createdAt: at(days),
		})),
		{},
	);
}

describe("지표 keeps its place", () => {
	browserTest(
		"the period is chosen by the first answer with a video, and a later read does not change it",
		async () => {
			let ages: number[] = [];
			const { page, errors, done } = await session(async (page) => {
				await page.route("**/api/publishing/metrics*", (route) =>
					route.fulfill({ json: posted(ages) }),
				);
				await page.route("**/api/publishing/sync", (route) =>
					route.fulfill({
						json:
							route.request().method() === "POST"
								? synced("yt-a")
								: syncFixture(),
					}),
				);
			});
			try {
				const selected = (range: 7 | 28 | "all") =>
					page
						.getByTestId(`metrics-range-${range}`)
						.getAttribute("aria-selected");
				const sync = page.getByTestId("metrics-sync-all");
				/** Presses 동기화, whose end reads the metrics again, and waits for the views of `videos` videos. */
				const syncFor = async (videos: number) => {
					await sync.click();
					await page
						.getByTestId("metrics-counted")
						.filter({ hasText: `영상 ${videos}편` })
						.waitFor();
				};

				// no video yet: 전체, and nothing is decided
				await page.getByTestId("metrics-none").waitFor();
				expect(await selected("all")).toBe("true");
				// the first answer with a video decides
				ages = [10, 40];
				await syncFor(1);
				expect(await selected(28)).toBe("true");
				// a newer video would open on 7 days; the reader stays on 28
				ages = [1, 10, 40];
				await syncFor(2);
				expect(await selected(28)).toBe("true");
				expect(await selected(7)).toBe("false");
				expect(errors).toEqual([]);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"a failed read keeps what was read and its toolbar, and a button reads again",
		async () => {
			const model = metricsFixture();
			let fails = true;
			const { page, done } = await session(async (page) => {
				await page.route("**/api/publishing/metrics*", (route) =>
					fails
						? route.fulfill({
								status: 500,
								json: { error: { code: "test", message: "시험 오류" } },
							})
						: route.fulfill({ json: model }),
				);
				await page.route("**/api/publishing/sync", (route) =>
					route.fulfill({
						json:
							route.request().method() === "POST"
								? synced("ig-a")
								: syncFixture(),
					}),
				);
			});
			try {
				const failure = page
					.getByRole("alert")
					.filter({ hasText: "지표를 불러오지 못했습니다" });
				const again = failure.getByRole("button", { name: "다시 읽기" });
				const summary = page.getByTestId("metrics-summary");
				const period = page.getByTestId("metrics-range");
				const button = page.getByTestId("metrics-sync-all");

				// the first read: the line with its button, and nothing to choose yet
				await failure.waitFor();
				expect(await summary.count()).toBe(0);
				expect(await period.count()).toBe(0);
				fails = false;
				await again.click();
				await summary.waitFor();
				expect(await failure.count()).toBe(0);
				expect(await period.isVisible()).toBe(true);

				// a later read: the numbers and the toolbar stay under the one line
				fails = true;
				await button.click();
				await failure.waitFor();
				expect(await summary.isVisible()).toBe(true);
				expect(await period.isVisible()).toBe(true);
				expect(await button.isVisible()).toBe(true);
				fails = false;
				await again.click();
				await failure.waitFor({ state: "detached" });
				expect(await summary.isVisible()).toBe(true);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"a sync row pressed above the numbers stays there with the focus while its channel is chosen",
		async () => {
			const model = metricsFixture();
			let pressed = false;
			const { page, errors, done } = await session(async (page) => {
				await page.route("**/api/publishing/metrics*", (route) =>
					route.fulfill({ json: model }),
				);
				await page.route("**/api/publishing/sync", (route) => {
					if (route.request().method() === "POST") {
						pressed = true;
						return route.fulfill({ json: synced("ig-a") });
					}
					const state = syncFixture();
					return route.fulfill({
						json: {
							...state,
							channels: state.channels.map((channel) =>
								channel.channelId === "ig-a" && !pressed
									? {
											...channel,
											errors: [{ scope: "sync", reason: "network" }],
										}
									: channel,
							),
						},
					});
				});
			});
			try {
				const row = page.getByTestId("metrics-sync-ig-a");
				const button = page.getByTestId("metrics-sync-button-ig-a");
				/** Whether the channel's row comes before the top numbers on the page. */
				const above = () =>
					row.evaluate((el) => {
						const numbers = document.querySelector(
							'[data-testid="metrics-summary"]',
						);
						return (
							!!numbers &&
							!!(
								el.compareDocumentPosition(numbers) &
								Node.DOCUMENT_POSITION_FOLLOWING
							)
						);
					});

				await page.getByTestId("channel-analysis").waitFor();
				await pickChannel(page, "ig-a");
				await row.getByText(/서비스에 닿지 못함/).waitFor();
				expect(await above()).toBe(true);

				await button.click();
				await row.getByText(/서비스에 닿지 못함/).waitFor({
					state: "detached",
				});
				await page
					.locator(
						'[data-testid="metrics-sync-button-ig-a"]:not([aria-disabled="true"])',
					)
					.waitFor();
				expect(await above()).toBe(true);
				expect(
					await button.evaluate((el) => el === document.activeElement),
				).toBe(true);
				// the row says what was read; no other line is made for it
				expect(await row.getByRole("status").innerText()).toContain(
					"새 영상 0개",
				);
				expect(await page.getByTestId("metrics-sync-notice").count()).toBe(0);

				// another choice lets it go: back on the channel it stands under the table
				await pickChannel(page, "all");
				await pickChannel(page, "ig-a");
				await row.waitFor();
				expect(await above()).toBe(false);
				expect(errors).toEqual([]);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"a press on the row under the table that reads nothing leaves the row and its button where they are",
		async () => {
			const model = metricsFixture();
			// one state for the whole test: a channel's attempt time changes only when a sync reads it
			const began = Date.now();
			const stored = syncFixture(began);
			// what a press that reads nothing, or only a part, leaves in the state
			const left = {
				failed: { scope: "sync", reason: "network" },
				partial: { scope: "followers", reason: "scope_missing" },
			};
			let broken = [left.failed];
			let failures = 0;
			let answers: keyof typeof left | "skipped" | "refused" = "skipped";
			const { page, errors, done } = await session(async (page) => {
				await page.route("**/api/publishing/metrics*", (route) =>
					route.fulfill({ json: model }),
				);
				await page.route("**/api/publishing/sync", (route) => {
					if (route.request().method() !== "POST")
						return route.fulfill({
							json: {
								...stored,
								channels: stored.channels.map((channel) =>
									channel.channelId === "ig-a" && failures
										? {
												...channel,
												attemptedAt: new Date(began + failures).toISOString(),
												errors: broken,
											}
										: channel,
								),
							},
						});
					if (answers === "refused")
						return route.fulfill({
							status: 500,
							json: { error: { code: "test", message: "시험 거절" } },
						});
					const skipped = answers === "skipped";
					if (answers !== "skipped") {
						failures += 1;
						broken = [left[answers]];
					}
					const [result] = synced("ig-a").results;
					return route.fulfill({
						json: {
							ok: true,
							results: [
								{
									...result,
									status: answers,
									attemptedAt: new Date(began + failures).toISOString(),
									errors: skipped ? [] : broken,
									error: { code: skipped ? "busy" : "network", message: "" },
								},
							],
						},
					});
				});
			});
			try {
				const row = page.getByTestId("metrics-sync-ig-a");
				const button = page.getByTestId("metrics-sync-button-ig-a");
				const notice = page.getByTestId("metrics-sync-notice");
				const above = () =>
					row.evaluate((el) => {
						const numbers = document.querySelector(
							'[data-testid="metrics-summary"]',
						);
						return (
							!!numbers &&
							!!(
								el.compareDocumentPosition(numbers) &
								Node.DOCUMENT_POSITION_FOLLOWING
							)
						);
					});
				const open = async () => {
					await page.getByTestId("channel-analysis").waitFor();
					await pickChannel(page, "ig-a");
					await row.getByText(/새 영상 0개/).waitFor();
					expect(await above()).toBe(false);
				};
				/** Presses the row's button and expects the row to say `says` where it is. */
				const press = async (answer: typeof answers, says: RegExp) => {
					answers = answer;
					await button.scrollIntoViewIfNeeded();
					const at = await button.boundingBox();
					await button.click();
					await row.getByText(says).waitFor();
					await page
						.locator(
							'[data-testid="metrics-sync-button-ig-a"]:not([aria-disabled="true"])',
						)
						.waitFor();
					expect(await above()).toBe(false);
					expect(await button.boundingBox()).toEqual(at);
					expect(
						await button.evaluate((el) => el === document.activeElement),
					).toBe(true);
					expect(await notice.count()).toBe(0);
				};

				await open();
				await press("failed", /서비스에 닿지 못함/);
				// a skip and a refusal keep no reason in the state: the row says each, and nothing above the numbers does
				await press("skipped", /다른 작업이 채널을 쓰는 중/);
				await press("refused", /시험 거절/);
				expect(await page.getByText("시험 거절").count()).toBe(1);
				await press("failed", /서비스에 닿지 못함/);
				expect(await row.getByText("시험 거절").count()).toBe(0);
				// a part not read for a permission brings one more button beside the pressed one
				await press("partial", /팔로워 수: 권한 없음/);
				expect(
					await row.getByRole("button", { name: "게시 채널 설정" }).count(),
				).toBe(1);

				// a failure from elsewhere lifts it: the toolbar's button
				await page.getByTestId("metrics-sync-all").click();
				await notice.waitFor();
				expect(await above()).toBe(true);

				// another choice lets go of a row held by its own press
				failures = 0;
				await page.reload();
				await open();
				await press("failed", /서비스에 닿지 못함/);
				await pickChannel(page, "all");
				await pickChannel(page, "ig-a");
				await row.waitFor();
				expect(await above()).toBe(true);
				expect(errors.filter((e) => !e.includes("500"))).toEqual([]);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"a press answered after another channel was chosen is said above the numbers",
		async () => {
			const { page, button, sync, done } = await onRow();
			try {
				/** Presses the row's button and chooses every channel before the answer comes. */
				const pressAndLeave = async () => {
					const answer = gate();
					sync.held = answer.shut;
					await button.click();
					await pickChannel(page, "all");
					answer.open();
				};
				sync.press = refusal("시험 거절");
				await pressAndLeave();
				await page
					.getByRole("alert")
					.filter({ hasText: "시험 거절" })
					.waitFor();
				await pickChannel(page, "ig-a");
				sync.press = { json: notRead("skipped", "busy") };
				await pressAndLeave();
				await page
					.getByTestId("metrics-sync-notice")
					.filter({ hasText: "건너뜀 1개" })
					.waitFor();
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"a state read that fails while the row is pressed puts no line above the numbers",
		async () => {
			const { page, row, button, sync, stored, idle, done } = await onRow();
			try {
				const at = await button.boundingBox();
				const answer = gate();
				sync.held = answer.shut;
				sync.read = refusal("시험 상태 오류");
				const poll = page.waitForResponse(
					(response) =>
						response.url().endsWith("/api/publishing/sync") &&
						response.status() === 500,
				);
				await button.click();
				await poll;
				await page.evaluate(
					() =>
						new Promise((done) =>
							requestAnimationFrame(() => requestAnimationFrame(done)),
						),
				);
				expect(await button.boundingBox()).toEqual(at);
				sync.read = { json: stored };
				answer.open();
				await idle();
				expect(await page.getByText("시험 상태 오류").count()).toBe(0);
				expect(await rowAbove(row)).toBe(false);
				expect(await button.boundingBox()).toEqual(at);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"a state that cannot be read after a press leaves the row where it is",
		async () => {
			const { page, row, button, sync, stored, press, done } = await onRow();
			try {
				const at = await button.boundingBox();
				const triedAt = new Date().toISOString();
				sync.press = { json: notRead("failed", "network", triedAt) };
				sync.read = { json: failedAt(stored, triedAt) };
				await press();
				await row.getByText(/서비스에 닿지 못함/).waitFor();

				// the press is refused and the state is not read: the row says why, and stays
				sync.press = refusal("시험 거절");
				sync.read = refusal("시험 상태 오류");
				await press();
				await row.getByText("시험 거절").waitFor();
				expect(await rowAbove(row)).toBe(false);
				expect(await button.boundingBox()).toEqual(at);
				expect(await page.getByText("시험 상태 오류").count()).toBe(0);

				// only the state is not read: the row says that, until a read succeeds
				sync.press = { json: synced("ig-a") };
				await press();
				await row.getByText("시험 상태 오류").waitFor();
				expect(await rowAbove(row)).toBe(false);
				expect(await button.boundingBox()).toEqual(at);
				sync.read = { json: stored };
				await press();
				expect(await page.getByText("시험 상태 오류").count()).toBe(0);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"a reason the daemon could not store is said by the pressed row",
		async () => {
			const { row, button, sync, press, done } = await onRow();
			try {
				const at = await button.boundingBox();
				sync.press = { json: notRead("failed", "storage_unavailable") };
				await press();
				await row
					.getByText("채널 전체: 저장 파일을 읽거나 쓰지 못함")
					.waitFor();
				expect(await rowAbove(row)).toBe(false);
				expect(await button.boundingBox()).toEqual(at);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"the failure line and its button stay while the numbers are read again",
		async () => {
			const model = metricsFixture();
			let answer = refusal("시험 오류 하나");
			let held = Promise.resolve();
			const { page, done } = await session(async (page) => {
				await page.route("**/api/publishing/metrics*", async (route) => {
					await held;
					await route.fulfill(answer);
				});
				await page.route("**/api/publishing/sync", (route) =>
					route.fulfill({ json: syncFixture() }),
				);
			});
			try {
				page.setDefaultTimeout(10_000);
				const failure = page
					.getByRole("alert")
					.filter({ hasText: "지표를 불러오지 못했습니다" });
				const again = failure.getByRole("button", { name: "다시 읽기" });
				const focused = () =>
					again.evaluate((el) => el === document.activeElement);
				/** Presses 다시 읽기 by its key and looks at the line while the answer is on its way. */
				const readAgain = async (next: Answer, shown: string) => {
					const read = gate();
					held = read.shut;
					answer = next;
					await page.keyboard.press("Enter");
					await page
						.locator('.metrics-failed [aria-disabled="true"]')
						.waitFor();
					expect(await failure.innerText()).toContain(shown);
					expect(await page.getByTestId("skeleton").count()).toBe(0);
					expect(await focused()).toBe(true);
					read.open();
				};
				await failure.waitFor();
				await again.focus();
				await readAgain(refusal("시험 오류 둘"), "시험 오류 하나");
				await failure.filter({ hasText: "시험 오류 둘" }).waitFor();
				expect(await focused()).toBe(true);
				await readAgain({ json: model }, "시험 오류 둘");
				await page.getByTestId("metrics-summary").waitFor();
				expect(await failure.count()).toBe(0);
			} finally {
				await done();
			}
		},
	);

	browserTest("reading again reads the sync state too", async () => {
		const model = metricsFixture();
		let broken = true;
		const { page, done } = await session(async (page) => {
			await page.route("**/api/publishing/metrics*", (route) =>
				route.fulfill(broken ? refusal("시험 오류") : { json: model }),
			);
			await page.route("**/api/publishing/sync", (route) =>
				route.fulfill(
					broken ? refusal("시험 상태 오류") : { json: syncFixture() },
				),
			);
		});
		try {
			page.setDefaultTimeout(10_000);
			const again = page.getByRole("button", { name: "다시 읽기" });
			await again.waitFor();
			broken = false;
			await again.click();
			await page.getByTestId("channel-analysis").waitFor();
			await pickChannel(page, "ig-a");
			await page
				.getByTestId("metrics-sync-ig-a")
				.getByText(/새 영상 0개/)
				.waitFor();
			expect(await page.getByText("시험 상태 오류").count()).toBe(0);
		} finally {
			await done();
		}
	});

	browserTest(
		"another period moves no channel, and 채널 연결 is never alone on a line",
		async () => {
			const model = metricsFixture();
			const { page, errors, done } = await session(async (page) => {
				await page.route("**/api/publishing/metrics*", (route) =>
					route.fulfill({ json: model }),
				);
				await page.route("**/api/publishing/sync", (route) =>
					route.fulfill({ json: syncFixture() }),
				);
			});
			try {
				const buttons = page
					.getByTestId("metrics-channels")
					.getByRole("button");
				await buttons.first().waitFor();
				const places = () =>
					buttons.evaluateAll((all) =>
						all.map((button) => {
							const { x, y } = button.getBoundingClientRect();
							return { x, y };
						}),
					);
				const inPeriod = async (id: string) => {
					await page.getByTestId(`metrics-range-${id}`).click();
					return {
						places: await places(),
						said: await buttons.allInnerTexts(),
					};
				};
				const whole = await inPeriod("all");
				for (const id of ["7", "28", "90"])
					expect((await inPeriod(id)).places, id).toEqual(whole.places);
				// the numbers of the periods are not as long as each other
				const week = await inPeriod("7");
				expect(week.said.join("").length).toBeLessThan(
					whole.said.join("").length,
				);
				for (let width = 1440; width >= 900; width -= 20) {
					await page.setViewportSize({ width, height: 800 });
					const [channel, add] = (await places()).slice(-2);
					expect(add?.y, `${width}px`).toBe(channel?.y as number);
				}
				expect(errors).toEqual([]);
			} finally {
				await done();
			}
		},
	);

	browserTest(
		"a wide table's sideways button keeps the focus at the end, and its names are read whole",
		async () => {
			const model = metricsFixture();
			const { page, errors, done } = await session(async (page) => {
				await page.emulateMedia({ reducedMotion: "reduce" });
				await page.setViewportSize({ width: 900, height: 800 });
				await page.route("**/api/publishing/metrics*", (route) =>
					route.fulfill({ json: model }),
				);
				await page.route("**/api/publishing/sync", (route) =>
					route.fulfill({ json: syncFixture() }),
				);
			});
			try {
				const table = page.getByTestId("metrics-table");
				await table.waitFor();
				const name = table.locator("tbody th button").first();
				expect(await name.getAttribute("title")).toBe(await name.innerText());
				expect(
					await table
						.getByRole("img", { name: /^조회 [\d,]+에서 [\d,]+$/ })
						.count(),
				).toBeGreaterThan(0);

				const next = page.getByRole("button", { name: "다음 지표" });
				const atEnd = () => next.getAttribute("aria-disabled");
				await next.focus();
				for (let press = 0; press < 12 && !(await atEnd()); press++) {
					await page.keyboard.press("Enter");
					await page.evaluate(
						() => new Promise((done) => requestAnimationFrame(() => done(0))),
					);
				}
				expect(await atEnd()).toBe("true");
				expect(await next.evaluate((el) => el === document.activeElement)).toBe(
					true,
				);
				expect(
					await page
						.getByRole("button", { name: "앞의 지표" })
						.getAttribute("aria-disabled"),
				).toBeNull();
				expect(errors).toEqual([]);
			} finally {
				await done();
			}
		},
	);
});
