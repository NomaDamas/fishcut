// What the screen does for a list-card project (#998): the frame is a composition frame, so the new-video screen
// does not list it yet (the start screen shows the layered frames only); a list-card project that was made with the
// CLI (composition clip on trk_screen, empty narration, music and sound tracks) opens through 기존 폴더 열기,
// plays in the preview and exports to an mp4, and the export leaves the document as it was. The clip is the web
// fixture's H.264 clip standing in for a rendered composition (the real composition build and render run in AC-9).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	createTrack,
	serializeDocument,
	type VideoDocument,
} from "@fishcut/core/document";
import { FFPROBE } from "@fishcut/core/ffmpeg";
import { findFrame } from "@fishcut/core/templates";
import { until } from "../../../scripts/proof/e2e/browser.ts";
import type { DaemonSession } from "../../../scripts/proof/e2e/daemon.ts";
import {
	runScenario,
	type ScenarioReport,
	type StepContext,
} from "../../../scripts/proof/e2e/scenario.ts";
import {
	createProject,
	fillOpenExisting,
	openEditorPage,
	snapshot,
} from "./edit-helpers.ts";
import { FIXTURE, writeFixtureProject } from "./fixture-project.ts";

/** Bound for a wait on app state under load; the test's own 300 s timeout still ends the run. */
const LOAD_BOUND_MS = 120_000;

export interface ListCardScenarioOptions {
	daemon: DaemonSession;
	workDir: string;
	outDir: string;
}

/** The fixture project with the tracks of the list-card frame: the clip on its composition track. */
function writeListCardProject(dir: string): VideoDocument {
	const frame = findFrame("list-card");
	if (!frame) throw new Error("the list-card frame is missing");
	const base = writeFixtureProject(dir);
	const clip = base.tracks.find((t) => t.id === "trk-video");
	if (!clip) throw new Error("the fixture has no clip track");
	const tracks = frame.tracks.map((t) =>
		t.role === "screen"
			? { ...clip, id: t.id, name: t.name }
			: createTrack({ id: t.id, type: t.type, name: t.name }),
	);
	const doc: VideoDocument = {
		...base,
		name: "list-card e2e",
		tracks,
		assets: base.assets.filter((a) => a.id === "clip"),
	};
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "document.json"), serializeDocument(doc));
	return doc;
}

export async function runListCardScenario(
	o: ListCardScenarioOptions,
): Promise<ScenarioReport> {
	const projectDir = join(o.workDir, "project");
	mkdirSync(o.workDir, { recursive: true });
	const doc = writeListCardProject(projectDir);
	let id = "";
	return runScenario({
		name: "list-card",
		url: await o.daemon.launchUrl(),
		daemon: o.daemon,
		outDir: o.outDir,
		viewport: { width: 1280, height: 800 },
		steps: [
			{
				id: "start-screen",
				async run(ctx: StepContext) {
					// the new-video screen offers list-card (one frame list) and makes a project of it with the frame's tracks
					const errs: string[] = [];
					ctx.page.on("pageerror", (e) => errs.push(String(e)));
					ctx.page.on("console", (m) => {
						if (m.type() === "error") errs.push(m.text());
					});
					const made = await createProject(ctx, "list-card").catch(
						async (e: Error) => {
							const shown = await ctx.page
								.locator("body")
								.innerText({ timeout: 1000 })
								.catch(() => "no page text");
							throw new Error(
								`${e.message}; the page says: ${shown}; errors: ${errs.join(" | ")}`,
							);
						},
					);
					const got = await snapshot(ctx.daemon, made.id);
					assert.equal(got.doc.frame, "list-card");
					assert.deepEqual(
						got.doc.tracks.map((t) => t.id),
						["trk_screen", "trk_narration", "trk_bgm", "trk_sfx"],
					);
					return `the start screen's list-card card made project ${made.id}: frame list-card, tracks ${got.doc.tracks.map((t) => t.id).join(", ")}, no composition started (it is built from the inputs and word times)`;
				},
			},
			{
				id: "open-project",
				async run(ctx: StepContext) {
					ctx.page = ctx.dashboard;
					await ctx.page.goto(await o.daemon.launchUrl());
					await fillOpenExisting(ctx, projectDir);
					ctx.page = await openEditorPage(ctx.page, () =>
						ctx.page.getByTestId("project-open").click(),
					);
					await ctx.page.getByTestId("editor").waitFor();
					id =
						(await ctx.page
							.getByTestId("editor")
							.getAttribute("data-project-id")) ?? "";
					assert.ok(id, "the editor shows a project id");
					const seg = ctx.page.locator('.tl-seg[data-segment-id="seg-clip"]');
					await seg.waitFor();
					assert.equal(
						await seg.getAttribute("data-duration-us"),
						String(doc.tracks[0]?.segments[0]?.duration_us),
					);
					const got = await snapshot(ctx.daemon, id);
					assert.deepEqual(
						got.doc.tracks.map((t) => t.id),
						["trk_screen", "trk_narration", "trk_bgm", "trk_sfx"],
					);
					return `list-card project ${id} open: the composition clip is on trk_screen, ${got.doc.tracks.length} tracks as the frame lists them`;
				},
			},
			{
				id: "play",
				async run(ctx: StepContext) {
					const canvas = ctx.page.getByTestId("preview-canvas");
					const drawn = async () =>
						Number(await canvas.getAttribute("data-drawn"));
					const clockUs = async () =>
						Number(await canvas.getAttribute("data-time-us"));
					const before = await drawn();
					const startUs = await clockUs();
					const toggle = ctx.page.getByTestId("play-toggle");
					await toggle.click();
					await until(
						async () => (await toggle.getAttribute("data-playing")) === "1",
						"playback to start",
					);
					// "plays" = the preview draws frames of distinct times while playback runs, whatever the machine's load. The clip
					// is 2 s and playback stops by itself at its end, so a slow machine can run out of clip before 15 frames are
					// drawn: when it stops, play again from the start and keep counting the distinct frames (data-frame) the canvas
					// shows, until 15 are seen or LOAD_BOUND_MS passes. Returns while playback still runs, so the pause click below
					// is the one that stops it.
					const seen = new Set<string>();
					await until(
						async () => {
							const frame = await canvas.getAttribute("data-frame");
							if (frame) seen.add(frame);
							const playing =
								(await toggle.getAttribute("data-playing")) === "1";
							if (!playing) {
								await toggle.click(); // reached the end: play again from the start
								return false;
							}
							return seen.size >= 15 && (await clockUs()) !== startUs;
						},
						"15 distinct frames to be drawn while playing",
						LOAD_BOUND_MS,
					);
					await toggle.click();
					await until(
						async () => (await toggle.getAttribute("data-playing")) === "0",
						"playback to pause",
					);
					const frames = (await drawn()) - before;
					assert.ok(
						seen.size >= 15,
						`only ${seen.size} distinct frames were drawn`,
					);
					return `played the composition clip: ${seen.size} distinct frames seen of ${frames} drawn`;
				},
			},
			{
				id: "export",
				async run(ctx: StepContext) {
					const before = await snapshot(ctx.daemon, id);
					await ctx.page.getByTestId("export").click();
					await ctx.page.getByTestId("export-start").click();
					const band = ctx.page.getByTestId("export-status");
					await band.waitFor();
					const status = await until(
						async () => {
							const v = await band.getAttribute("data-status");
							return v === "done" || v === "failed" ? v : undefined;
						},
						"the export to finish",
						180_000,
					);
					assert.equal(status, "done", await band.innerText());
					const file = (await band.getAttribute("data-file")) ?? "";
					assert.ok(existsSync(file), `${file} exists`);
					const probe = Bun.spawnSync([
						FFPROBE,
						"-v",
						"error",
						"-show_entries",
						"stream=codec_type,width",
						"-of",
						"json",
						file,
					]);
					const streams = (
						JSON.parse(probe.stdout.toString()) as {
							streams: { codec_type: string; width?: number }[];
						}
					).streams;
					assert.equal(
						streams.find((s) => s.codec_type === "video")?.width,
						FIXTURE.width,
					);
					assert.ok(streams.some((s) => s.codec_type === "audio"));
					const after = await snapshot(ctx.daemon, id);
					assert.equal(after.hash, before.hash, "export does not edit");
					return `export button -> ${file}, document unchanged`;
				},
			},
		],
	});
}

/** The project's document as the test wrote it (for a test that reads it back). */
export function readListCardDocument(dir: string): VideoDocument {
	return JSON.parse(readFileSync(join(dir, "document.json"), "utf8"));
}
