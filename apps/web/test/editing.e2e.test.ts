// The basic-edit features driven through the screen (UI side of AC-5): one run of editing-scenario.ts against a
// real daemon and headless Chromium, then one test per feature group that passes only when the steps that drive
// that feature passed. Skips (with a warning) when Chromium or Electron is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runEditingScenario } from "./editing-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutedit."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web, FISHCUT_OUTPUT_DIR: join(tmp, "results") },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runEditingScenario({
				daemon,
				workDir: join(tmp, "work"),
				outDir,
			});
			console.log(reportLines(r, outDir).join("\n"));
			return r;
		} finally {
			await daemon.stop();
		}
	})();
	return running;
}

/** Passes when every named step passed (and the steps before them, which set them up). */
async function expectSteps(...ids: string[]): Promise<void> {
	const r = await report();
	for (const id of ids) {
		const step = r.steps.find((s) => s.id === id);
		expect(step, `step ${id} is in the scenario`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

// covers(ui): track-add
describe("tracks", () => {
	browserTest(
		"the track buttons add a visual track on top and an audio track",
		() => expectSteps("open-project", "track-add"),
	);
});

// covers(ui): segment-move, undo-drag-one-entry
describe("drag a clip", () => {
	browserTest(
		"a mouse drag moves a clip in time and onto another track as one history entry",
		() => expectSteps("segment-move"),
	);
});

// covers(ui): undo-redo
describe("undo and redo", () => {
	browserTest(
		"the buttons and Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z undo and redo the drag",
		() => expectSteps("undo-redo"),
	);
});

// covers(ui): segment-trim
describe("trim", () => {
	browserTest("dragging either edge trims the clip, one entry each", () =>
		expectSteps("segment-trim"),
	);
});

// covers(ui): segment-split, preview-seek
describe("split", () => {
	browserTest(
		"the split button cuts the selected clip at the playhead the ruler set",
		() => expectSteps("segment-split"),
	);
});

// covers(ui): segment-delete
describe("delete", () => {
	browserTest(
		"the delete button and the Delete key remove the selected clip",
		() => expectSteps("segment-delete"),
	);
});

// covers(ui): layer-order
describe("layer order", () => {
	browserTest(
		"the layer buttons swap two visual tracks and the lanes reorder",
		() => expectSteps("layer-order"),
	);
});

// covers(ui): text-add
describe("text", () => {
	browserTest(
		"the text button adds text at the playhead and the inspector edits its content",
		() => expectSteps("text-add"),
	);
});

// covers(ui): text-style-preset
describe("text style preset", () => {
	browserTest("choosing a preset applies its props and keeps the content", () =>
		expectSteps("text-style-preset"),
	);
});

// covers(ui): subtitle-add
describe("subtitle", () => {
	browserTest(
		"the subtitle button adds a styled subtitle on the 자막 track",
		() => expectSteps("subtitle-add"),
	);
});

// covers(ui): transform-position, transform-scale, transform-rotation, transform-opacity
describe("transform", () => {
	browserTest("the inspector sets position, scale, rotation and opacity", () =>
		expectSteps("transform"),
	);
});

// covers(ui): keyframes
describe("keyframes", () => {
	browserTest(
		"the keyframe toggle and a value at another playhead time animate opacity",
		() => expectSteps("keyframes"),
	);
});

// covers(ui): insert-video, insert-image, insert-audio, media-append-main
describe("import media", () => {
	browserTest(
		"the file picker imports a video, an image and an audio file as one entry: the video and the image in a row on the main track, the sound at the playhead",
		() => expectSteps("insert-media"),
	);
});

// covers(ui): audio-volume, audio-fade
describe("sound", () => {
	browserTest("the inspector sets volume and fade in/out", () =>
		expectSteps("audio"),
	);
});

// covers(ui): ai-edit-undoable-in-ui, undo-ai-turn-one-entry
describe("AI turn", () => {
	browserTest(
		"two CLI batches of one AI turn undo with one click and redo with one click",
		() => expectSteps("ai-turn-undo"),
	);
});

// covers(ui): export-mp4
describe("export", () => {
	browserTest(
		"the export dialog's 내보내기 writes the video with picture and sound at the chosen size and frame rate, plus the sound file, and shows its path",
		() => expectSteps("export"),
	);
});

// covers(ui): export-dialog, export-cover
describe("export dialog", () => {
	browserTest(
		"the export button opens the dialog: its lists, ProRes into mov, the folding sound section and the estimate; 취소 writes nothing and 멈추기 stops a running export",
		() => expectSteps("export-dialog", "export"),
	);
});
