// The music stage made CapCut식 (#1144), driven through the screen: a real daemon (pointed at a fixture library with
// FISHCUT_LIBRARY_AUDIO_DIR) serves the built app and a real headless Chromium works a blank project with a tone on
// an audio track. The 오디오 tool's 음악, 효과음 and 즐겨찾기 lists from the shared library (search, a star, a sound
// without its file has its + off, + puts a song at the playhead as one entry); the inspector's volume in dB with a
// mark at 0 dB; the fades as sliders and number fields; the fade shapes drawn over the clip's name; the fade handles
// and the volume line on the selected clip, each drag one entry. Judgements read the daemon's document;
// music-stage.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	importAndInsert,
	keepWideArrangement,
	mouseDrag,
	pxPerSecond,
	type Snapshot,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";

export interface MusicStageScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

export function ffmpeg(out: string, args: string[]): string {
	const r = Bun.spawnSync([FFMPEG, "-v", "error", "-y", ...args, out]);
	if (r.exitCode !== 0) throw new Error(`ffmpeg ${out}: ${r.stderr}`);
	return out;
}

const tone = (out: string, hz: number, seconds: number) =>
	ffmpeg(out, [
		"-f",
		"lavfi",
		"-i",
		`sine=frequency=${hz}:duration=${seconds}`,
	]);

/**
 * A fixture library audio folder (the layout of packages/core/library/audio): an index naming two songs and a sound
 * effect, with the files of one song and the effect only.
 */
export function fixtureLibrary(dir: string): void {
	mkdirSync(join(dir, "bgm"), { recursive: true });
	mkdirSync(join(dir, "sfx"), { recursive: true });
	const lines = [
		{
			id: "bgm_001",
			kind: "bgm",
			name: "Morning Walk",
			artist: "Fixture",
			duration: 3,
			use_for: ["calm"],
			path: "audio/bgm/001_morning.wav",
		},
		{
			id: "bgm_002",
			kind: "bgm",
			name: "Night Run",
			duration: 95,
			path: "audio/bgm/002_night.mp3",
		},
		{
			id: "sfx_001",
			kind: "sfx",
			name: "뽁",
			duration: 0.5,
			path: "audio/sfx/001_pop.wav",
		},
	];
	writeFileSync(
		join(dir, "index.jsonl"),
		`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
	);
	tone(join(dir, "bgm/001_morning.wav"), 523, 3);
	tone(join(dir, "sfx/001_pop.wav"), 880, 0.5);
}

const FPS = 30;
const frameUs = 1_000_000 / FPS;
const segments = (doc: VideoDocument): Segment[] =>
	doc.tracks.flatMap((t) => t.segments);
const audioSegments = (doc: VideoDocument): Segment[] =>
	doc.tracks
		.filter((t) => t.type === "audio")
		.flatMap((t) => t.segments)
		.sort((a, b) => a.at_us - b.at_us);

export async function runMusicStageScenario(
	o: MusicStageScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	const sound = tone(join(o.workDir, "tone.wav"), 330, 6);
	let id = "";
	let toneId = "";
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (ctx: StepContext, ok: (s: Snapshot) => boolean, what: string) =>
		untilDaemon(ctx.daemon, id, ok, what);
	const inspected = (ctx: StepContext) =>
		ctx.page.getByTestId("inspector").getAttribute("data-segment-id");
	const playheadUs = async (ctx: StepContext) =>
		Number(await ctx.page.getByTestId("playhead").getAttribute("data-time-us"));
	const seek = async (ctx: StepContext, us: number) => {
		const ruler = await ctx.page.getByTestId("timeline-ruler").boundingBox();
		assert.ok(ruler);
		await ctx.page.mouse.click(
			ruler.x + (us / 1e6) * (await pxPerSecond(ctx.page)) + 1,
			ruler.y + ruler.height / 2,
		);
		await until(
			async () => Math.abs((await playheadUs(ctx)) - us) < 2 * frameUs,
			`the playhead at ${us} µs`,
		);
		await ctx.page.mouse.move(5, 5);
	};
	const select = async (ctx: StepContext, segmentId: string) => {
		const box = await seg(ctx.page, segmentId).boundingBox();
		assert.ok(box, `${segmentId} has a box`);
		await ctx.page.mouse.click(box.x + box.width / 2, box.y + box.height - 3);
		await until(
			async () => (await inspected(ctx)) === segmentId,
			`${segmentId} selected`,
		);
		await ctx.page.mouse.move(5, 5);
	};
	const toneOf = (s: Snapshot) => segments(s.doc).find((x) => x.id === toneId);
	const typeField = async (ctx: StepContext, name: string, value: string) => {
		const f = ctx.page.getByTestId(`field-${name}`);
		await f.fill(value);
		await f.press("Enter");
	};

	return runScenario({
		name: "music-stage",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					// a blank video is taller than it is wide and would open 세로. A trim drag leaves the playhead at the new edge,
					// and on 세로's narrow timeline beside the AI 작업실 its grip lies over the fade handle there
					await keepWideArrangement(ctx.page);
					id = (await createProject(ctx, "")).id;
					await importAndInsert(ctx.page, [sound]);
					const s = await wait(
						ctx,
						(x) => audioSegments(x.doc).length === 1,
						"the tone on an audio track",
					);
					toneId = audioSegments(s.doc)[0]?.id ?? "";
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("zoom-fit").click();
					return `blank project, the tone ${toneId} on an audio track`;
				},
			},
			{
				id: "audio-library",
				async run(ctx) {
					await ctx.page.getByTestId("rail-audio").click();
					// CapCut식: 오디오 opens on 음악
					await ctx.page.getByTestId("library-music").waitFor();
					assert.equal(
						await ctx.page
							.getByTestId("category-audio-music")
							.getAttribute("aria-selected"),
						"true",
					);
					const cats = await ctx.page
						.locator('#tool-panel-audio [data-testid="tool-categories"]')
						.getByRole("tab")
						.allInnerTexts();
					assert.deepEqual(
						cats.map((c) => c.trim()),
						["가져오기", "AI 음성", "즐겨찾기", "음악", "효과음"],
					);
					await ctx.page.getByTestId("category-audio-music").click();
					const list = ctx.page.getByTestId("library-music");
					await list.getByTestId("library-row-bgm_001").waitFor();
					const rows = await list
						.locator('[data-testid^="library-row-"]')
						.evaluateAll((els) =>
							els.map((e) => e.getAttribute("data-testid")),
						);
					assert.deepEqual(rows, [
						"library-row-bgm_001",
						"library-row-bgm_002",
					]);
					const line = await list
						.getByTestId("library-row-bgm_001")
						.innerText();
					assert.match(line, /Morning Walk/);
					assert.match(line, /00:03/);
					assert.equal(
						await list.getByTestId("library-add-bgm_002").isDisabled(),
						true,
						"a song without its file on this machine cannot go in",
					);
					// the note names the install command the way the daemon's program folder spells it (#2278): a checkout here
					const note = ctx.page.getByTestId("library-missing-note");
					await note.waitFor();
					assert.match(
						await note.innerText(),
						/터미널에서 \.\/fishcut library install로 받습니다/,
					);
					assert.equal(
						await list.getByTestId("library-add-bgm_002").getAttribute("title"),
						"이 기기에 파일이 없습니다 (./fishcut library install)",
					);
					// search
					await ctx.page.getByTestId("library-search").fill("night");
					await until(
						async () =>
							(await list.locator('[data-testid^="library-row-"]').count()) ===
							1,
						"the search narrows to one song",
					);
					await ctx.page.getByTestId("library-search").fill("");
					// 효과음
					await ctx.page.getByTestId("category-audio-sfx").click();
					await ctx.page
						.getByTestId("library-sfx")
						.getByTestId("library-row-sfx_001")
						.waitFor();
					// a star puts the song in 즐겨찾기 (a view setting: no history entry)
					const n0 = (await snap(ctx)).project.undo.length;
					await ctx.page.getByTestId("category-audio-music").click();
					await ctx.page.getByTestId("library-star-bgm_001").click();
					assert.equal(
						await ctx.page
							.getByTestId("library-star-bgm_001")
							.getAttribute("aria-pressed"),
						"true",
					);
					await ctx.page.getByTestId("category-audio-favorites").click();
					const fav = ctx.page.getByTestId("library-favorites");
					await fav.getByTestId("library-row-bgm_001").waitFor();
					assert.equal(
						await fav.locator('[data-testid^="library-row-"]').count(),
						1,
					);
					assert.equal((await snap(ctx)).project.undo.length, n0);
					// + puts it on an audio track at the playhead, one entry, selected
					await seek(ctx, 2_000_000);
					await fav.getByTestId("library-add-bgm_001").click();
					const s = await wait(
						ctx,
						(x) => audioSegments(x.doc).length === 2,
						"the song on an audio track",
					);
					const song = audioSegments(s.doc).find((x) => x.id !== toneId);
					assert.ok(song);
					assert.ok(
						Math.abs(song.at_us - 2_000_000) < 2 * frameUs,
						`at the playhead (${song.at_us})`,
					);
					const asset = s.doc.assets.find((a) => a.id === song.asset_id);
					assert.match(asset?.name ?? "", /^bgm_001-/);
					assert.equal(s.project.undo.length, n0 + 1);
					await until(
						async () => (await inspected(ctx)) === song.id,
						"the song selected",
					);
					await ctx.page.keyboard.press("Meta+z");
					await wait(
						ctx,
						(x) => audioSegments(x.doc).length === 1,
						"the song undone",
					);
					await ctx.page.getByTestId("category-audio-import").click();
					return `음악 bgm_001, bgm_002 (no file: + off), 효과음 sfx_001, search, star -> 즐겨찾기, + -> ${asset?.name} at ${song.at_us} µs, one entry`;
				},
			},
			{
				id: "audio-volume-db",
				async run(ctx) {
					await select(ctx, toneId);
					const field = ctx.page.getByTestId("field-volume");
					assert.equal(await field.inputValue(), "0", "unchanged reads 0 dB");
					const row = ctx.page.locator('[data-field="props.volume"]');
					assert.match(await row.innerText(), /dB/);
					await ctx.page.getByTestId("tick-volume-0").waitFor();
					const n0 = (await snap(ctx)).project.undo.length;
					await typeField(ctx, "volume", "-6");
					const s = await wait(
						ctx,
						(x) => Math.abs(Number(toneOf(x)?.props.volume) - 0.501187) < 1e-4,
						"volume -6 dB",
					);
					assert.equal(s.project.undo.length, n0 + 1);
					assert.equal(s.project.undo.at(-1)?.label, "음량 바꾸기");
					await until(
						async () =>
							(await ctx.page.getByTestId("slider-volume").inputValue()) ===
							"-6",
						"the slider at -6 dB",
					);
					// the volume line on the selected clip, dragged up: louder, one entry
					const line = ctx.page.getByTestId(`volume-line-${toneId}`);
					await line.waitFor();
					await mouseDrag(ctx.page, line, { dx: 0, dy: -6 });
					const s2 = await wait(
						ctx,
						(x) =>
							Number(toneOf(x)?.props.volume) > 0.6 &&
							x.project.undo.length === n0 + 2,
						"the line dragged up, one entry",
					);
					assert.equal(s2.project.undo.length, n0 + 2);
					assert.equal(s2.project.undo.at(-1)?.label, "음량 바꾸기");
					return `0 dB with its mark; -6 typed -> ${toneOf(s)?.props.volume}; the line dragged up -> ${toneOf(s2)?.props.volume}, one entry each`;
				},
			},
			{
				id: "audio-fade-handles",
				async run(ctx) {
					await select(ctx, toneId);
					await ctx.page.getByTestId("slider-fade_in_us").waitFor();
					await ctx.page.getByTestId("slider-fade_out_us").waitFor();
					// the handles sit at the top corners while there is no fade
					const clip = await seg(ctx.page, toneId).boundingBox();
					const hin = await ctx.page
						.getByTestId(`fade-handle-in-${toneId}`)
						.boundingBox();
					const hout = await ctx.page
						.getByTestId(`fade-handle-out-${toneId}`)
						.boundingBox();
					assert.ok(clip && hin && hout);
					assert.ok(hin.x - clip.x < 20, "the fade in handle at the left");
					assert.ok(
						clip.x + clip.width - (hout.x + hout.width) < 20,
						"the fade out handle at the right",
					);
					assert.ok(hin.y - clip.y < 6, "at the top");
					const n0 = (await snap(ctx)).project.undo.length;
					await typeField(ctx, "fade_in_us", "2");
					await wait(
						ctx,
						(x) => toneOf(x)?.props.fade_in_us === 2_000_000,
						"fade in 2 s",
					);
					// the fade shape is drawn over the clip's name, from the clip's start to the fade's end
					const shape = seg(ctx.page, toneId).getByTestId("fade-shape-in");
					await shape.waitFor();
					const box = await shape.boundingBox();
					const pps = await pxPerSecond(ctx.page);
					assert.ok(box && clip);
					assert.ok(
						Math.abs(box.width - 2 * pps) < 2,
						`2 s wide (${box.width})`,
					);
					const over = await seg(ctx.page, toneId).evaluate((el) => {
						const label = el.querySelector(".tl-seg-label");
						const fade = el.querySelector(".tl-fade-in");
						if (!label || !fade) return false;
						const z = Number(getComputedStyle(fade).zIndex) || 0;
						const lz = Number(getComputedStyle(label).zIndex) || 0;
						const a = label.getBoundingClientRect();
						const b = fade.getBoundingClientRect();
						const meet = a.left < b.right && b.left < a.right;
						return meet && z > lz;
					});
					assert.ok(over, "the fade shape is over the name, not under it");
					// the fade out handle dragged 1 s to the left: a 1 s fade out, one entry
					await mouseDrag(
						ctx.page,
						ctx.page.getByTestId(`fade-handle-out-${toneId}`),
						{ dx: -pps },
					);
					const s = await wait(
						ctx,
						(x) =>
							Math.abs(Number(toneOf(x)?.props.fade_out_us) - 1_000_000) <=
								2 * frameUs && x.project.undo.length === n0 + 2,
						"fade out about 1 s, one entry",
					);
					assert.equal(s.project.undo.length, n0 + 2);
					assert.equal(s.project.undo.at(-1)?.label, "나가기 바꾸기");
					await seg(ctx.page, toneId).getByTestId("fade-shape-out").waitFor();
					// the fade in slider is one entry too
					const slider = ctx.page.getByTestId("slider-fade_in_us");
					await slider.focus();
					await slider.press("ArrowLeft");
					await wait(
						ctx,
						(x) => toneOf(x)?.props.fade_in_us === 1_900_000,
						"fade in 1.9 s by the slider",
					);
					return `handles at the top corners; fade in 2 s typed, its shape over the name; fade out handle -> ${toneOf(s)?.props.fade_out_us} µs; slider step -> 1.9 s`;
				},
			},
			{
				id: "audio-fade-hit-target",
				async run(ctx) {
					const { page } = ctx;
					await select(ctx, toneId);
					const read = async () => {
						const tone = toneOf(await snap(ctx));
						assert.ok(tone);
						return tone;
					};
					const setFades = async (input: number, output: number) => {
						await ctx.daemon.json(`/api/projects/${id}/apply`, {
							method: "POST",
							body: JSON.stringify({
								commands: [
									{
										type: "segment.set_audio",
										params: {
											segment_id: toneId,
											props: { fade_in_us: input, fade_out_us: output },
										},
									},
								],
								label: "fixture fades",
							}),
						});
						await settledScreen(page, ctx.daemon, id);
					};
					const hit = async (side: "in" | "out", knob: boolean) => {
						const edge = side === "in" ? "start" : "end";
						const expected = knob
							? `fade-handle-${side}-${toneId}`
							: `trim-${edge}-${toneId}`;
						const el = page.getByTestId(expected);
						await el.evaluate((e) =>
							e.scrollIntoView({ inline: "center", block: "nearest" }),
						);
						await page.mouse.move(8, 8);
						const point = await el.evaluate(
							(el, { side, knob }) => {
								const r = el.getBoundingClientRect();
								return {
									x: knob
										? r.x + r.width / 2
										: side === "in"
											? r.right - 1
											: r.left + 1,
									y: r.y + 5,
								};
							},
							{ knob, side },
						);
						await page.mouse.move(point.x, point.y);
						const actual = await page.evaluate(
							({ x, y }) =>
								document.elementFromPoint(x, y)?.getAttribute("data-testid"),
							point,
						);
						assert.equal(
							actual,
							expected,
							`${side} at (${point.x},${point.y})`,
						);
						return point;
					};
					const baseline = await read();
					for (const zoom of ["zoom-in", "zoom-out"]) {
						await page.getByTestId(zoom).click();
						for (const fade of [0, 200_000, baseline.duration_us / 4]) {
							await setFades(fade, fade);
							for (const side of ["in", "out"] as const) {
								await hit(side, false);
								await hit(side, true);
							}
						}
						// A fade can extend all the way to the opposite edge: its circle must still leave both trim targets clear.
						for (const [input, output] of [
							[0, baseline.duration_us],
							[baseline.duration_us, 0],
						] as const) {
							await setFades(input, output);
							await hit("in", false);
							await hit("out", false);
						}
					}
					// Drag at the top, one pixel from the inside of each trim grip: the higher fade circle used to eat this press.
					const pps = await pxPerSecond(page);
					await setFades(0, 0);
					for (const side of ["in", "out"] as const)
						for (const knob of [false, true]) {
							const before = await read();
							const { x, y } = await hit(side, knob);
							await page.mouse.down();
							await page.mouse.move(
								x + ((side === "in" ? 1 : -1) * pps) / 3,
								y,
								{ steps: 8 },
							);
							await page.mouse.up();
							const field = side === "in" ? "fade_in_us" : "fade_out_us";
							await wait(
								ctx,
								(s) => {
									const tone = toneOf(s);
									return (
										!!tone &&
										(knob
											? Number(tone.props[field]) > 0
											: tone.duration_us < before.duration_us)
									);
								},
								`${side} ${knob ? "fade" : "trim"} drag was committed`,
							);
							const after = await read();
							if (knob) {
								assert.equal(after.duration_us, before.duration_us);
								assert.equal(after.at_us, before.at_us);
							} else assert.equal(Number(after.props[field] ?? 0), 0);
							await page.getByTestId("undo").click();
							await wait(
								ctx,
								(s) => {
									const tone = toneOf(s);
									return (
										tone?.duration_us === before.duration_us &&
										tone.at_us === before.at_us &&
										Number(tone.props[field] ?? 0) === 0
									);
								},
								"undo restored the clip",
							);
							await settledScreen(page, ctx.daemon, id);
						}
					// A clip with room only for the trim grips can still be trimmed; its inspector still offers the fades.
					const shortFrames = Math.max(1, Math.round((27 / pps) * 30));
					const end =
						baseline.at_us + Math.round((shortFrames * 1_000_000) / 30);
					await ctx.daemon.json(`/api/projects/${id}/apply`, {
						method: "POST",
						body: JSON.stringify({
							commands: [
								{
									type: "segment.trim",
									params: { segment_id: toneId, edge: "end", to_us: end },
								},
							],
							label: "short clip",
						}),
					});
					await settledScreen(page, ctx.daemon, id);
					const inner = await seg(page, toneId).evaluate(
						(el) => el.clientWidth,
					);
					assert.ok(
						inner >= 16 && inner < 40,
						`narrow fixture inner width ${inner}`,
					);
					for (const side of ["in", "out"] as const) {
						assert.equal(
							await page
								.getByTestId(`fade-handle-${side}-${toneId}`)
								.isVisible(),
							false,
						);
						await hit(side, false);
						assert.equal(
							await page.getByTestId(`slider-fade_${side}_us`).isVisible(),
							true,
						);
					}
					return "both fade and trim grips survive zoom and fade changes; real drags change only the intended property; a narrow clip preserves trims and inspector fades";
				},
			},
		],
	});
}
