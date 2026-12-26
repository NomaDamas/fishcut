// Editing by hand (#1001, UI side of AC-5): one run of handling-scenario.ts against a real daemon and headless
// Chromium, the way a person works in the first minutes (drops from the desktop, keys, nudges, the wheel, text
// on the preview), then one test per feature group that passes only when the steps that drive it passed. Skips
// (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runHandlingScenario } from "./handling-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
/** The scenario runs once, for the first test that asks; the others read its report. */
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcuthands."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const daemon = await startDaemon({
			attach: false,
			env: { FISHCUT_WEB_DIR: web },
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runHandlingScenario({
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

// covers(ui): insert-video, insert-image
describe("files dropped from the desktop", () => {
	browserTest(
		"a file dropped on the timeline or the preview goes on the main track (the first at 0, the next at the edge nearest the pointer or the playhead)",
		() => expectSteps("empty-export", "drop-timeline", "drop-preview"),
	);
});

// covers(ui): export-mp4
describe("the export button", () => {
	browserTest(
		"is off while the project has nothing to export, on once it has",
		() => expectSteps("empty-export", "drop-timeline"),
	);
});

// covers(ui): segment-split
describe("split key", () => {
	browserTest("S splits the selected segment at the playhead", () =>
		expectSteps("split-key"),
	);
});

// covers(ui): transform-position, undo-drag-one-entry
describe("arrow-key nudges", () => {
	browserTest(
		"arrows nudge the selected picture; a run of presses is one entry, a pause starts a new one",
		() => expectSteps("nudge"),
	);
	browserTest(
		"a focused tab keeps its arrows, Home and End while a picture is selected (#1234)",
		() => expectSteps("tab-keys"),
	);
	browserTest(
		"a focused radio keeps its arrows and a switch turns with Enter while a picture is selected (#1234)",
		() => expectSteps("control-keys"),
	);
});

// covers(ui): preview-seek
describe("keys without a selection", () => {
	browserTest(
		"Escape clears the selection, then Left and Right step a frame",
		() => expectSteps("frame-keys", "lane-click"),
	);
});

// covers(ui): transform-opacity
describe("keys typed into a field", () => {
	browserTest(
		"stay in the field (Backspace never deletes the segment), and Enter hands them back",
		() => expectSteps("keys-in-fields"),
	);
});

describe("timeline zoom", () => {
	browserTest("Cmd/Ctrl + wheel zooms the timeline", () =>
		expectSteps("wheel-zoom"),
	);
});

// covers(ui): text-add
describe("text on the preview", () => {
	browserTest(
		"double-click edits the words on the preview (one entry, Escape drops); the text font leaves the screen's labels alone",
		() => expectSteps("text-on-preview"),
	);
});

// covers(ui): text-add
describe("the 문구 box in 속성 (#1010)", () => {
	browserTest(
		"Escape drops the typing and leaves the box, Cmd+Enter sends it as one entry",
		() => expectSteps("text-field-keys"),
	);
});

// covers(ui): insert-image
describe("a dropped file that is no media (#1010)", () => {
	browserTest(
		"is turned away in words before it is copied into the project",
		() => expectSteps("drop-unsupported"),
	);
});

// covers(ui): preview-seek
describe("a click under the playhead line (#1010)", () => {
	browserTest(
		"selects the clip there instead of being swallowed by the line's grab band",
		() => expectSteps("click-under-playhead"),
	);
});

// covers(ui): insert-image, insert-video
describe("files in a frame project", () => {
	browserTest(
		"a picture from 에셋 and a dropped clip are fitted to the frame's screen region, one after another on its screen track (the main track)",
		() => expectSteps("frame-project-media"),
	);
});
