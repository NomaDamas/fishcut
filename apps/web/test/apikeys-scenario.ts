// The API key and API model scenario (#304) on a real daemon and a real headless Chromium. The daemon has a fake
// Typecast key in its environment, no ElevenLabs key, and a keychain service nothing uses; it can reach no real API
// (FISHCUT_API_FAKE_ONLY=1). No job is run here: this checks what the screen shows and refuses.
//   api-keys-settings: the settings button (and Cmd+,) on the start screen opens the settings screen over it (#1126, #2110):
//     the start screen stays mounted under it, the screen covers the whole window with no tabs, 설정 찾기 narrows its
//     section list; API 키 has a row for each registered service (Typecast and OpenRouter) and offers the rest in 키 등록's
//     menu (ElevenLabs, #2589); the page never holds a key value; 돌아가기 and Escape close it (a click on its content does
//     not), the browser's back too, and focus returns to the gear
//   settings-over-editor: in the editor (after api-model-choice) Cmd+, opens the same screen over the editor, which
//     stays mounted with its project; keys pressed in Settings do not reach the editor; Escape closes it
//   api-key-connect: in a browser tab the dialogs of 키 등록, 바꾸기 and 지우기 show the CLI command and the port refuses key
//     changes (socket_only); a key saved over the socket is checked at once, exactly one free call (연결됨; 확인 실패 for a
//     wrong key), 연결 확인 in the row's menu re-checks, a removed key loses its row; Escape closes a menu or a dialog, not
//     the settings; the daemon keeps keys in memory (FISHCUT_KEY_STORE=memory), never the user's keychain. The desktop
//     window path (preload -> main -> CLI stdin) is apps/desktop/test/desktop.e2e.test.ts
//   api-model-choice: in a new letterbox project the narration model list offers the Typecast model as an API
//     (paid) choice that can be picked and asks for a service voice id, and shows the ElevenLabs model disabled
//     with the NAME of the key it lacks; the default model stays the local one; an API voice holds 시험 듣기 and
//     the narration until the 유료 생성 1회 확인 (#1623), a local one asks for none
// Judgements read the daemon's answers and the page. apikeys.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import catalog from "../../../packages/core/providers/api-keys.json";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { SETTINGS_SECTIONS } from "../src/shared/lib/settings-nav.ts";
import { SHORTCUTS } from "../src/shared/lib/shortcuts.ts";
import {
	addTextButton,
	createProject,
	openStep,
	pickVoice,
	seekToFrame,
	settledScreen,
	snapshot,
} from "./edit-helpers.ts";

export interface ApiKeysScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
	/** Key values the daemon runs with; none may appear on the page. */
	secrets: readonly string[];
	/** A value the fake GIPHY check accepts, and one it rejects (typed into the page). */
	goodKey: string;
	wrongKey: string;
	/** How many calls the fake GIPHY check has received so far (no key value: a count). */
	checkCalls(): number;
}

export async function runApiKeysScenario(
	o: ApiKeysScenarioOptions,
): Promise<ScenarioReport> {
	return runScenario({
		name: "apikeys",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "api-keys-settings",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("projects-page").waitFor();
					// the gear opens the settings screen over the start screen; its own section list is on the left
					await page.getByTestId("app-settings").click();
					const view = page.getByTestId("settings-view");
					await view.waitFor();
					assert.match(page.url(), /#\/\?settings=appearance$/);
					assert.equal(await view.getAttribute("aria-modal"), null);
					assert.equal(
						await page.getByRole("dialog", { name: "설정" }).count(),
						0,
						"Settings is a screen, not a dialog",
					);
					assert.equal(
						await page.getByTestId("projects-page").count(),
						1,
						"the start screen stays mounted under the settings screen",
					);
					assert.equal(
						await page.getByTestId("projects-page").isVisible(),
						false,
						"the settings screen covers the whole window, the start screen's sidebar included",
					);
					assert.equal(
						await page
							.locator(
								".workspace-shell > :not(.workspace-work-pane, .workspace-settings-pane), .settings-view [role='tab']",
							)
							.count(),
						0,
						"there is no tab strip: the shell holds the two panes only, and the screen has no tabs",
					);
					await page.getByTestId("theme-select").waitFor();
					assert.equal(
						await page
							.getByTestId("settings-back")
							.evaluate((el) => el === document.activeElement),
						true,
						"opening the settings screen focuses 돌아가기",
					);
					await page.getByTestId("settings-section-appearance").focus();
					await page.keyboard.press("ArrowDown");
					await page.waitForFunction(
						() =>
							location.hash.endsWith("settings=shortcuts") &&
							document
								.querySelector('[data-testid="settings-section-shortcuts"]')
								?.getAttribute("aria-current") === "true",
					);
					assert.equal(
						await page
							.getByTestId("settings-section-shortcuts")
							.getAttribute("aria-current"),
						"true",
						"ArrowDown selects the next desktop section",
					);
					assert.equal(
						await page
							.getByTestId("settings-section-shortcuts")
							.evaluate((el) => el === document.activeElement),
						true,
						"ArrowDown moves desktop focus with the selection",
					);
					await page.keyboard.press("ArrowUp");
					assert.match(page.url(), /settings=appearance$/);
					// 설정 찾기 leaves the sections that hold the word, their names or what is in them (#2589)
					const find = page.getByTestId("settings-find");
					const listed = () =>
						page
							.locator(".settings-nav [data-section]")
							.evaluateAll((els) =>
								els.map((el) => el.getAttribute("data-section")),
							);
					await find.fill("유튜브");
					assert.deepEqual(await listed(), ["publishing"]);
					await find.press("Enter");
					assert.match(page.url(), /settings=publishing$/);
					assert.equal(
						await page
							.getByTestId("settings-section-publishing")
							.evaluate((el) => el === document.activeElement),
						true,
						"Enter opens the first section found and goes to it",
					);
					await find.fill("없는 말");
					await page.getByText("맞는 설정이 없습니다").waitFor();
					assert.deepEqual(await listed(), []);
					await find.fill("");
					assert.deepEqual(
						await listed(),
						SETTINGS_SECTIONS.map((s) => s.id),
					);
					await page.getByTestId("settings-section-appearance").click();
					const picker = page.getByTestId("settings-section-picker");
					for (const width of [320, 390]) {
						await page.setViewportSize({ width, height: 844 });
						assert.equal(await picker.isVisible(), true);
						assert.equal(
							await picker.locator("option").count(),
							SETTINGS_SECTIONS.length,
						);
						const checkWidth = async (section: string) => {
							const content = page.getByTestId("settings-content");
							assert.equal(
								await view.evaluate((el) => el.scrollWidth <= el.clientWidth),
								true,
								`${width}px ${section} screen has no horizontal pan`,
							);
							assert.equal(
								await content.evaluate(
									(el) => el.scrollWidth <= el.clientWidth + 1,
								),
								true,
								`${width}px ${section} content fits its column`,
							);
						};
						for (const { id: section } of SETTINGS_SECTIONS) {
							await picker.selectOption(section);
							assert.match(page.url(), new RegExp(`settings=${section}$`));
							// 2bcd96ad2: switching sections in Settings leaves the underlying start view mounted.
							assert.equal(await page.getByTestId("projects-page").count(), 1);
							assert.equal(
								await view.evaluate((el) => el.matches(":modal")),
								false,
							);
							await checkWidth(section);
						}
					}
					await page.setViewportSize({ width: 1600, height: 1000 });
					assert.equal(await picker.isVisible(), false);
					assert.equal(
						await page.getByTestId("settings-section-appearance").isVisible(),
						true,
					);
					await page.setViewportSize({ width: 390, height: 844 });
					await page.getByTestId("settings-back").click();
					await view.waitFor({ state: "detached" });
					assert.equal(
						await page
							.getByTestId("app-settings")
							.evaluate((el) => el === document.activeElement),
						true,
						"closing returns focus to the opener on mobile",
					);
					await page.getByTestId("app-settings").click();
					await view.waitFor();
					assert.equal(
						await page
							.getByTestId("settings-back")
							.evaluate((el) => el === document.activeElement),
						true,
						"the settings screen focuses 돌아가기 on mobile too",
					);
					await page.getByTestId("settings-back").click();
					await view.waitFor({ state: "detached" });
					await page.setViewportSize({ width: 1600, height: 1000 });
					await page.getByTestId("app-settings").click();
					await view.waitFor();
					assert.equal(
						await page
							.getByTestId("settings-back")
							.evaluate((el) => el === document.activeElement),
						true,
						"reopening on desktop focuses 돌아가기",
					);
					await page.getByTestId("settings-section-keys").click();
					await page.getByTestId("api-keys").waitFor();
					assert.match(page.url(), /#\/\?settings=keys$/);
					const row = (name: string) => page.getByTestId(`api-key-${name}`);
					await row("TYPECAST_API_KEY").waitFor();
					assert.equal(
						await row("TYPECAST_API_KEY").getAttribute("data-present"),
						"true",
					);
					assert.equal(
						await row("OPENROUTER_API_KEY").getAttribute("data-present"),
						"true",
					);
					assert.equal(
						await row("ELEVENLABS_API_KEY").count(),
						0,
						"a service with no key is not a row",
					);
					assert.match(
						(await row("TYPECAST_API_KEY").textContent()) ?? "",
						/환경 변수/,
					);
					// a row says what the key is for in plain words; its NAME is under 자세히, the app secrets are under 게시
					const list = page.getByTestId("api-keys");
					await page.getByTestId("api-keys-add").click();
					const menu = page.getByRole("menu", { name: "키를 등록할 서비스" });
					await menu.waitFor();
					const names = async (
						root: typeof list,
						css: string,
						prefix: string,
					) =>
						(
							await root
								.locator(css)
								.evaluateAll((els) =>
									els.map((el) => el.getAttribute("data-testid") ?? ""),
								)
						).map((id) => id.slice(prefix.length));
					const missing = await names(menu, "[role=menuitem]", "menu-item-");
					assert.ok(missing.includes("ELEVENLABS_API_KEY"));
					// 1d5392617: every service key listed in the registry is there exactly once, as a row or in the menu.
					const expectedKeys = Object.entries(catalog)
						.filter(([, spec]) => spec.check.kind !== "sign_in")
						.map(([name]) => name)
						.sort();
					assert.deepEqual(
						[
							...(await names(list, "[data-present=true]", "api-key-")),
							...missing,
						].sort(),
						expectedKeys,
					);
					const visible = `${await list.innerText()}\n${await menu.innerText()}`;
					await page.keyboard.press("Escape");
					await menu.waitFor({ state: "detached" });
					assert.equal(
						await page
							.getByTestId("api-keys-add")
							.evaluate((el) => el === document.activeElement),
						true,
						"Escape closes the menu, not the settings, and the focus is back on 키 등록",
					);
					assert.doesNotMatch(
						visible,
						/[A-Z_]{8,}/,
						"a key NAME is shown in the normal view",
					);
					assert.doesNotMatch(
						visible,
						/\bv[12]\b|`/,
						"a version word or command is shown",
					);
					for (const hidden of [
						"FISHCUT_YOUTUBE_CLIENT_SECRET",
						"FISHCUT_INSTAGRAM_APP_SECRET",
						"FISHCUT_TIKTOK_CLIENT_SECRET",
						"YOUTUBE_API_KEY",
					])
						assert.equal(
							await row(hidden).count(),
							0,
							`${hidden} is listed with the API keys`,
						);
					// the old public-data key (YOUTUBE_API_KEY) stays out; reference discovery's own key YOUTUBE_DATA_API_KEY is a
					// service key the person enters (decided 2026-11-15, docs/decisions.md)
					assert.doesNotMatch(visible, /앱 비밀/);
					assert.match(
						await row("TYPECAST_API_KEY").innerText(),
						/나레이션 만들기\(유료\)/,
					);
					await page.getByTestId("api-key-TYPECAST_API_KEY-menu").click();
					await page.getByTestId("menu-item-replace").click();
					await page
						.getByTestId("api-key-TYPECAST_API_KEY-more-toggle")
						.click();
					assert.match(
						await page.getByTestId("api-key-TYPECAST_API_KEY-more").innerText(),
						/TYPECAST_API_KEY/,
					);
					const html = await page.content();
					for (const s of o.secrets)
						assert.ok(!html.includes(s), "the page holds a key value");
					await page.keyboard.press("Escape");
					await page
						.getByTestId("api-key-TYPECAST_API_KEY-dialog")
						.waitFor({ state: "detached" });
					assert.equal(await view.count(), 1, "Escape closes the dialog only");
					// 돌아가기 is the screen's first stop for a keyboard user, then 설정 찾기, then the section list
					await page.getByTestId("settings-back").focus();
					await page.keyboard.press("Tab");
					assert.equal(
						await find.evaluate((el) => el === document.activeElement),
						true,
						"Tab from 돌아가기 reaches 설정 찾기",
					);
					await page.keyboard.press("Tab");
					assert.equal(
						await page
							.locator('[data-testid^="settings-section-"]:visible')
							.first()
							.evaluate((el) => el === document.activeElement),
						true,
						"Tab from 설정 찾기 reaches the section list",
					);
					await row("TYPECAST_API_KEY").waitFor();
					// 돌아가기 returns to the start screen as it was, focus on the gear
					await page.getByTestId("settings-back").click();
					await view.waitFor({ state: "detached" });
					assert.doesNotMatch(page.url(), /settings/);
					assert.equal(
						await page
							.getByTestId("app-settings")
							.evaluate((el) => el === document.activeElement),
						true,
						"focus returns to the gear",
					);
					// Cmd+, opens it again (on the section it showed last), from the keyboard; Escape closes it
					await page.keyboard.press("Meta+,");
					await view.waitFor();
					assert.match(page.url(), /#\/\?settings=keys$/);
					await page.keyboard.press("Escape");
					await view.waitFor({ state: "detached" });
					// a second Cmd+, with the screen open leaves it as it is: one screen, never a second
					await page.getByTestId("app-settings").click();
					await view.waitFor();
					await page
						.getByTestId("settings-content")
						.click({ position: { x: 4, y: 4 } });
					assert.equal(
						await view.count(),
						1,
						"clicking content closed Settings",
					);
					await page.keyboard.press("Meta+,");
					assert.equal(await view.count(), 1);
					await page.getByTestId("settings-back").click();
					await view.waitFor({ state: "detached" });
					// the browser's back closes it too; the old page address opens it over the start screen
					await page.getByTestId("app-settings").click();
					await view.waitFor();
					await page.goBack();
					await view.waitFor({ state: "detached" });
					await page.evaluate(() => {
						location.hash = "#/settings/publishing";
					});
					await page.getByTestId("publishing").waitFor();
					await page.keyboard.press("Escape");
					await view.waitFor({ state: "detached" });
					await page.getByTestId("projects-page").waitFor();
					assert.doesNotMatch(page.url(), /settings/);
					return "opening the settings screen covers the whole window with no tabs and focuses 돌아가기; sidebar arrows select a section, and all sections fit on the compact picker at 320px and 390px; the sidebar returns at 1600px and focus returns to the gear on close; API keys show presence without values; the old settings deep link still opens";
				},
			},
			{
				id: "api-key-connect",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("projects-page").waitFor();
					await page.getByTestId("app-settings").click();
					await page.getByTestId("settings-section-keys").click();
					const name = "GIPHY_API_KEY";
					const row = page.getByTestId(`api-key-${name}`);
					const badge = page.getByTestId(`api-key-${name}-badge`);
					const dialog = page.getByTestId(`api-key-${name}-dialog`);
					const command = page.getByTestId(`api-key-${name}-command`);
					/** 키 등록, then the service in its menu. */
					const register = async () => {
						await page.getByTestId("api-keys-add").click();
						await page.getByTestId(`menu-item-${name}`).click();
						await dialog.waitFor();
					};
					/** One item of the row's `…` menu. */
					const pick = async (item: "check" | "replace" | "remove") => {
						await page.getByTestId(`api-key-${name}-menu`).click();
						await page.getByTestId(`menu-item-${item}`).click();
					};
					const sock = (method: string, value?: string) =>
						o.daemon.socketJson(`/api/keys/${name}`, {
							method,
							headers: { "content-type": "application/json" },
							...(value === undefined
								? {}
								: { body: JSON.stringify({ value }) }),
						});
					/** 다시 읽기, after the person ran the command: the dialog goes once the daemon has what it asked for. */
					const refresh = async () => {
						await page.getByTestId(`api-key-${name}-refresh`).click();
						await dialog.waitFor({ state: "detached" });
					};
					// a plain browser tab cannot change a key: 등록 shows the CLI command, there is no value field
					await register();
					assert.equal(await row.count(), 0, "no row before there is a key");
					assert.equal(
						await command.textContent(),
						`pbpaste | ./fishcut keys set ${name}`,
					);
					assert.equal(
						await page.getByTestId(`api-key-${name}-input`).count(),
						0,
						"no field takes a key in a browser tab",
					);
					// and the daemon refuses the change on its port even with the token (a replayed cookie must not swap keys)
					await assert.rejects(
						o.daemon.json(`/api/keys/${name}`, {
							method: "PUT",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ value: o.goodKey }),
						}),
						/403/,
					);
					await assert.rejects(
						o.daemon.json(`/api/keys/${name}`, { method: "DELETE" }),
						/403/,
					);
					// 다시 읽기 before the command ran says that nothing changed, and the dialog stays
					await page.getByTestId(`api-key-${name}-refresh`).click();
					await dialog.getByRole("status").waitFor();
					// the person runs the command: the CLI saves over the socket
					const before = o.checkCalls();
					await sock("PUT", o.goodKey);
					await refresh();
					// registering checks the key at once (one free call, no click): the row already says 연결됨
					await until(
						async () => (await badge.textContent()) === "연결됨",
						"the badge says 연결됨 right after registering",
					);
					assert.equal(
						o.checkCalls() - before,
						1,
						"registering runs exactly one check",
					);
					assert.match(
						(await page.getByTestId(`api-key-${name}-source`).textContent()) ??
							"",
						/키체인/,
					);
					// the manual 연결 확인 stays for a re-check: one more free call
					await pick("check");
					await until(
						async () => o.checkCalls() - before === 2,
						"the re-check call",
					);
					await until(
						async () => (await badge.textContent()) === "연결됨",
						"the badge says 연결됨 after the re-check",
					);
					assert.equal(await row.getAttribute("data-state"), "connected");
					await ctx.shot("settings-api-keys-connected.png");
					// a wrong key: 확인 실패, and why on a line of its own
					await pick("replace");
					assert.equal(
						await command.textContent(),
						`pbpaste | ./fishcut keys set ${name}`,
					);
					await sock("PUT", o.wrongKey);
					await refresh();
					await until(
						async () => (await badge.textContent()) === "확인 실패",
						"the badge says 확인 실패",
					);
					assert.equal(
						await page.getByTestId(`api-key-${name}-failure`).textContent(),
						"키가 맞지 않음",
					);
					// Typecast's list call is a free check (measured 2026-11-15): its menu has 연결 확인; the app cannot take a
					// key out of the environment, so there is no 지우기
					await page.getByTestId("api-key-TYPECAST_API_KEY-menu").click();
					const menu = page.getByRole("menu");
					assert.deepEqual(
						(await menu.getByRole("menuitem").allInnerTexts()).map((s) =>
							s.trim(),
						),
						["연결 확인", "바꾸기"],
					);
					await page.keyboard.press("Escape");
					await menu.waitFor({ state: "detached" });
					// 지우기 shows the remove command; the person runs it, and the row goes
					await pick("remove");
					assert.equal(
						await command.textContent(),
						`./fishcut keys remove ${name}`,
					);
					await sock("DELETE");
					await refresh();
					await row.waitFor({ state: "detached" });
					// the page never held a value
					const html = await page.content();
					for (const s of [...o.secrets, o.goodKey, o.wrongKey])
						assert.ok(!html.includes(s), "the page holds a key value");
					await page.getByTestId("settings-back").click();
					await page
						.getByTestId("settings-view")
						.waitFor({ state: "detached" });
					await page.getByTestId("projects-page").waitFor();
					// a daemon of fishcut.app names `fishcut` and the app menu that makes it (#2351): the page spells from that
					await page.route("**/health", async (route) => {
						const res = await route.fetch();
						const body = (await res.json()) as Record<string, unknown>;
						await route.fulfill({
							response: res,
							json: {
								...body,
								cli: { name: "fishcut", menu: "터미널 명령 설치…" },
							},
						});
					});
					await page.reload();
					await page.getByTestId("projects-page").waitFor();
					await page.getByTestId("app-settings").click();
					await page.getByTestId("settings-section-keys").click();
					await register();
					await until(
						async () =>
							(await command.textContent()) ===
							`pbpaste | fishcut keys set ${name}`,
						"fishcut.app's daemon names `fishcut`",
					);
					assert.match(
						await page.getByTestId(`api-key-${name}-command-box`).innerText(),
						/앱 메뉴 「터미널 명령 설치…」/,
					);
					await page.unroute("**/health");
					await page.keyboard.press("Escape");
					await dialog.waitFor({ state: "detached" });
					await page.getByTestId("settings-back").click();
					await page
						.getByTestId("settings-view")
						.waitFor({ state: "detached" });
					await page.getByTestId("projects-page").waitFor();
					return "browser tab: the dialogs of 키 등록, 바꾸기 and 지우기 show the CLI command (no value field); PUT and DELETE on the port are 403; a key saved over the socket gets a row that reads 연결됨 (키체인), 연결 확인 in its menu checks again, a wrong key shows 확인 실패: 키가 맞지 않음, a removed key loses its row; an environment key has no 지우기; no value on the page";
				},
			},
			{
				id: "api-model-choice",
				async run(ctx) {
					// a saved preset of a model whose provider has no key (ElevenLabs): the voice list is blocked for it
					const keyless = "my.keyless";
					await ctx.daemon.json("/api/voice-presets", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							id: keyless,
							label: "키 없는 목소리",
							language: "ko",
							model: "elevenlabs-multilingual-v2",
							voice: "Rachel",
						}),
					});
					await createProject(ctx, "letterbox");
					const { page } = ctx;
					// a script first, so there is a line to hear (#1623); the narration step opens from its head (#1736)
					await page
						.getByTestId("script-text")
						.fill("첫 줄입니다\n둘째 줄입니다");
					await page.getByTestId("script-save").click();
					// the saved script finishes its step: it folds, so its save button is gone with it
					await until(
						async () =>
							(await page
								.getByTestId("step-script")
								.getAttribute("data-done")) === "1",
						"the saved script",
					);
					await openStep(page, "narration");
					await page.locator("[data-testid=voice-settings] > summary").click();
					const model = page.getByTestId("tts-model");
					await until(
						async () => (await model.locator("option").count()) > 3,
						"the model list with the API models",
					);
					const options = await model.locator("option").evaluateAll((os) =>
						os.map((x) => ({
							value: (x as HTMLOptionElement).value,
							text: x.textContent ?? "",
							disabled: (x as HTMLOptionElement).disabled,
						})),
					);
					const by = (v: string) => options.find((x) => x.value === v);
					assert.equal(
						by("")?.text.startsWith("기본:"),
						true,
						"the default stays",
					);
					assert.match(
						by("")?.text ?? "",
						/Supertonic|Qwen/,
						"the default is a local model",
					);
					assert.deepEqual(
						{
							disabled: by("typecast-ssfm-v31")?.disabled,
							api: /API, 유료/.test(by("typecast-ssfm-v31")?.text ?? ""),
						},
						{ disabled: false, api: true },
					);
					assert.equal(by("elevenlabs-multilingual-v2")?.disabled, true);
					// no key: the option says so without the key's name (#1735), and the 키 없음 줄 of the provider sits under
					// the list with the button to the API 키 section; the key's name is nowhere in the settings
					assert.match(
						by("elevenlabs-multilingual-v2")?.text ?? "",
						/\[API, 유료\] - 키 없음$/,
					);
					const missing = page.getByTestId("voice-key-missing-elevenlabs");
					await missing.waitFor();
					assert.equal(
						await missing.textContent(),
						"ElevenLabs 키 없음API 키 연결",
					);
					assert.equal(
						await page.getByTestId("voice-key-missing-typecast").count(),
						0,
						"Typecast has its key",
					);
					assert.ok(
						!/_API_KEY/.test(
							(await page.getByTestId("voice-settings").textContent()) ?? "",
						),
						"a key name is shown in the voice settings",
					);
					for (const s of o.secrets)
						assert.ok(
							!options.some((x) => x.text.includes(s)),
							"an option holds a key value",
						);
					const paid = page.getByTestId("narration-paid");
					const sample = page.getByTestId("voice-sample");
					// a local voice is not a paid call: no confirmation to give, 시험 듣기 is ready
					assert.equal(
						await paid.count(),
						0,
						"no confirmation for a local voice",
					);
					assert.equal(await sample.isDisabled(), false);
					await model.selectOption("typecast-ssfm-v31");
					assert.equal(
						await page.getByTestId("tts-voice").evaluate((el) => el.tagName),
						"SELECT",
					);
					// an API voice is a paid call: the narration and the sample wait for the 유료 생성 1회 확인
					await paid.waitFor();
					assert.equal(await paid.isChecked(), false);
					assert.equal(await sample.getAttribute("data-api"), "1");
					assert.equal(
						await sample.isDisabled(),
						true,
						"no sample before the confirmation",
					);
					assert.equal(
						await page.getByTestId("narration-run").isDisabled(),
						true,
						"no narration before the confirmation",
					);
					await paid.check();
					assert.equal(await sample.isDisabled(), false);
					// the confirmation is for the voice it was given for
					await model.selectOption("");
					await until(
						async () => (await paid.count()) === 0,
						"the local model",
					);
					await model.selectOption("typecast-ssfm-v31");
					await paid.waitFor();
					assert.equal(await paid.isChecked(), false, "a new voice asks again");
					assert.equal(await sample.isDisabled(), true);
					await model.selectOption("");
					// the preset of the model without a key: 목록 다시 확인 asks the service again, and its answer names the
					// key (ELEVENLABS_API_KEY is not set): neither that sentence nor the name reaches the screen (#1735)
					await pickVoice(page, keyless);
					await page.getByTestId("voice-key-missing-elevenlabs").waitFor();
					// the step itself says so too, for a person who has not opened the settings
					assert.match(
						await page.getByTestId("narration-key-missing").innerText(),
						/키 없음\s*API 키 연결$/,
					);
					assert.equal(
						await page.getByTestId("narration-run").isDisabled(),
						true,
						"no narration without the key",
					);
					await page
						.getByRole("button", { name: "목록 다시 확인", exact: true })
						.click();
					await page.waitForTimeout(800);
					const settings =
						(await page.getByTestId("voice-settings").textContent()) ?? "";
					assert.ok(
						!/_API_KEY|is not set|목소리 목록을 확인하지 못했습니다/.test(
							settings,
						),
						"the answer for a missing key reaches the screen",
					);
					await pickVoice(page, "");
					return "the model list offers Typecast as an API (paid) choice, shows ElevenLabs disabled with 키 없음 (no key name) and its 키 없음 줄, keeps the local default; picking Typecast keeps a named voice selector while unavailable metadata is shown explicitly; a local voice asks for no paid confirmation, an API voice holds 시험 듣기 and the narration until 유료 생성 1회 확인 and asks again for the next voice";
				},
			},
			{
				id: "settings-over-editor",
				async run(ctx) {
					const { page } = ctx;
					// the editor of api-model-choice's project is open
					const editor = page.getByTestId("editor");
					await editor.waitFor();
					const id = await editor.getAttribute("data-project-id");
					const before = page.url();
					// Keep local editor state across tab switches.
					await editor.evaluate((el) => {
						(el as HTMLElement & { __kept?: boolean }).__kept = true;
					});
					const view = page.getByTestId("settings-view");
					// the document and its history, and what only the screen holds (the timeline's mode, 자동 스냅): a key
					// that reached the editor changes one of them
					const state = async () => {
						const r = await snapshot(o.daemon, encodeURIComponent(id ?? ""));
						const mode = await page
							.getByTestId("timeline")
							.getAttribute("data-mode");
						const snap = await page
							.getByTestId("snap-toggle")
							.getAttribute("aria-pressed");
						return `${r.hash} ${r.project.revision} ${r.project.undo.length} ${mode} ${snap}`;
					};
					// a 글자 segment under the playhead, so that ⇧⌘B pressed outside Settings would cut it
					const first = await snapshot(o.daemon, encodeURIComponent(id ?? ""));
					await addTextButton(page);
					await settledScreen(page, o.daemon, encodeURIComponent(id ?? ""));
					await seekToFrame(page, 3, first.doc.canvas.fps);
					const stateBefore = await state();
					const open = await snapshot(o.daemon, encodeURIComponent(id ?? ""));
					assert.ok(
						open.project.can_undo,
						"the project has an edit an undo would take back",
					);
					// the edit keys below prove nothing unless pressing them outside Settings would change this project
					const playhead = Number(
						await page.getByTestId("playhead").getAttribute("data-time-us"),
					);
					const mainTrack = open.doc.tracks.find((t) => t.main !== undefined);
					assert.ok(
						mainTrack && !mainTrack.locked,
						`P needs an unlocked main track to change (tracks: ${open.doc.tracks.map((t) => `${t.id}${t.main ? " main" : ""}`).join(", ")})`,
					);
					assert.ok(
						open.doc.tracks.some(
							(t) =>
								!t.locked &&
								t.segments.some(
									(x) =>
										x.at_us < playhead && playhead < x.at_us + x.duration_us,
								),
						),
						`⇧⌘B needs a segment under the playhead (${playhead} µs)`,
					);
					await page.keyboard.press("Meta+,");
					await view.waitFor();
					assert.equal(
						page.url(),
						`${before}?settings=appearance`,
						"the new editor window opens its own settings screen at its address",
					);
					assert.equal(await editor.count(), 1, "the editor stays mounted");
					assert.equal(await editor.isVisible(), false);
					// keys pressed in Settings are for Settings: Space, Backspace, Cmd+Z do nothing to the project
					await page.getByTestId("settings-section-shortcuts").click();
					await page.getByTestId("settings-shortcuts").waitFor();
					const shown = await page
						.getByTestId("settings-shortcuts")
						.locator(".setting-row")
						.evaluateAll((rows) =>
							rows.map((row) => ({
								does: row.querySelector(".setting-name")?.textContent,
								keys: Array.from(
									row.querySelectorAll("kbd"),
									(key) => key.textContent,
								),
							})),
						);
					assert.deepEqual(
						shown,
						SHORTCUTS.map(({ does, keys }) => ({ does, keys })),
					);
					for (const k of [
						"Space",
						"Backspace",
						"Meta+z",
						"s",
						"p",
						"Shift+Meta+b",
						"a",
						"b",
						"n",
					])
						await page.keyboard.press(k);
					assert.equal(await state(), stateBefore, "a key reached the editor");
					// the editor's gear is the same entry point; Escape closes and the editor is the same element
					await page.keyboard.press("Escape");
					await view.waitFor({ state: "detached" });
					assert.equal(page.url(), before);
					assert.equal(
						await editor.evaluate(
							(el) =>
								(el as HTMLElement & { __kept?: boolean }).__kept === true,
						),
						true,
						"the editor was remounted",
					);
					await page.getByTestId("app-settings").click();
					await view.waitFor();
					await page.getByTestId("settings-back").click();
					await view.waitFor({ state: "detached" });
					await ctx.shot("settings-over-editor-closed.png");
					return "Cmd+, and the editor's gear open the settings screen over the editor (address = the editor's + ?settings=<section>); the editor stays mounted and is the same element after Escape; Space, Backspace, Cmd+Z, S, P, ⇧⌘B, A, B and N pressed in Settings leave the project's document, its history, the timeline's mode and 자동 스냅 as they were (a main track and a text under the playhead make P and ⇧⌘B able to change them, B alone would turn 분할 모드 on and N alone would turn 자동 스냅 off)";
				},
			},
		],
	});
}
