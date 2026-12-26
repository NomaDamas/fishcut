// 기본 소리 (#2812) on a real daemon and a real headless Chromium: a person who has just installed Fishcut (an empty
// sound library, no key) finishes the six steps of a letterbox short longer than its music without picking one file.
// The daemon talks to the local fakes of Openverse (sounds and pictures) with FISHCUT_API_FAKE_ONLY=1 and reads its
// narration with the fake speech provider; its pinned list is a test list. Judgements read the daemon's document.
//   card-sound: the title step names the sound and says it comes from the internet once; a source that does not answer
//     leaves the short as it was, says why and keeps 파일 고르기; the next press lays it on the title, one entry
//   picture: a searched picture goes on the screen track, so the screen step needs no file either
//   voice: narration and subtitles
//   music: the default music plays under the whole short, the same file again until its end, one entry
//   steps-done: all six steps are done, and a script that got longer is fitted with one press
//   next-short: in the next short both sounds are here, and nothing is fetched
// default-sounds.e2e.test.ts maps the steps to the feature id.
import assert from "node:assert/strict";
import { bgmFit } from "@fishcut/core/commands";
import { endOf, type VideoDocument } from "@fishcut/core/document";
import { type Frame, findFrame } from "@fishcut/core/templates";
import type { FakeAudioSearch } from "../../../packages/core/providers/test/fake-audio-search.ts";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	narrationOutcome,
	openStep,
	type Snapshot,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";
import { SHORT_SCRIPT } from "./short-scenario.ts";

export interface DefaultSoundsScenarioOptions {
	daemon: DaemonSession;
	outDir: string;
	/** The source of the sounds; it serves `chime` to the title step and `music` to the music step. */
	source: FakeAudioSearch;
	chime: Uint8Array;
	music: Uint8Array;
	/** The names the test pinned list gives the two sounds. */
	names: { chime: string; music: string };
}

/** Long enough for a short of 45 s with the fake voice. */
const SCRIPT = [
	...SHORT_SCRIPT,
	"소리도 마찬가지로 처음 한 번만 인터넷에서 받아 두면 그다음 영상부터는 연결이 없어도 같은 음악이 바로 깔림",
	"음악이 영상보다 짧으면 끝까지 되풀이하고, 대본이 바뀌어 영상이 길어지면 버튼 한 번으로 끝을 다시 맞추면 됨",
	"마음에 드는 음악이 따로 있으면 파일을 골라 바꾸면 되고, 그때도 나레이션 아래로 깔리는 크기는 알아서 맞춰짐",
];

const ADDED =
	"마지막으로 이 줄은 음악까지 다 깐 다음에 더 붙인 줄이라, 음악이 영상보다 먼저 끝나게 됨";

const STEPS = ["script", "title", "screen", "narration", "subtitles", "bgm"];

const segs = (doc: VideoDocument, track: string) =>
	doc.tracks.find((t) => t.id === track)?.segments ?? [];

export async function runDefaultSoundsScenario(
	o: DefaultSoundsScenarioOptions,
): Promise<ScenarioReport> {
	const frame = findFrame("letterbox") as Frame;
	let id = "";
	let home: StepContext["page"];
	const wait = (
		ctx: StepContext,
		ok: (s: Snapshot) => boolean,
		what: string,
		ms = 20_000,
	) => untilDaemon(ctx.daemon, id, ok, what, ms);
	const settled = (ctx: StepContext) => settledScreen(ctx.page, ctx.daemon, id);

	/** The script and the title, as a person starts a short. */
	const scriptAndTitle = async (ctx: StepContext) => {
		await ctx.page.getByTestId("script-text").fill(SCRIPT.join("\n"));
		await ctx.page.getByTestId("script-save").click();
		await wait(
			ctx,
			(s) => s.doc.script.lines.length === SCRIPT.length,
			"the script",
		);
		await settled(ctx);
		await ctx.page.getByTestId("title-save").click();
		await wait(
			ctx,
			(s) => segs(s.doc, "trk_title_1").length > 0,
			"the title and its card",
		);
		await settled(ctx);
		await openStep(ctx.page, "title");
	};

	return runScenario({
		name: "default-sounds",
		url: `${await o.daemon.launchUrl()}#/library`,
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1600, height: 1000 },
		steps: [
			{
				id: "card-sound",
				async run(ctx) {
					home = ctx.page;
					id = (await createProject(ctx, "letterbox")).id;
					await ctx.page.getByTestId("short-steps").waitFor();
					await scriptAndTitle(ctx);
					const card = ctx.page.getByTestId("card-sfx");
					const lay = ctx.page.getByTestId("card-sfx-library");
					await until(
						async () => (await card.getAttribute("data-library")) === "missing",
						"the sound this machine does not have",
					);
					assert.equal(await card.getAttribute("data-state"), "none");
					assert.equal(await lay.innerText(), "기본 효과음 넣기");
					const hint = await ctx.page.getByTestId("card-sfx-hint").innerText();
					assert.match(
						hint,
						new RegExp(`기본 효과음은 ${o.names.chime}입니다`),
					);
					assert.match(hint, /처음 한 번 인터넷에서 받습니다\(0\.1MB\)/);
					await ctx.shot("01a-offered.png");

					// the source does not answer: the short stays as it was, the step says so, and a file can still be picked
					const before = await snapshot(ctx.daemon, id);
					o.source.fail = { status: 503 };
					await lay.click();
					await ctx.page.getByTestId("card-sfx-hint-error").waitFor();
					assert.equal((await snapshot(ctx.daemon, id)).hash, before.hash);
					assert.ok(await ctx.page.getByTestId("card-sfx-import").isEnabled());
					await ctx.shot("01b-source-down.png");

					o.source.fail = undefined;
					o.source.wav = o.chime;
					await lay.click();
					const s = await wait(
						ctx,
						(x) => segs(x.doc, "trk_sfx").length === 1,
						"the card's sound",
					);
					const sound = segs(s.doc, "trk_sfx")[0];
					const word = s.doc.script.lines[0]?.words[0];
					assert.deepEqual(
						[
							sound?.anchors?.start?.word_id,
							sound?.anchors?.start?.offset_us,
							sound?.at_us,
						],
						[word?.id, 600_000, (word?.start_us ?? 0) + 600_000],
					);
					assert.equal(
						s.project.undo.length,
						before.project.undo.length + 1,
						"one history entry",
					);
					assert.equal(s.project.undo.at(-1)?.label, "기본 효과음");
					const asset = s.doc.assets.find((a) => a.id === sound?.asset_id);
					assert.equal(asset?.name, o.names.chime);
					assert.equal(asset?.provenance?.params?.license_id, "CC0-1.0");
					await settled(ctx);
					await until(
						async () =>
							(await card.getAttribute("data-state")) === "default" &&
							(await card.getAttribute("data-library")) === "available",
						"the default sound in place",
					);
					assert.equal(await lay.count(), 0, "nothing left to press");
					assert.equal(
						await ctx.page.getByTestId("card-sfx-hint-error").count(),
						0,
						"the old failure is gone",
					);
					return `${o.names.chime} on the title's first word + 0.6 s, after one try with the source down`;
				},
			},
			{
				id: "picture",
				async run(ctx) {
					const { page } = ctx;
					await page.getByTestId("rail-media").click();
					await page.getByTestId("category-media-search").click();
					await page.getByTestId("visual-search-query").fill("street");
					await page.getByTestId("visual-search-submit").click();
					const card = page
						.getByTestId("visual-search-results")
						.locator("li")
						.first();
					await card.waitFor();
					await card.hover();
					await card.getByRole("button").click();
					const s = await wait(
						ctx,
						(x) => segs(x.doc, "trk_screen").length === 1,
						"the picture on the screen track",
					);
					await settled(ctx);
					await page.getByTestId("rail-make").click();
					await until(
						async () =>
							(await page
								.getByTestId("step-screen")
								.getAttribute("data-done")) === "1",
						"the screen step to be done",
					);
					const picture = segs(s.doc, "trk_screen")[0];
					return `a searched picture at ${(picture?.at_us ?? 0) / 1e6}s of the screen track`;
				},
			},
			{
				id: "voice",
				async run(ctx) {
					const { page } = ctx;
					await openStep(page, "narration");
					await page.locator("[data-testid=voice-settings] > summary").click();
					const model = page.getByTestId("tts-model");
					await until(
						async () => (await model.locator("option").count()) > 1,
						"the model list",
					);
					await model.selectOption("fake-tts-model");
					await page
						.getByTestId("align-model")
						.selectOption("fake-align-model");
					await page.getByTestId("narration-run").click();
					const outcome = await narrationOutcome(page, 60_000);
					assert.equal(outcome.state, "aligned", outcome.text);
					await settled(ctx);
					await openStep(page, "subtitles");
					await page.getByTestId("subtitles-build").click();
					const s = await wait(
						ctx,
						(x) => segs(x.doc, "trk_subtitle").length > 0,
						"the subtitles",
					);
					await settled(ctx);
					const voice = segs(s.doc, "trk_narration")[0];
					assert.ok(voice);
					assert.ok(
						endOf(voice) >= 45_000_000,
						`a short of 45 s or more, not ${endOf(voice) / 1e6}`,
					);
					return `narration ${endOf(voice) / 1e6}s, ${segs(s.doc, "trk_subtitle").length} subtitles`;
				},
			},
			{
				id: "music",
				async run(ctx) {
					const { page } = ctx;
					await openStep(page, "bgm");
					const lay = page.getByTestId("bgm-default");
					assert.equal(await lay.innerText(), "기본 음악 넣기");
					const hint = await page.getByTestId("bgm-hint").innerText();
					assert.match(hint, new RegExp(`기본 음악은 ${o.names.music}입니다`));
					assert.match(hint, /처음 한 번 인터넷에서 받습니다/);
					await ctx.shot("04a-music-offered.png");
					const before = await snapshot(ctx.daemon, id);
					o.source.wav = o.music;
					await lay.click();
					const s = await wait(
						ctx,
						(x) => segs(x.doc, "trk_bgm").length > 0,
						"the music",
					);
					const music = segs(s.doc, "trk_bgm");
					assert.ok(music.length > 1, "music shorter than the short repeats");
					assert.equal(music[0]?.at_us, 0);
					for (const [i, piece] of music.slice(1).entries())
						assert.equal(piece.at_us, endOf(music[i] as typeof piece));
					assert.equal(
						new Set(music.map((m) => m.asset_id)).size,
						1,
						"one file",
					);
					assert.equal(bgmFit(s.doc, frame)?.state, "fits");
					assert.equal(s.project.undo.length, before.project.undo.length + 1);
					assert.equal(s.project.undo.at(-1)?.label, "기본 음악");
					await settled(ctx);
					return `${o.names.music} laid ${music.length} times, 0..${endOf(music.at(-1) as (typeof music)[0]) / 1e6}s, one entry`;
				},
			},
			{
				id: "steps-done",
				async run(ctx) {
					const { page } = ctx;
					const undone = async () => {
						const left: string[] = [];
						for (const name of STEPS)
							if (
								(await page
									.getByTestId(`step-${name}`)
									.getAttribute("data-done")) !== "1"
							)
								left.push(name);
						return left;
					};
					await until(
						async () => (await undone()).length === 0,
						"all six steps to be done",
					);
					await ctx.shot("05a-six-steps-done.png");

					// a short that got longer: the music stops before it, and one press lets it go on
					await openStep(page, "script");
					await page.getByTestId("script-edit").click();
					await page
						.getByTestId("script-text")
						.fill([...SCRIPT, ADDED].join("\n"));
					await page.getByTestId("script-save").click();
					await page.getByTestId("narration-stale").waitFor();
					await page.getByTestId("narration-stale-run").click();
					const outcome = await narrationOutcome(page, 60_000);
					assert.equal(outcome.state, "aligned", outcome.text);
					await settled(ctx);
					await openStep(page, "bgm");
					const notice = page.getByTestId("bgm-fit-notice");
					await notice.waitFor();
					assert.equal(await notice.getAttribute("data-state"), "short");
					const before = await snapshot(ctx.daemon, id);
					await page.getByTestId("bgm-fit").click();
					const s = await wait(
						ctx,
						(x) => bgmFit(x.doc, frame)?.state === "fits",
						"the music to end with the short again",
					);
					const [was, now] = [before, s].map((x) => segs(x.doc, "trk_bgm"));
					assert.ok(was?.length && now?.length);
					assert.equal(now[0]?.id, was[0]?.id, "the same music goes on");
					assert.equal(s.project.undo.length, before.project.undo.length + 1);
					await settled(ctx);
					assert.equal(await notice.count(), 0);
					const end = (pieces: typeof now) =>
						`${pieces.length} pieces to ${endOf(pieces.at(-1) as (typeof now)[0]) / 1e6}s`;
					return `six steps done; one press takes the music from ${end(was)} to ${end(now)}`;
				},
			},
			{
				id: "next-short",
				async run(ctx) {
					// the library question was never asked, so it was not answered for the person
					assert.deepEqual(
						await ctx.daemon.json("/api/library/starter").then((x) => {
							const { answer, installed } = x as {
								answer: string | null;
								installed: number;
							};
							return { answer, installed };
						}),
						{ answer: null, installed: 2 },
					);
					o.source.requests.length = 0;
					ctx.page = home;
					id = (await createProject(ctx, "letterbox")).id;
					await ctx.page.getByTestId("short-steps").waitFor();
					await scriptAndTitle(ctx);
					const hint = ctx.page.getByTestId("card-sfx-hint");
					await until(
						async () => (await hint.innerText()).includes(o.names.chime),
						"the sound's name",
					);
					assert.ok(!(await hint.innerText()).includes("인터넷"));
					await ctx.page.getByTestId("card-sfx-library").click();
					await wait(
						ctx,
						(x) => segs(x.doc, "trk_sfx").length === 1,
						"the card's sound",
					);
					assert.equal(o.source.requests.length, 0, "nothing is fetched again");
					return "both sounds are here: the next short takes them without the network";
				},
			},
		],
	});
}
