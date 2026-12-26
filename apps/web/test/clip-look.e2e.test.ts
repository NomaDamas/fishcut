// 속도, 곡선 속도, 혼합 모드, 조정 and 키프레임 곡선 through the screen (#1160): one run of clip-look-scenario.ts against
// a real daemon and headless Chromium, then one test per feature that passes only when its steps passed. The command
// side is packages/core/commands/speed-adjust-blend.test.ts and apps/cli/test/speed-adjust-blend.e2e.test.ts. Skips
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
import { runClipLookScenario } from "./clip-look-scenario.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let report: ScenarioReport | undefined;

async function run(): Promise<void> {
	if (report) return;
	const tmp = mkdtempSync(join(tmpdir(), "fishcutlook."));
	temps.push(tmp);
	const web = await buildWeb(join(tmp, "dist"));
	const daemon = await startDaemon({
		attach: false,
		env: { FISHCUT_WEB_DIR: web },
	});
	try {
		const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
		report = await runClipLookScenario({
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

// covers(ui): segment-speed
describe("the 속도 tab: 표준", () => {
	browserTest(
		"a typed speed, a typed length and a slider step change the length, one entry each; 음높이 유지 (표준 only) turns off and on; 초기화",
		() => expectSteps("segment-speed"),
	);
});

// covers(ui): segment-speed-curve
describe("the 속도 tab: 곡선", () => {
	browserTest(
		"8 cards; a preset, a dragged point and a removed point, one entry each; 사용자 지정 and + at the playhead; 없음 takes the curve away",
		() => expectSteps("segment-speed-curve"),
	);
});

// covers(ui): segment-speed-effect
describe("the 속도 tab: 속도 효과", () => {
	browserTest(
		"an effect sets its ramp in one entry and the preview flashes in the fast middle; 초기화 takes both away",
		() => expectSteps("segment-speed-effect"),
	);
});

// covers(ui): segment-blend
describe("혼합 모드 in 기본", () => {
	browserTest("the blend mode list sets and clears the mode, one entry", () =>
		expectSteps("segment-blend"),
	);
});

// covers(ui): segment-adjust
describe("the 조정 tab", () => {
	browserTest(
		"15 sliders in the CapCut식 ranges; typed adjustments turn the preview grey (the per-pixel path), grain, a keyframe, the section's 초기화 and 자동 조정 as one entry each",
		() => expectSteps("segment-adjust"),
	);
});

// covers(ui): keyframe-easing
describe("keyframe diamonds on the selected clip", () => {
	browserTest(
		"the diamonds sit at their keyframes; a drag moves them, the right-click menu's quick curve and the 곡선 프리셋 window set a curve, one entry each",
		() => expectSteps("keyframe-easing"),
	);
});

// covers(ui): keyframe-value-graph
describe("the value graph inside the clip", () => {
	browserTest(
		"the menu (and Alt+K) shows the graph in a taller row; a bezier handle and a keyframe point are dragged, one entry each",
		() => expectSteps("keyframe-easing", "keyframe-value-graph"),
	);
});

// covers(ui): keyframe-copy-delete
describe("keyframe < ◇ >, 사본 and 삭제", () => {
	browserTest(
		"< steps to the keyframes; 사본 and Cmd+V paste at the playhead; Delete on a picked diamond and the menu's 삭제 take one away",
		() =>
			expectSteps(
				"keyframe-easing",
				"keyframe-value-graph",
				"keyframe-copy-delete",
			),
	);
});

// covers(ui): timeline-menu-value-graph
describe("the clip's timeline menu: 값 그래프", () => {
	browserTest(
		"a right-click on the clip body opens the clip menu and no keyframe menu; 값 그래프 보기 and 숨기기 toggle the graph like Alt+K",
		() =>
			expectSteps(
				"keyframe-easing",
				"keyframe-value-graph",
				"keyframe-copy-delete",
				"clip-menu-value-graph",
			),
	);
});

// covers(ui): timeline-menu-speed-effect
describe("the clip's timeline menu: 속도 효과", () => {
	browserTest(
		"속도 효과 > an effect is one entry and is checked after; 없음 takes it away",
		() => expectSteps("clip-menu-speed-effect"),
	);
});

describe("the AI 화풍 tab", () => {
	browserTest("with no provider the tab says so and its controls are off", () =>
		expectSteps("ai-restyle"),
	);
});
