// The audio waveform view and a video's own sound (#1177), driven through the screen: a real daemon serves the built
// app and a real headless Chromium works a blank project with a 4 s clip that has a tone and a tone file on an audio
// track. The clip's sound band (its waveform under the frame previews, lower after the volume goes down), the volume
// line on the video (its dB beside it while held, one entry, the inspector's command) and its fade handle, then
// 오디오 파형 크기 60% and 100% from the main track's ... menu (the band grows; at 100% the video shows only its
// waveform), no document change.
// audio-wave.e2e.test.ts maps the steps to feature ids.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Segment, VideoDocument } from "@fishcut/core/document";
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
	mouseDrag,
	pxPerSecond,
	type Snapshot,
	seg,
	settledScreen,
	snapshot,
	untilDaemon,
} from "./edit-helpers.ts";
import { ffmpeg } from "./music-stage-scenario.ts";

export interface AudioWaveScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

const segments = (doc: VideoDocument): Segment[] =>
	doc.tracks.flatMap((t) => t.segments);
const ofKind = (doc: VideoDocument, kind: string) =>
	segments(doc).filter(
		(s) =>
			(doc.assets.find((a) => a.id === s.asset_id)?.kind ?? s.kind) === kind,
	);
const trackOf = (doc: VideoDocument, id: string) =>
	doc.tracks.find((t) => t.segments.some((s) => s.id === id));

export async function runAudioWaveScenario(
	o: AudioWaveScenarioOptions,
): Promise<ScenarioReport> {
	mkdirSync(o.workDir, { recursive: true });
	// a loud tone that steps up and down, so the waveform has a shape
	const clip = ffmpeg(join(o.workDir, "clip.mp4"), [
		"-f",
		"lavfi",
		"-i",
		"color=c=teal:s=360x640:r=30:d=4",
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=330:duration=4,volume='if(lt(mod(t,1),0.5),1,0.3)':eval=frame",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		"-c:a",
		"aac",
		"-shortest",
	]);
	const tone = ffmpeg(join(o.workDir, "tone.wav"), [
		"-f",
		"lavfi",
		"-i",
		"sine=frequency=220:duration=5",
	]);
	let id = "";
	let videoId = "";
	let toneId = "";
	const snap = (ctx: StepContext) => snapshot(ctx.daemon, id);
	const wait = (ctx: StepContext, ok: (s: Snapshot) => boolean, what: string) =>
		untilDaemon(ctx.daemon, id, ok, what);
	const entries = (s: Snapshot) => s.project.undo.length;
	const videoOf = (s: Snapshot) =>
		segments(s.doc).find((x) => x.id === videoId);
	/** Filled pixels of a clip's waveform canvas (its ink): lower bars, less ink. */
	const ink = (ctx: StepContext, segmentId: string) =>
		seg(ctx.page, segmentId)
			.locator("canvas.tl-wave")
			.evaluate((el) => {
				const c = el as HTMLCanvasElement;
				const g = c.getContext("2d");
				if (!g) return 0;
				const d = g.getImageData(0, 0, c.width, c.height).data;
				let n = 0;
				for (let i = 3; i < d.length; i += 4) if ((d[i] ?? 0) > 0) n++;
				return n;
			});
	const select = async (ctx: StepContext, segmentId: string) => {
		const box = await seg(ctx.page, segmentId).boundingBox();
		assert.ok(box);
		// the top of the clip, clear of the sound band and its handles
		await ctx.page.mouse.click(box.x + box.width / 2, box.y + 6);
		await until(
			async () =>
				(await seg(ctx.page, segmentId).getAttribute("aria-selected")) ===
				"true",
			`${segmentId} selected`,
		);
		await ctx.page.mouse.move(5, 5);
	};

	return runScenario({
		name: "audio-wave",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1440, height: 900 },
		steps: [
			{
				id: "setup",
				async run(ctx) {
					id = (await createProject(ctx, "")).id;
					await importAndInsert(ctx.page, [clip, tone]);
					const s = await wait(
						ctx,
						(x) =>
							ofKind(x.doc, "video").length === 1 &&
							ofKind(x.doc, "audio").length === 1,
						"the clip and the tone on the timeline",
					);
					videoId = ofKind(s.doc, "video")[0]?.id ?? "";
					toneId = ofKind(s.doc, "audio")[0]?.id ?? "";
					await settledScreen(ctx.page, ctx.daemon, id);
					await ctx.page.getByTestId("zoom-fit").click();
					return `video ${videoId}, tone ${toneId}`;
				},
			},
			{
				id: "video-sound-band",
				async run(ctx) {
					const band = ctx.page.getByTestId(`sound-${videoId}`);
					await band.waitFor();
					assert.match((await band.getAttribute("class")) ?? "", /is-band/);
					await seg(ctx.page, videoId)
						.locator(".timeline-frame-previews")
						.waitFor();
					// the band along the bottom of the clip, under its frame previews
					const clipBox = await seg(ctx.page, videoId).boundingBox();
					const bandBox = await band.boundingBox();
					assert.ok(clipBox && bandBox);
					assert.ok(
						Math.abs(
							clipBox.y + clipBox.height - (bandBox.y + bandBox.height),
						) < 3,
						"at the bottom",
					);
					assert.ok(
						bandBox.height < clipBox.height * 0.6,
						"a band, not the clip",
					);
					// the waveform from the daemon's peaks (the same path as the sound clip's)
					const wave = band.getByTestId("waveform");
					await wave.waitFor({ timeout: 30_000 });
					assert.ok(Number(await wave.getAttribute("data-peaks")) > 0);
					await ctx.page
						.getByTestId(`sound-${toneId}`)
						.getByTestId("waveform")
						.waitFor({ timeout: 30_000 });
					const loud = await ink(ctx, videoId);
					assert.ok(loud > 0, "the band has a waveform");
					// the volume down by the inspector's command (-12 dB): the waveform reads lower
					const before = await snap(ctx);
					await select(ctx, videoId);
					await ctx.page.getByTestId("inspector-tab-audio").click();
					const field = ctx.page.getByTestId("field-volume");
					await field.fill("-12");
					await field.press("Enter");
					await wait(
						ctx,
						(x) =>
							entries(x) === entries(before) + 1 &&
							Math.abs(Number(videoOf(x)?.props.volume) - 0.251189) < 1e-3,
						"-12 dB on the video",
					);
					await until(
						async () => (await ink(ctx, videoId)) < loud * 0.9,
						"the band's waveform lower after -12 dB",
					);
					return `band at the clip's bottom (${Math.round(bandBox.height)} of ${Math.round(clipBox.height)} px); ink ${loud} -> ${await ink(ctx, videoId)} at -12 dB`;
				},
			},
			{
				id: "clip-volume-line",
				async run(ctx) {
					const s0 = await snap(ctx);
					const line = ctx.page.getByTestId(`volume-line-${videoId}`);
					await line.waitFor();
					const box = await line.boundingBox();
					assert.ok(box);
					const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
					await ctx.page.mouse.move(x, y);
					await ctx.page.mouse.down();
					await ctx.page.mouse.move(x, y - 8, { steps: 8 });
					// the dB beside the line while it is held
					const db = ctx.page.getByTestId("volume-db");
					await db.waitFor();
					const shown = await db.innerText();
					assert.match(shown, /^-?\d+\.\d dB$|^-?\d+\.\ddB$/);
					await ctx.page.mouse.up();
					await db.waitFor({ state: "detached" });
					const s1 = await wait(
						ctx,
						(x2) =>
							entries(x2) === entries(s0) + 1 &&
							Number(videoOf(x2)?.props.volume) > 0.2512,
						"the line dragged up on the video, one entry",
					);
					assert.equal(s1.project.undo.at(-1)?.label, "음량 바꾸기");
					// the fade in handle on the video's band, dragged 0.5 s: one entry
					const pps = await pxPerSecond(ctx.page);
					const handle = ctx.page.getByTestId(`fade-handle-in-${videoId}`);
					const hb = await handle.boundingBox();
					const bb = await ctx.page
						.getByTestId(`sound-${videoId}`)
						.boundingBox();
					assert.ok(hb && bb && hb.y >= bb.y - 1, "the handle on the band");
					await mouseDrag(ctx.page, handle, { dx: pps * 0.5 });
					const s2 = await wait(
						ctx,
						(x2) =>
							entries(x2) === entries(s1) + 1 &&
							Number(videoOf(x2)?.props.fade_in_us) > 300_000,
						"a fade in on the video, one entry",
					);
					await seg(ctx.page, videoId).getByTestId("fade-shape-in").waitFor();
					return `held line showed "${shown}", released at ${videoOf(s1)?.props.volume}; fade in ${videoOf(s2)?.props.fade_in_us} µs; one entry each`;
				},
			},
			{
				id: "audio-wave-size",
				async run(ctx) {
					const s0 = await snap(ctx);
					const mainTrack = trackOf(s0.doc, videoId)?.id ?? "";
					const sound = ctx.page.getByTestId(`sound-${videoId}`);
					const share = async () => {
						const c = await seg(ctx.page, videoId).boundingBox();
						const b = await sound.boundingBox();
						return c && b ? b.height / c.height : 0;
					};
					const at30 = await share();
					assert.ok(at30 > 0.2 && at30 < 0.4, `30% by default (${at30})`);
					const pick = async (size: number) => {
						await ctx.page.getByTestId(`track-menu-${mainTrack}`).click();
						const radio = ctx.page.getByTestId(`wave-size-${size}`);
						await radio.waitFor();
						await radio.check();
						await ctx.page.keyboard.press("Escape");
					};
					// the audio track's ... menu has the track height only (CapCut식)
					const audioTrack = trackOf(s0.doc, toneId)?.id ?? "";
					await ctx.page.getByTestId(`track-menu-${audioTrack}`).click();
					await ctx.page.getByTestId("track-height-default").waitFor();
					assert.equal(await ctx.page.getByTestId("wave-size-30").count(), 0);
					await ctx.page.keyboard.press("Escape");
					await pick(60);
					await until(
						async () => Math.abs((await share()) - 0.6) < 0.08,
						"the band at 60%",
					);
					await seg(ctx.page, videoId)
						.locator(".timeline-frame-previews")
						.waitFor();
					await pick(100);
					await until(
						async () =>
							!/is-band/.test((await sound.getAttribute("class")) ?? ""),
						"the video shows only its waveform",
					);
					assert.equal(
						await seg(ctx.page, videoId)
							.locator(".timeline-frame-previews")
							.count(),
						0,
					);
					assert.ok((await share()) > 0.9);
					await pick(30);
					await seg(ctx.page, videoId)
						.locator(".timeline-frame-previews")
						.waitFor();
					assert.equal(
						entries(await snap(ctx)),
						entries(s0),
						"a view setting: no history entry",
					);
					return `band ${at30.toFixed(2)} -> 0.6 -> the whole clip without frames -> back to 30%; the audio track's menu has no 파형 크기; no entry`;
				},
			},
		],
	});
}
