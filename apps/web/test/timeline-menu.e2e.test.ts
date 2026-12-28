// The timeline menu made CapCut식 (#1168), the screen side: one run of timeline-menu-scenario.ts against a real
// daemon and headless Chromium, then one test per feature that passes only when its steps passed. The command side
// is packages/core/commands/segment-tools.test.ts and apps/server/test/segment-media-jobs.test.ts. Skips (with a
// warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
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
import { runTimelineMenuScenario } from "./timeline-menu-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let report: ScenarioReport | undefined;

async function run(): Promise<void> {
	if (report) return;
	const tmp = mkdtempSync(join(tmpdir(), "fishcutmenu."));
	temps.push(tmp);
	const web = await buildWeb(join(tmp, "dist"));
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	try {
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		report = await runTimelineMenuScenario({
			daemon,
			workDir: join(tmp, "work"),
			outDir,
		});
		console.log(reportLines(report, outDir).join("\n"));
	} finally {
		await daemon.stop();
	}
}

async function expectSteps(...ids: string[]): Promise<void> {
	await run();
	if (!report) throw new Error("the scenario did not run");
	for (const id of ["setup", ...ids]) {
		const step = report.steps.find((s) => s.id === id);
		expect(step, `step ${id}`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

// covers(ui): timeline-menu
describe("timeline-menu", () => {
	browserTest(
		"video, audio, text and empty-area menus in CapCut식 groups and order, submenus, switched-off items with a reason, keys, Shift+F10, kept in the window, 범위",
		() => expectSteps("timeline-menu"),
	);
});

// covers(ui): timeline-menu-transform
describe("timeline-menu-transform", () => {
	browserTest("편집 > 좌우 반전 and 회전, one entry each", () =>
		expectSteps("timeline-menu-transform"),
	);
});

// covers(ui): timeline-menu-attributes
describe("timeline-menu-attributes", () => {
	browserTest(
		"특성 복사 and 특성 붙여넣기 carry the looks, not the content",
		() => expectSteps("timeline-menu-attributes"),
	);
});

// covers(ui): timeline-menu-clipboard
describe("timeline-menu-clipboard", () => {
	browserTest(
		"Cmd+C / Ctrl+V at the playhead, 잘라내기, 붙여넣기 in the empty area",
		() => expectSteps("timeline-menu-clipboard"),
	);
});

// covers(ui): timeline-menu-gaps
describe("timeline-menu-gaps", () => {
	browserTest("틈 닫기 and 모든 틈 닫기 from the empty area", () =>
		expectSteps("timeline-menu-gaps"),
	);
});

// covers(ui): timeline-menu-disable
describe("timeline-menu-disable", () => {
	browserTest("V and 조각 끄기 / 조각 켜기, the segment dimmed", () =>
		expectSteps("timeline-menu-disable"),
	);
});

// covers(ui): timeline-menu-extract-audio
describe("timeline-menu-extract-audio", () => {
	browserTest("오디오 추출 puts the clip's sound on an audio track", () =>
		expectSteps("timeline-menu-extract-audio"),
	);
});

// covers(ui): timeline-menu-crop
describe("timeline-menu-crop", () => {
	browserTest("화면 자르기 window, one entry on 확인", () =>
		expectSteps("timeline-menu-crop"),
	);
});

// covers(ui): timeline-menu-split-cuts
describe("timeline-menu-split-cuts", () => {
	browserTest("편집점으로 나누기 cuts the clip at its cut changes", () =>
		expectSteps("timeline-menu-split-cuts"),
	);
});

// covers(ui): timeline-menu-freeze
describe("timeline-menu-freeze", () => {
	browserTest("정지 화면 at the playhead", () =>
		expectSteps("timeline-menu-freeze"),
	);
});

// covers(ui): timeline-menu-reverse
describe("timeline-menu-reverse", () => {
	browserTest("거꾸로 재생 and back", () =>
		expectSteps("timeline-menu-reverse"),
	);
});

// covers(ui): timeline-menu-trim-replace
describe("timeline-menu-trim-replace", () => {
	browserTest("조각 다듬기 and 조각 교체", () =>
		expectSteps("timeline-menu-trim-replace"),
	);
});

// covers(ui): timeline-menu-export-segment
describe("timeline-menu-export-segment", () => {
	browserTest("고른 조각 내보내기 sends segment_id", () =>
		expectSteps("timeline-menu-export-segment"),
	);
});
