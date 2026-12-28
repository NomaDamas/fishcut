// The 글자 tool's advanced features on the screen (#1162) on a real daemon (no translation provider, the default) and
// a real headless Chromium. A blank 30 fps project.
//   setup: the project, and a text from the 기본 글자 card at 0 s (selected)
//   text-alignment: 정렬 is one row of six buttons (left, center, right, then top, middle, bottom); 오른쪽, 위, 아래,
//     세로 가운데 (stores no field) and 가운데 are one text.set_style entry each
//   text-effects: 상자 with a corner radius, 그림자 with a distance, 글자 발光 with a size, each one entry, then off
//     (its fields gone); a 글자 효과 card's click is a 카드 미리보기 (the 미리보기 draws the dry run, no entry, the
//     selected text untouched), its + puts a new text with that look at the playhead (one entry) and selects it
//   my-presets: "내 프리셋으로 저장" keeps the selected text's look in the daemon at once (no dialog, named after its
//     words, no entry); the 내 프리셋 category lists it; the card previews (Esc ends it), + adds a text with the look
//     at the playhead; × removes it; with the pointer away, Tab from the card stops on + and then × (#1683)
//   text-combos: a 글자 조합 card previews; + puts the combo's texts on new 글자 tracks at the playhead as one entry and
//     selects the first; the inspector's 글자 조합 sub-tab lists its 단락, and typing in the 2nd is one entry on it
//   bilingual-subtitles: 이중 언어 자막 is a language list with 없음 picked; picking 영어 with no translation model
//     says "번역 모델이 연결되지 않았습니다" and shows the agent's CLI lines; the agent's captions.add_translation then
//     shows on the timeline as a 자막 en track
//   text-watermark: 반복 배치 on the text (one entry), then the gap (another)
//   online-font: the font list has the library's Pretendard once and the 눈누 / Google Fonts groups; picking Gowun
//     Dodum (already in the project's fonts/, so no download) is one entry naming its one weight, 400; the Google
//     Fonts link and its condition show under the list and 굵게 is off
//   shape-watermark: the 도형 tool's card puts a 사각형 on the 도형 track (selected); its 워터마크 section adds a 글자
//     워터마크 (base defaults, repeated) and an 이미지 워터마크 from a file on the 워터마크 track; Delete on the 도형 takes
//     all three in one entry
// Judgements read the daemon's document. text-advanced.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import {
	FONT_PROVIDER_NAMES,
	FONT_SOURCES,
} from "@fishcut/core/library/font-sources";
import type { Page } from "playwright";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { cardFocus } from "./card-focus-helpers.ts";
import {
	createProject,
	keepWideArrangement,
	type Snapshot,
	seekToFrame,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";
import { reachPaneLimit } from "./pane-size-helpers.ts";

export interface TextAdvancedScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
}

const FPS = { num: 30, den: 1 };
/** A subset of Gowun Dodum (OFL), apps/server/test/fixtures/fonts. */
const GOWUN_DODUM = join(
	import.meta.dir,
	"../../server/test/fixtures/fonts/GowunDodumSubset.ttf",
);
/** A 1x1 PNG. */
const PIXEL_PNG =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
const frame = (k: number) => Math.ceil((k * 1e6) / 30);

const all = (doc: VideoDocument): Segment[] =>
	doc.tracks.flatMap((t) => t.segments);
const assetOf = (doc: VideoDocument, s: Segment | undefined) =>
	doc.assets.find((a) => a.id === s?.asset_id);

export async function runTextAdvancedScenario(
	o: TextAdvancedScenarioOptions,
): Promise<ScenarioReport> {
	let id = "";
	let projectDir = "";
	const snap = () => snapshot(o.daemon, id);
	const wait = (ok: (s: Snapshot) => boolean, what: string, ms?: number) =>
		untilDaemon(o.daemon, id, ok, what, ms);
	let textId = "";
	const propsOf = (s: Snapshot, segId: string) =>
		assetOf(
			s.doc,
			all(s.doc).find((x) => x.id === segId),
		)?.props ?? {};
	const props = (s: Snapshot) => propsOf(s, textId);
	const segmentProps = (s: Snapshot, segId = textId) =>
		all(s.doc).find((g) => g.id === segId)?.props ?? {};
	/** Clicks a control and waits for exactly one new history entry. */
	const oneEntry = async (
		page: Page,
		testId: string,
		ok: (s: Snapshot) => boolean,
	) => {
		const before = (await snap()).project.undo.length;
		await page.getByTestId(testId).click();
		const s = await wait(
			(x) => x.project.undo.length === before + 1 && ok(x),
			`one entry for ${testId}`,
		);
		await settledScreen(page, o.daemon, id);
		return s;
	};
	const apply = (commands: unknown[], label: string) =>
		o.daemon.json(`/api/projects/${id}/apply`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ commands, actor: "ai", label }),
		});

	/** Waits until the 미리보기 shows the card `key`'s 카드 미리보기, or (null) the document again. */
	const cardShown = (page: Page, key: string | null) =>
		page.waitForFunction(
			(k) =>
				(document
					.querySelector('[data-testid="preview-canvas"]')
					?.getAttribute("data-card-preview") ?? null) === k,
			key,
		);

	return runScenario({
		name: "text-advanced",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					await keepWideArrangement(ctx.page);
					({ id, path: projectDir } = await createProject(ctx, ""));
					const { page } = ctx;
					await page.getByTestId("rail-text").click();
					for (const c of ["add", "mine", "effects", "combos", "auto", "file"])
						await page.getByTestId(`category-text-${c}`).waitFor();
					await page.getByTestId("add-text").click();
					const s = await wait(
						(x) => all(x.doc).some((g) => assetOf(x.doc, g)?.kind === "text"),
						"the first text",
					);
					textId =
						all(s.doc).find((g) => assetOf(s.doc, g)?.kind === "text")?.id ??
						"";
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${textId}"]`))
						.waitFor();
					await settledScreen(page, o.daemon, id);
					return `blank project with one text (${textId}), selected; the 글자 tool lists 글자 더하기, 내 프리셋, 글자 효과, 글자 조합, 자동 자막, 자막 파일`;
				},
			},
			{
				id: "text-alignment",
				async run(ctx) {
					const { page } = ctx;
					const row = page.locator('[data-field="props.align"] button');
					assert.equal(await row.count(), 6, "정렬 is six buttons");
					await oneEntry(
						page,
						"text-align-right",
						(s) => props(s).align === "right",
					);
					await oneEntry(
						page,
						"text-valign-top",
						(s) => props(s).vertical_align === "top",
					);
					await oneEntry(
						page,
						"text-valign-bottom",
						(s) => props(s).vertical_align === "bottom",
					);
					const s = await oneEntry(
						page,
						"text-valign-middle",
						(x) => props(x).vertical_align === undefined,
					);
					assert.equal(
						await page
							.getByTestId("text-valign-middle")
							.getAttribute("aria-pressed"),
						"true",
					);
					await oneEntry(
						page,
						"text-align-center",
						(x) => props(x).align === "center",
					);
					return `six buttons; 오른쪽, 위, 아래, 세로 가운데 (no field stored: ${JSON.stringify(props(s).vertical_align ?? null)}), 가운데: one entry each`;
				},
			},
			{
				id: "text-effects",
				async run(ctx) {
					const { page } = ctx;
					await oneEntry(
						page,
						"text-effect-background",
						(s) => typeof props(s).background === "string",
					);
					const radius = page.getByTestId("field-background_radius");
					await radius.fill("20");
					await radius.press("Enter");
					await wait((s) => props(s).background_radius === 20, "radius 20");
					await oneEntry(
						page,
						"text-effect-shadow",
						(s) => typeof props(s).shadow_color === "string",
					);
					const dist = page.getByTestId("field-shadow_distance");
					await dist.fill("12");
					await dist.press("Enter");
					await wait((s) => props(s).shadow_distance === 12, "distance 12");
					await oneEntry(
						page,
						"text-effect-glow",
						(s) => typeof props(s).glow_color === "string",
					);
					const glow = page.getByTestId("field-glow_size");
					await glow.fill("30");
					await glow.press("Enter");
					await wait((s) => props(s).glow_size === 30, "glow 30");
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("preview-canvas").screenshot({
						path: `${o.outDir}/text-effects-on.png`,
					});
					// off again: each effect's fields are gone
					await oneEntry(
						page,
						"text-effect-shadow",
						(s) =>
							props(s).shadow_color === undefined &&
							props(s).shadow_distance === undefined,
					);
					await oneEntry(
						page,
						"text-effect-glow",
						(s) =>
							props(s).glow_color === undefined &&
							props(s).glow_size === undefined,
					);
					// a 글자 효과 card's click previews: no entry, the selected text keeps its look
					await seekToFrame(page, 60, FPS);
					await page.getByTestId("category-text-effects").click();
					await page.getByTestId("text-effects").waitFor();
					const before = await snap();
					await page.getByTestId("text-effect-effect.blue-glow").click();
					await cardShown(page, "text-effect-effect.blue-glow");
					await page
						.getByTestId("card-preview-head")
						.filter({ hasText: "글자 효과 파란 빛" })
						.waitFor();
					await page.getByTestId("preview-canvas").screenshot({
						path: `${o.outDir}/text-effect-preview.png`,
					});
					// Escape in a Settings field stays there. Escape on 돌아가기
					// returns to the editor with the same live card preview.
					await page.keyboard.press("Meta+,");
					const settings = page.getByTestId("settings-view");
					await settings.getByTestId("settings-section-providers").click();
					const search = settings.getByPlaceholder("공급자, 모델, 기능");
					await search.fill("model search");
					await search.press("Escape");
					assert.equal(await settings.isVisible(), true);
					assert.equal(await search.inputValue(), "model search");
					await page.getByTestId("settings-back").press("Escape");
					await settings.waitFor({ state: "detached" });
					await cardShown(page, "text-effect-effect.blue-glow");
					const still = await snap();
					assert.equal(still.project.undo.length, before.project.undo.length);
					assert.equal(props(still).style_preset, props(before).style_preset);
					// + puts a new text with that look at the playhead and selects it; the selected one is not restyled
					const n0 = all(still.doc).length;
					const added = await oneEntry(
						page,
						"text-effect-effect.blue-glow-add",
						(s) => all(s.doc).length === n0 + 1,
					);
					await cardShown(page, null);
					const fresh = all(added.doc).find(
						(g) => propsOf(added, g.id).style_preset === "effect.blue-glow",
					);
					assert.equal(fresh?.at_us, frame(60));
					assert.equal(propsOf(added, fresh?.id ?? "").glow_color, "#4DD9FF");
					assert.equal(
						props(added).glow_color,
						undefined,
						"the selected text kept its look",
					);
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${fresh?.id}"]`))
						.waitFor();
					return `상자 (radius 20), 그림자 (12 px), 글자 발광 (30 px) on, then 그림자 and 글자 발광 off: one entry each; 파란 빛 card previewed without an entry, its + added ${fresh?.id} at ${fresh?.at_us} µs, selected`;
				},
			},
			{
				id: "text-watermark",
				async run(ctx) {
					const { page } = ctx;
					await page.locator(`.tl-seg[data-segment-id="${textId}"]`).click();
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${textId}"]`))
						.waitFor();
					await page.getByTestId("repeat-fields").locator("summary").click();
					const before = (await snap()).project.undo.length;
					await page.getByTestId("repeat-mode").selectOption("grid");
					const grid = await wait(
						(s) =>
							s.project.undo.length === before + 1 &&
							segmentProps(s).repeat_mode === "grid",
						"watermark repeat mode",
					);
					const spacing = page.getByTestId("field-repeat_spacing");
					await spacing.fill("180");
					await spacing.press("Enter");
					const changed = await wait(
						(s) => segmentProps(s).repeat_spacing === 180,
						"watermark spacing",
					);
					assert.equal(segmentProps(grid).repeat_mode, "grid");
					await settledScreen(page, o.daemon, id);
					return `반복 배치가 한 기록 칸에 들어가고 간격을 180px로 조절함 (각도 ${String(segmentProps(changed).repeat_angle ?? -32)}°)`;
				},
			},
			{
				id: "my-presets",
				async run(ctx) {
					const { page } = ctx;
					// select the first text again and give it a look worth saving
					await page.locator(`.tl-seg[data-segment-id="${textId}"]`).click();
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${textId}"]`))
						.waitFor();
					await oneEntry(
						page,
						"text-effect-shadow",
						(s) => typeof props(s).shadow_color === "string",
					);
					const before = (await snap()).project.undo.length;
					assert.equal(await page.getByTestId("my-preset-name").count(), 0);
					await page.getByTestId("my-preset-save").click();
					await page
						.getByTestId("my-preset-status")
						.filter({ hasText: "기본 글자" })
						.waitFor();
					const stored = (await o.daemon.json("/api/text-styles")) as {
						presets: {
							id: string;
							label: string;
							props: Record<string, unknown>;
						}[];
					};
					const preset = stored.presets.find((p) => p.label === "기본 글자");
					assert.ok(
						preset,
						"the daemon keeps the preset, named after the words",
					);
					assert.equal(preset.props.text, undefined, "no words in a preset");
					assert.equal(typeof preset.props.shadow_color, "string");
					assert.equal(
						(await snap()).project.undo.length,
						before,
						"saving a preset is not an edit",
					);
					await page.getByTestId("category-text-mine").click();
					await page.getByTestId("my-presets").waitFor();
					const key = `my-preset-${preset.id}`;
					const card = page.getByTestId(key);
					await card.waitFor();
					// 14bbca2b9, b8f971889: real preset actions receive Tab and paint a contrasting ring, including the remove action.
					for (const kind of ["add", "remove"] as const) {
						const focus = await cardFocus(page, card.locator(".."), kind);
						assert.ok(focus.reached, `${kind}: in card Tab order`);
						assert.ok(
							focus.contrast >= 3,
							`${kind} outline contrast = ${focus.contrast}`,
						);
					}

					await card.click();
					await cardShown(page, key);
					// Esc ends the preview (and keeps the selection)
					await page.keyboard.press("Escape");
					await cardShown(page, null);
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${textId}"]`))
						.waitFor();
					await seekToFrame(page, 90, FPS);
					const n0 = all((await snap()).doc).length;
					// the keyboard reaches the card's + and ×: with the pointer away, Tab from the card stops on each (#1683)
					await page.mouse.move(0, 0);
					await card.focus();
					const focusedTestId = () =>
						page.evaluate(() =>
							document.activeElement?.getAttribute("data-testid"),
						);
					await page.keyboard.press("Tab");
					assert.equal(await focusedTestId(), `${key}-add`);
					await page.keyboard.press("Tab");
					assert.equal(await focusedTestId(), `${key}-remove`);
					// the + shows on a hovered card
					await card.hover();
					const s2 = await oneEntry(
						page,
						`${key}-add`,
						(s) => all(s.doc).length === n0 + 1,
					);
					const made = all(s2.doc).find((g) => g.at_us === frame(90));
					assert.equal(propsOf(s2, made?.id ?? "").style_preset, preset.id);
					assert.equal(
						typeof propsOf(s2, made?.id ?? "").shadow_color,
						"string",
					);
					await card.hover();
					await page.getByTestId(`${key}-remove`).click();
					await page.getByTestId("my-presets-empty").waitFor();
					return `saved "${preset.label}" (${preset.id}) at one click without an entry; its card previewed, Esc ended it, + added ${made?.id} at 3 s; × removed it`;
				},
			},
			{
				id: "text-combos",
				async run(ctx) {
					const { page } = ctx;
					await seekToFrame(page, 45, FPS);
					await page.getByTestId("category-text-combos").click();
					await page.getByTestId("text-combos").waitFor();
					const start = await snap();
					await page.getByTestId("text-combo-combo.headline").click();
					await cardShown(page, "text-combo-combo.headline");
					await page.getByTestId("preview-canvas").screenshot({
						path: `${o.outDir}/text-combo-preview.png`,
					});
					assert.equal(
						(await snap()).project.undo.length,
						start.project.undo.length,
						"a preview is not an edit",
					);
					const old = new Set(start.doc.tracks.map((t) => t.id));
					const s = await oneEntry(
						page,
						"text-combo-combo.headline-add",
						(x) => x.doc.tracks.length === old.size + 2,
					);
					const fresh = s.doc.tracks.filter((t) => !old.has(t.id));
					assert.deepEqual(
						fresh.map((t) => t.name),
						["글자", "글자"],
						"two new 글자 tracks",
					);
					const placed = fresh.flatMap((t) => t.segments);
					assert.deepEqual(
						placed.map((g) => g.at_us).sort((a, b) => a - b),
						[frame(45), frame(51)],
						"at the playhead, the title 200 ms later",
					);
					assert.equal(s.project.undo.at(-1)?.label, "글자 조합 넣기");
					const first = placed.find(
						(g) => propsOf(s, g.id).combo_paragraph === 1,
					);
					const second = placed.find(
						(g) => propsOf(s, g.id).combo_paragraph === 2,
					);
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${first?.id}"]`))
						.waitFor();
					await page.getByTestId("inspector-subtab-combo").click();
					await page.getByTestId("combo-fields").waitFor();
					assert.equal(
						await page.getByTestId("combo-paragraph-1").inputValue(),
						"오늘의 소식",
					);
					const box = page.getByTestId("combo-paragraph-2");
					assert.equal(await box.inputValue(), "제목을 입력하세요");
					const n = s.project.undo.length;
					await box.fill("새 제목");
					await box.blur();
					const typed = await wait(
						(x) =>
							x.project.undo.length === n + 1 &&
							propsOf(x, second?.id ?? "").text === "새 제목",
						"the 2nd 단락's words",
					);
					assert.equal(propsOf(typed, first?.id ?? "").text, "오늘의 소식");
					await settledScreen(page, o.daemon, id);
					await page.getByTestId("inspector").screenshot({
						path: `${o.outDir}/text-combo-paragraphs.png`,
					});
					return `머리글 + 제목 previewed, then + at 1.5 s: 2 new 글자 tracks, one entry, the 1st 단락 selected; the 글자 조합 sub-tab's 2nd 단락 took "새 제목" as one entry`;
				},
			},
			{
				id: "bilingual-subtitles",
				async run(ctx) {
					const { page } = ctx;
					await apply(
						[
							{
								type: "track.add",
								params: { id: "trk_sub", type: "visual", name: "자막" },
							},
							{
								type: "segment.insert",
								params: {
									to: "trk_sub",
									id: "sub_1",
									asset: { kind: "text", props: { text: "안녕하세요" } },
									at_us: 0,
									duration_us: 1_500_000,
									props: { y: 0.6 },
								},
							},
						],
						"자막 넣기",
					);
					await page.getByTestId("category-text-auto").click();
					await page.getByTestId("bilingual-captions").waitFor();
					assert.ok(
						await page.getByTestId("bilingual-language-none").isChecked(),
						"없음 is picked first",
					);
					// the list opens at its top, on 없음 (#1234: Base UI scrolls the picked radio into view, so the
					// group is the radios' offsetParent)
					assert.equal(
						await page.locator(".bilingual-list").evaluate((e) => e.scrollTop),
						0,
						"the language list opens at its top",
					);
					assert.equal(await page.getByTestId("bilingual-no-model").count(), 0);
					const names = await page
						.locator(".bilingual-choice .bilingual-name")
						.allTextContents();
					assert.deepEqual(names.slice(0, 3), ["없음", "아랍어", "벵골어"]);
					await page.getByTestId("bilingual-language-en").check();
					await page
						.getByTestId("bilingual-no-model")
						.filter({ hasText: "번역 모델이 연결되지 않았습니다" })
						.waitFor();
					const cli =
						(await page.getByTestId("bilingual-cli").textContent()) ?? "";
					assert.ok(cli.includes("captions cues"), cli);
					assert.ok(cli.includes("captions add-translation --lang en"), cli);
					assert.ok(cli.includes(projectDir), `the project folder in ${cli}`);
					// the agent sends its translation (what `captions add-translation` sends)
					const before = (await snap()).project.undo.length;
					await apply(
						[
							{
								type: "captions.add_translation",
								params: {
									language: "en",
									lines: [{ segment_id: "sub_1", text: "Hello" }],
								},
							},
						],
						"이중 언어 자막",
					);
					const s = await wait(
						(x) =>
							x.project.undo.length === before + 1 &&
							x.doc.tracks.some((t) => t.name === "자막 en"),
						"the 자막 en track",
					);
					const en = s.doc.tracks.find((t) => t.name === "자막 en");
					await settledScreen(page, o.daemon, id);
					await page
						.locator(`.tl-seg[data-segment-id="${en?.segments[0]?.id}"]`)
						.filter({ hasText: "Hello" })
						.waitFor();
					return `a list of ${names.length} (없음 first); 영어 with no model: the panel says so and shows ${cli.split("\n").length} CLI lines; the agent's Hello shows on 자막 en at ${en?.segments[0]?.at_us} µs`;
				},
			},
			{
				id: "online-font",
				async run(ctx) {
					const { page } = ctx;
					// the daemon is its own process (no fake network): the font is already in the project, so the
					// import is the cache hit a second pick of the same font and weight is
					mkdirSync(join(projectDir, "fonts"), { recursive: true });
					copyFileSync(
						GOWUN_DODUM,
						join(projectDir, "fonts/Gowun Dodum-Regular.ttf"),
					);
					await page.locator(`.tl-seg[data-segment-id="${textId}"]`).click();
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${textId}"]`))
						.waitFor();
					// 8c95e3d6d, 9857debfa: the inspector exposes one landmark, and each adjacent group of text fields
					// has a visible gap above it at both ends of the inspector's adjustable width.
					const inspector = page.getByTestId("inspector");
					assert.equal(
						await inspector.evaluate(
							(el) => el.tagName === "ASIDE" || !!el.querySelector("aside"),
						),
						false,
					);
					for (const limit of ["min", "max"] as const) {
						await reachPaneLimit(page, "right", limit);
						const gaps = await inspector
							.locator(
								".insp-text + .insp-group:visible,.insp-group + .insp-group:visible",
							)
							.evaluateAll((groups) =>
								groups.flatMap((g) => {
									const prev = g.previousElementSibling;
									return prev && prev.getClientRects().length > 0
										? [
												g.getBoundingClientRect().top -
													prev.getBoundingClientRect().bottom,
											]
										: [];
								}),
							);
						assert.ok(gaps.length > 0);
						for (const gap of gaps)
							assert.ok(gap >= 4, `text group spacing: ${gap}px`);
					}
					const list = page.getByTestId("field-font_family");
					assert.equal(
						await list.locator('option[value="Pretendard"]').count(),
						1,
						"the library's Pretendard is not offered again as an online font",
					);

					// 49661703d, dfa37ef20: the open picker offers every eligible online family under its source,
					// in popularity order, and never offers the user's library families a second time.
					const localFamilies = await list
						.locator(":scope > option")
						.evaluateAll((opts) =>
							opts.map((o) => (o as HTMLOptionElement).value),
						);
					for (const [provider, label] of Object.entries(FONT_PROVIDER_NAMES)) {
						const options = await list
							.locator(`optgroup[label="${label}"] option`)
							.evaluateAll((opts) =>
								opts.map((o) => (o as HTMLOptionElement).value),
							);
						assert.deepEqual(
							options,
							FONT_SOURCES.filter(
								(f) =>
									f.provider === provider && !localFamilies.includes(f.family),
							)
								.sort((a, b) => a.rank - b.rank)
								.map((f) => f.family),
							label,
						);
					}
					const groups = await list
						.locator("optgroup")
						.evaluateAll((gs) =>
							gs.map((g) => [
								g.getAttribute("label"),
								g.querySelectorAll("option").length,
							]),
						);
					assert.deepEqual(groups, [
						["눈누", 48],
						["Google Fonts", 52],
					]);
					const s0 = await snap();
					const before = s0.project.undo.length;
					const asked = props(s0).font_weight ?? 700;
					await list.selectOption("Gowun Dodum");
					const s = await wait(
						(x) =>
							x.project.undo.length === before + 1 &&
							props(x).font_family === "Gowun Dodum" &&
							props(x).font_weight === 400,
						"Gowun Dodum at its one weight, one entry",
					);
					const link = page.getByTestId("font-source-link");
					assert.equal(
						await link.getAttribute("href"),
						"https://fonts.google.com/specimen/Gowun+Dodum",
					);
					assert.equal(await link.textContent(), "Google Fonts");
					const condition =
						(await page.getByTestId("font-source-condition").textContent()) ??
						"";
					assert.ok(condition.startsWith("SIL OFL 1.1"), condition);
					assert.ok(
						await page.getByTestId("text-bold").isDisabled(),
						"굵게 has no other weight to go to",
					);
					await settledScreen(page, o.daemon, id);
					return `${s.project.undo.at(-1)?.label}: Gowun Dodum 400 (the text had ${String(asked)}); 눈누 48 (Pretendard left to the library) and Google Fonts 52 listed; Google Fonts link and "${condition}" under the list; B off`;
				},
			},
			{
				id: "shape-watermark",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("rail-shape").click();
					// 도형 has one category, so no list is drawn (#1737): the card is what shows
					await page.getByTestId("add-shape").waitFor();
					const s0 = await snap();
					await page.getByTestId("add-shape").click();
					const s1 = await wait(
						(x) =>
							x.project.undo.length === s0.project.undo.length + 1 &&
							all(x.doc).some((g) => g.kind === "solid"),
						"one 도형",
					);
					const shape = all(s1.doc).find((g) => g.kind === "solid");
					const shapeTrack = s1.doc.tracks.find((t) =>
						t.segments.some((g) => g.id === shape?.id),
					);
					assert.equal(shapeTrack?.name, "도형");
					assert.equal(assetOf(s1.doc, shape)?.name, "사각형");
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${shape?.id}"]`))
						.waitFor();
					await page.getByTestId("add-shape-text-watermark").click();
					const s2 = await wait(
						(x) =>
							x.project.undo.length === s1.project.undo.length + 1 &&
							all(x.doc).some(
								(g) =>
									g.kind === "text" && g.props.watermark_owner_id === shape?.id,
							),
						"a 글자 워터마크 on the 도형",
					);
					const text = all(s2.doc).find(
						(g) => g.props.watermark_owner_id === shape?.id,
					);
					assert.equal(
						s2.doc.tracks.find((t) => t.segments.some((g) => g.id === text?.id))
							?.name,
						"워터마크",
					);
					assert.equal(assetOf(s2.doc, text)?.props.text, "내 이미지");
					assert.equal(text?.props.repeat_mode, "grid");
					await page.locator(`.tl-seg[data-segment-id="${shape?.id}"]`).click();
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${shape?.id}"]`))
						.waitFor();
					// 8b7414407: when the file field receives keyboard focus the visible label wears its focus ring on either theme.
					const imageInput = page.getByTestId("shape-image-watermark-input");
					const imageLabel = page.getByTestId("add-shape-image-watermark");
					const oldTheme = await page.evaluate(
						() => document.documentElement.dataset.theme,
					);
					try {
						for (const theme of ["dark", "light"]) {
							await page.evaluate((t) => {
								document.documentElement.dataset.theme = t;
							}, theme);
							await page.keyboard.press("Tab");
							await imageInput.focus();
							assert.equal(
								await imageInput.evaluate((el) => el.matches(":focus-visible")),
								true,
							);
							const width = await imageLabel.evaluate((el) =>
								parseFloat(getComputedStyle(el).outlineWidth),
							);
							assert.ok(width >= 2, `${theme} file input label has focus ring`);
						}
					} finally {
						await page.evaluate((t) => {
							if (t) document.documentElement.dataset.theme = t;
							else delete document.documentElement.dataset.theme;
						}, oldTheme);
					}
					await page.getByTestId("shape-image-watermark-input").setInputFiles({
						name: "logo.png",
						mimeType: "image/png",
						buffer: Buffer.from(PIXEL_PNG, "base64"),
					});
					const s3 = await wait(
						(x) =>
							all(x.doc).some(
								(g) =>
									g.kind === "image" &&
									g.props.watermark_owner_id === shape?.id,
							),
						"an 이미지 워터마크 on the 도형",
					);
					const image = all(s3.doc).find(
						(g) =>
							g.kind === "image" && g.props.watermark_owner_id === shape?.id,
					);
					assert.equal(image?.props.opacity, 0.55);
					await page.locator(`.tl-seg[data-segment-id="${shape?.id}"]`).click();
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${shape?.id}"]`))
						.waitFor();
					// the 도형's section lists both
					await page
						.getByTestId("shape-watermark")
						.locator("li")
						.nth(1)
						.waitFor();
					await settledScreen(page, o.daemon, id);
					await ctx.shot("shape-watermarks-on.png");
					// 나누기 at the playhead inside the 도형: each half keeps its own 워터마크, one entry; undo puts it back
					const cutAt = (shape?.at_us ?? 0) + (shape?.duration_us ?? 0) / 2;
					await seekToFrame(
						page,
						Math.round((cutAt * FPS.num) / FPS.den / 1_000_000),
						FPS,
					);
					const beforeSplit = (await snap()).project.undo.length;
					await page.getByTestId("split").click();
					const s5 = await wait(
						(x) =>
							x.project.undo.length === beforeSplit + 1 &&
							all(x.doc).filter((g) => g.kind === "solid").length === 2,
						"the 도형 cut in two",
					);
					const halves = all(s5.doc).filter((g) => g.kind === "solid");
					for (const half of halves)
						assert.deepEqual(
							all(s5.doc)
								.filter((g) => g.props.watermark_owner_id === half.id)
								.map((g) => [g.kind, g.at_us, g.duration_us])
								.sort(),
							[
								["image", half.at_us, half.duration_us],
								["text", half.at_us, half.duration_us],
							],
						);
					await page.getByTestId("undo").click();
					await wait(
						(x) =>
							x.project.undo.length === beforeSplit &&
							all(x.doc).filter((g) => g.kind === "solid").length === 1,
						"the cut undone",
					);
					await page.locator(`.tl-seg[data-segment-id="${shape?.id}"]`).click();
					await page
						.getByTestId("inspector")
						.and(page.locator(`[data-segment-id="${shape?.id}"]`))
						.waitFor();
					const before = (await snap()).project.undo.length;
					await page.keyboard.press("Delete");
					const s4 = await wait(
						(x) =>
							x.project.undo.length === before + 1 &&
							!all(x.doc).some(
								(g) =>
									g.id === shape?.id ||
									g.props.watermark_owner_id === shape?.id,
							),
						"the 도형 and its 워터마크 gone in one entry",
					);
					await settledScreen(page, o.daemon, id);
					return `도형 ${shape?.id} on 도형; 글자 워터마크 ${text?.id} and 이미지 워터마크 ${image?.id} on 워터마크; 나누기 gave each half its own two (one entry, undone); Delete took all three (${s4.project.undo.at(-1)?.label})`;
				},
			},
		],
	});
}
