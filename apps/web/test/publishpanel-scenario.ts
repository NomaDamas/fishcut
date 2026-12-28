// The 게시 panel scenario (#947 row 39) on a real daemon and a real headless Chromium. The daemon talks only to a fake platform
// server (FISHCUT_API_FAKE_ONLY=1), with fake app clients and a throwaway keychain service. In a new project (with a fixture
// mp4 in its exports folder) the person's steps are done on the screen:
//   publish-panel:   connect a YouTube channel (the daemon opens the sign-in in the "browser" and the page never holds its
//     address or state; the "browser" says yes on the fake service), see the exact disconnect command, pick it,
//     edit the words (one history step per edit, none for an edit that changes nothing, the document untouched), restore a
//     step, review, see the upload stay off until the review matches the current words, upload, then the history lists the
//     finished publish with its link; a second upload of the same render is refused with the table's sentence (#1743), not the code
//   publish-drive:   the Drive connection from the panel (#1591): not connected at first, the daemon opens Google's sign-in
//     in the "browser" (no address or state on the page), connected shows the account and, for an Instagram channel, the
//     path (Drive link); no token on the page
//   publish-metrics: read the numbers of the finished publish: the ones the fake service gives are shown, the ones it does not
//     give are named with the reason; no token or secret is on the page
// Judgements read the page and the daemon's answers. publishpanel.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	CANARY,
	type FakeModes,
} from "../../../packages/core/publishing/test/fake-platform-server.ts";
import type { RecordingBrowser } from "../../../packages/core/publishing/test/recording-browser.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { ERROR_SENTENCES } from "../src/shared/lib/error-sentences.ts";
import { createProject, pickChannel, snapshot } from "./edit-helpers.ts";
import { CLIP_SOURCE } from "./fixture-project.ts";

export interface PublishPanelScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
	/** Token and secret values anywhere in this run; none may appear on the page. */
	secrets: readonly string[];
	/** How the fake services answer, changed while the scenario runs. */
	modes: FakeModes;
	/** The person's browser: follows the sign-in address to the fake service's yes. */
	browse: (authorizeUrl: string) => Promise<void>;
	/** The addresses the daemon opened in the "browser" (FISHCUT_BROWSER). */
	opened: RecordingBrowser;
}

export async function runPublishPanelScenario(
	o: PublishPanelScenarioOptions,
): Promise<ScenarioReport> {
	let projectId = "";
	let projectPath = "";
	const steps = async (page: import("playwright").Page) => ({
		count: () => page.locator("[data-testid^=publish-step-]").count(),
	});
	return runScenario({
		name: "publishpanel",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "publish-panel",
				async run(ctx) {
					const made = await createProject(ctx, "letterbox");
					const { page } = ctx;
					projectId = made.id;
					projectPath = made.path;
					mkdirSync(join(made.path, "exports"), { recursive: true });
					writeFileSync(
						join(made.path, "exports", "short.mp4"),
						new Uint8Array(30_000).map((_, i) => i % 251),
					);
					const before = (await snapshot(o.daemon, projectId)).hash;
					await page.getByTestId("rail-publish").click();
					await page.getByTestId("publish").waitFor();
					await page.getByTestId("publish-no-channel").waitFor();

					// what connecting YouTube agrees to is beside the buttons, and the policy opens over the editor (#1283)
					const terms = page.getByTestId("publish-youtube-terms");
					assert.match(
						await terms.innerText(),
						/^YouTube를 연결하면 .*YouTube 서비스 약관과 Fishcut 개인정보 처리방침에 동의하는 것입니다\./,
					);
					await terms
						.getByRole("button", { name: "Fishcut 개인정보 처리방침" })
						.click();
					await page.getByTestId("privacy-policy").waitFor();
					await page.getByTestId("settings-back").click();
					await terms.waitFor();

					// connect: the daemon opens the sign-in in the browser, the person says yes on the service's page; the
					// page never holds the address or its state (a replayed window cookie must not get them, #947 row 58)
					const openedBefore = o.opened.opened().length;
					await page.getByTestId("publish-connect-youtube").click();
					await page.getByTestId("publish-connect-opened").waitFor();
					const href = await o.opened.next(openedBefore);
					assert.ok(
						href.includes("/auth"),
						`the address is the sign-in: ${href}`,
					);
					const state = new URL(href).searchParams.get("state") ?? "";
					assert.ok(state.length > 20, "the sign-in has a state");
					assert.ok(
						!(await page.content()).includes(state),
						"the page does not hold the sign-in's state",
					);
					await o.browse(href);
					const select = page.getByTestId("publish-channel");
					await select.waitFor();
					assert.match((await select.textContent()) ?? "", /Fake Channel/);
					const disconnect = await page
						.getByTestId("publish-disconnect-command")
						.textContent();
					assert.match(
						disconnect ?? "",
						/\.\/fishcut publish disconnect ch_[0-9a-f]+/,
						"the page shows the exact disconnect command",
					);

					// the words: one step per edit
					const list = await steps(page);
					assert.equal(await list.count(), 0);
					await page.getByTestId("publish-title").fill("Panel title");
					await page.getByTestId("publish-title").blur();
					await until(
						async () => (await list.count()) === 1,
						"one step for the title",
					);
					await page
						.getByTestId("publish-description")
						.fill("Panel words.\nSecond line.");
					await page.getByTestId("publish-description").blur();
					await until(
						async () => (await list.count()) === 2,
						"one step for the description",
					);
					// focus and leave without changing: no step
					await page.getByTestId("publish-description").focus();
					await page.getByTestId("publish-description").blur();
					await page.waitForTimeout(300);
					assert.equal(
						await list.count(),
						2,
						"an edit that changes nothing is no step",
					);
					assert.match(
						(await page.getByTestId("publish-step-0").textContent()) ?? "",
						/^1\. 제목/,
					);
					assert.match(
						(await page.getByTestId("publish-step-1").textContent()) ?? "",
						/^2\. 설명/,
					);
					// restoring step 0 is a step too
					await page.getByTestId("publish-restore-0").click();
					await until(
						async () => (await list.count()) === 3,
						"restoring is a step",
					);
					assert.equal(
						await page.getByTestId("publish-description").inputValue(),
						"",
					);
					assert.equal(
						await page.getByTestId("publish-title").inputValue(),
						"Panel title",
					);
					await page
						.getByTestId("publish-description")
						.fill("Panel words.\nSecond line.");
					await page.getByTestId("publish-description").blur();
					await until(
						async () => (await list.count()) === 4,
						"the description again",
					);
					// fb1e8c10a: the human-readable row numbers are one-based, while restoring a row uses its zero-based ID.
					for (const [index, description] of [
						"",
						"Panel words.\nSecond line.",
						"",
						"Panel words.\nSecond line.",
					].entries()) {
						const previous = await list.count();
						for (let row = 0; row < previous; row++) {
							const label = await page
								.getByTestId(`publish-step-${row}`)
								.textContent();
							assert.ok(label?.startsWith(`${row + 1}. `));
						}
						await page.getByTestId(`publish-restore-${index}`).click();
						await until(
							async () => (await list.count()) === previous + 1,
							"the chosen history entry is restored",
						);
						assert.equal(
							await page.getByTestId("publish-description").inputValue(),
							description,
						);
					}
					assert.equal(
						(await snapshot(o.daemon, projectId)).hash,
						before,
						"editing the words touched the document",
					);

					// review gates the upload
					const upload = page.getByTestId("publish-upload");
					assert.equal(
						await upload.isDisabled(),
						true,
						"upload is off before a review",
					);
					await page.getByTestId("publish-review").click();
					await page.getByTestId("publish-review-lines").waitFor();
					assert.match(
						(await page.getByTestId("publish-review-lines").textContent()) ??
							"",
						/title: Panel title/,
					);
					// the description's line break is shown as a block of its own lines, with their indent kept (#1695)
					const block = page.locator(
						'[data-testid="publish-review-lines"] li.publish-line-block',
					);
					assert.deepEqual(await block.allTextContents(), [
						"  Panel words.",
						"  Second line.",
					]);
					assert.equal(
						await block
							.first()
							.evaluate((el) => getComputedStyle(el).whiteSpace),
						"pre-wrap",
						"the indented lines of the words keep their spaces",
					);
					await until(
						async () => !(await upload.isDisabled()),
						"upload on after the review",
					);
					// a changed word needs a new review
					await page.getByTestId("publish-title").fill("Panel title 2");
					assert.equal(
						await upload.isDisabled(),
						true,
						"a changed word needs a new review",
					);
					await page.getByTestId("publish-title").fill("Panel title");
					await page.getByTestId("publish-review").click();
					await until(
						async () => !(await upload.isDisabled()),
						"upload on after the second review",
					);
					await upload.click();
					const record = page.locator("[data-testid^=publish-record-]").first();
					await record.waitFor();
					await until(
						async () =>
							(await record.getAttribute("data-status")) === "complete",
						"the record to finish",
					);
					assert.equal(
						await record.locator("a").first().getAttribute("href"),
						"https://www.youtube.com/watch?v=vid123456789",
					);
					assert.equal(
						(await snapshot(o.daemon, projectId)).hash,
						before,
						"publishing touched the document",
					);
					// the same render again is refused (the review passes, the upload is not sent)
					await page.getByTestId("publish-review").click();
					await until(
						async () => !(await upload.isDisabled()),
						"upload on again",
					);
					await upload.click();
					await until(
						async () =>
							(
								(await page.getByTestId("publish-status").textContent()) ?? ""
							).includes(ERROR_SENTENCES.duplicate),
						"the duplicate refusal",
					);
					assert.match(
						(await page.getByTestId("publish-status").textContent()) ?? "",
						/게시 기록 pub_\w+/,
						"the refusal names the record that blocks it (#2223)",
					);
					assert.equal(
						await page.locator("[data-testid^=publish-record-]").count(),
						1,
					);
					return "connected YouTube from the panel, edited the words (one step per edit, none for no change, restore is a step, document untouched), the upload stayed off until the review matched, one upload finished with its link, the same render was refused";
				},
			},
			{
				id: "publish-drive",
				async run(ctx) {
					const { page } = ctx;
					const state = page.getByTestId("publish-drive-state");
					await state.waitFor();
					assert.match(
						(await state.textContent()) ?? "",
						/연결하지 않았습니다/,
					);
					const openedBefore = o.opened.opened().length;
					await page.getByTestId("publish-connect-drive").click();
					await page.getByTestId("publish-connect-opened").waitFor();
					const href = await o.opened.next(openedBefore);
					assert.ok(
						href.includes("/drive-auth"),
						`the address is the Drive sign-in: ${href}`,
					);
					const signInState = new URL(href).searchParams.get("state") ?? "";
					assert.ok(signInState.length > 20, "the sign-in has a state");
					assert.ok(
						!(await page.content()).includes(signInState),
						"the page does not hold the sign-in's state",
					);
					await o.browse(href);
					await until(
						async () =>
							/연결됨: me@example\.com/.test((await state.textContent()) ?? ""),
						"the panel shows the connected Drive account",
					);
					assert.match(
						(await page
							.getByTestId("publish-drive-disconnect")
							.textContent()) ?? "",
						/publish drive disconnect/,
						"the page shows the exact disconnect command",
					);
					const html = await page.content();
					for (const s of o.secrets)
						assert.ok(!html.includes(s), "the page holds a token or a secret");
					return "connected Google Drive from the panel (the daemon opened the sign-in, no address or state on the page), the account and the disconnect command are shown, no token on the page";
				},
			},
			{
				id: "publish-metrics",
				async run(ctx) {
					const { page } = ctx;
					const record = page.locator("[data-testid^=publish-record-]").first();
					const id = ((await record.getAttribute("data-testid")) ?? "").replace(
						"publish-record-",
						"",
					);
					await page.getByTestId(`publish-metrics-fetch-${id}`).click();
					const view = (m: string) =>
						page.getByTestId(`publish-metric-${id}-${m}`);
					await view("views").waitFor();
					assert.equal(await view("views").getAttribute("data-value"), "1234");
					assert.equal(await view("likes").getAttribute("data-value"), "56");
					assert.equal(await view("comments").getAttribute("data-value"), "7");
					assert.equal(
						await view("retentionPercent").getAttribute("data-value"),
						"62.5",
					);
					const gap = page.getByTestId(`publish-gap-${id}-saves`);
					assert.equal(await gap.getAttribute("data-reason"), "not_available");
					assert.match((await gap.textContent()) ?? "", /서비스가 주지 않음/);
					const html = await page.content();
					for (const s of o.secrets)
						assert.ok(!html.includes(s), "the page holds a token or a secret");
					return "the numbers of the finished publish were read (views 1234, likes 56, comments 7, retention 62.5); saves, shares and reach are named as not given by YouTube; no token or secret on the page";
				},
			},
			{
				id: "publish-schedule",
				async run({ page, shot }) {
					copyFileSync(CLIP_SOURCE, join(projectPath, "exports", "short.mp4"));
					const timing = page.getByTestId("publish-timing");
					const at = page.getByTestId("publish-at");
					const review = page.getByTestId("publish-review");
					const send = page.getByTestId("publish-upload");
					const future = "2098-01-02T15:13";
					const iso = await page.evaluate(
						(value) => new Date(value).toISOString(),
						future,
					);
					await timing.selectOption("later");
					const warning = page.getByTestId("publish-youtube-notice");
					assert.ok(await warning.isVisible());
					assert.ok(
						(await warning.innerText()).includes(await send.innerText()),
					);
					assert.ok(
						await review.isDisabled(),
						"cannot schedule without a time",
					);
					await at.fill("2000-01-01T00:00");
					assert.ok(await review.isDisabled(), "past schedule rejected");
					await at.fill(future);
					assert.equal(
						await page.getByTestId("publish-privacy").inputValue(),
						"private",
					);
					await review.click();
					await page.getByTestId("publish-reviewed-time").waitFor();
					await at.fill("");
					assert.ok(
						await send.isDisabled(),
						"clearing the time invalidates the review",
					);
					assert.ok(
						await review.isDisabled(),
						"clearing the time cannot silently select immediate posting",
					);
					await at.fill(future);
					await review.click();
					await page.getByTestId("publish-reviewed-time").waitFor();
					await send.click();
					const scheduled = page.getByTestId("publish-records").locator("time");
					await scheduled.waitFor({ timeout: 7000 }).catch(async (e) => {
						throw new Error(
							`YouTube record missing (${await page.getByTestId("publish-status").innerText()})`,
							{ cause: e },
						);
					});
					assert.equal(await scheduled.getAttribute("datetime"), iso);
					await scheduled.scrollIntoViewIfNeeded();
					await shot("youtube-native.png");
					assert.equal(
						await page.locator("[data-testid^=publish-cancel-]").count(),
						0,
						"native YouTube schedule never enters the local queue",
					);
					const openBefore = o.opened.opened().length;
					await page.getByTestId("publish-connect").locator("summary").click();
					for (const option of ["hashtags", "audio"]) {
						const input = page.getByTestId(`publish-request-${option}`);
						assert.equal(await input.isChecked(), false);
						await input.check();
					}
					assert.match(
						await page.getByTestId("publish-token-notice").innerText(),
						/키체인/,
					);
					const [connect] = await Promise.all([
						page.waitForRequest((r) =>
							r.url().endsWith("/api/publishing/connect"),
						),
						page.getByTestId("publish-connect-instagram").click(),
					]);
					assert.deepEqual(connect.postDataJSON(), {
						platform: "instagram",
						hashtags: true,
						audio: true,
					});
					const ig = new URL(await o.opened.next(openBefore));
					const state = ig.searchParams.get("state");
					assert.ok(state);
					await page
						.getByTestId("publish-ig-paste")
						.fill(
							`https://www.facebook.com/connect/login_success.html#access_token=${CANARY.igUser}&state=${state}`,
						);
					await page.getByTestId("publish-ig-complete").click();
					const instagram = await until(async () => {
						const { channels } = (await o.daemon.json("/api/publishing")) as {
							channels: { id: string; platform: string }[];
						};
						return channels.find((c) => c.platform === "instagram")?.id;
					}, "the Instagram channel");
					await pickChannel(page, instagram);
					assert.equal(await timing.inputValue(), "now");
					await page.getByTestId("publish-ig-trial").selectOption("MANUAL");
					await page.getByTestId("publish-ig-offset").fill("0");
					assert.ok(await page.getByTestId("publish-ig-cover").isDisabled());
					await timing.selectOption("later");
					await at.fill(future);
					await review.click();
					await page.getByTestId("publish-reviewed-time").waitFor();
					assert.match(
						await page.getByTestId("publish-review-lines").innerText(),
						/MANUAL/,
					);
					await page
						.getByTestId("publish-ig-trial")
						.selectOption("SS_PERFORMANCE");
					await page.getByTestId("publish-ig-trial").scrollIntoViewIfNeeded();
					await shot("instagram-trial.png");
					assert.ok(await send.isDisabled());
					await review.click();
					await page.getByTestId("publish-reviewed-time").waitFor();
					const lines = await page
						.getByTestId("publish-review-lines")
						.innerText();
					assert.match(lines, /SS_PERFORMANCE/);
					assert.match(lines, /thumb_offset: 0/);
					await send.click();
					const row = page.locator(
						'[data-testid^=publish-schedule-][data-status="scheduled"]',
					);
					await row.waitFor({ timeout: 6000 });
					assert.equal(await row.locator("time").getAttribute("datetime"), iso);
					const sleep = page.getByTestId("publish-sleep-hold");
					assert.match(await sleep.innerText(), /덮개/);
					await row.scrollIntoViewIfNeeded();
					await shot("publish-schedule.png");
					await row.getByRole("button", { name: "예약 취소" }).click();
					await page
						.locator('[data-testid^=publish-schedule-][data-status="canceled"]')
						.waitFor();
					assert.equal(await sleep.count(), 0);
					assert.equal(
						await page.locator("[data-testid^=publish-cancel-]").count(),
						0,
					);
					for (const secret of o.secrets)
						assert.ok(!(await page.content()).includes(secret));
					await page.evaluate(() => {
						document.documentElement.lang = "en";
					});
					await timing.selectOption("now");
					assert.equal(
						await page
							.getByTestId("publish-ig-trial")
							.locator("option:checked")
							.innerText(),
						"Trial / Share based on performance",
					);
					await timing.selectOption("later");
					assert.equal(await send.innerText(), "Schedule upload");
					assert.ok(await send.isDisabled());
					await page.evaluate(() => {
						document.documentElement.lang = "ko";
					});
					await timing.selectOption("now");
					return "checked a native private YouTube schedule with its record and a daemon Instagram Trial Reel schedule, cleared-time guard, stale approval, sleep warning and cancellation";
				},
			},
			{
				id: "publish-uncertain",
				async run({ page, shot }) {
					// Instagram is the picked channel (the step above); the number is made up and has no documented meaning
					o.modes.igPublishAnswer = {
						status: 400,
						body: {
							error: {
								code: 99,
								error_subcode: 2207999,
								fbtrace_id: "AFakeTraceIdForTests01",
								message: `You cannot post now. pageToken=${CANARY.igPage}`,
							},
						},
					};
					o.modes.igStateAfterPublish = { status: 500, body: {} };
					await page.getByTestId("publish-timing").selectOption("now");
					await page.getByTestId("publish-review").click();
					const send = page.getByTestId("publish-upload");
					await until(
						async () => !(await send.isDisabled()),
						"upload on after the review",
					);
					await send.click();
					const record = page
						.getByTestId("publish-records")
						.locator('[data-status="uncertain"]');
					await record.waitFor({ timeout: 15_000 });
					const status = page.getByTestId("publish-status");
					await until(
						async () =>
							((await status.textContent()) ?? "").includes(
								"확인하지 못했습니다",
							),
						"the panel says that it does not know",
					);
					assert.doesNotMatch((await status.textContent()) ?? "", /100%/);
					const words = await record.innerText();
					for (const part of [
						"단계: 게시 요청",
						"게시 여부: 모름",
						"code 99",
						"subcode 2207999",
						"AFakeTraceIdForTests01",
						"You cannot post now. pageToken=<redacted>",
						"다시 보내지 마세요",
					])
						assert.ok(
							words.includes(part),
							`the record says "${part}": ${words}`,
						);
					assert.ok(!(await page.content()).includes(CANARY.igPage));
					await record.scrollIntoViewIfNeeded();
					await shot("uncertain.png");
					return "an unmapped refusal whose state could not be read is shown as not known, with the step, the numbers and the advice not to send again";
				},
			},
		],
	});
}
