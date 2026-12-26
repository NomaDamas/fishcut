// 마스크, 크로마 키, 배경 채우기, 모션 블러 and the video edit jobs (CapCut식, #1169), the screen side: one run of
// picture-look-scenario.ts against a real daemon and headless Chromium, then one test per feature that passes only
// when its steps passed. The command side is apps/cli/test/picture-look.e2e.test.ts and picture-look.test.ts. Skips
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
import { runPictureLookScenario } from "./picture-look-scenario.ts";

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
		report = await runPictureLookScenario({
			daemon,
			workDir: join(tmp, "work"),
			outDir,
			vision:
				process.platform === "darwin" &&
				Number(
					Bun.spawnSync(["sw_vers", "-productVersion"])
						.stdout.toString()
						.split(".")[0],
				) >= 14,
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

// covers(ui): segment-mask
describe("the 마스크 sub-tab", () => {
	browserTest(
		"a shape card applies at once (one entry), a feather drag is one entry, 반전 and a new shape keep the rest, 초기화 takes it off, undo follows; 브러시 and 펜 are off",
		() => expectSteps("look-mask"),
	);
});

// covers(ui): segment-chroma-key
describe("크로마 키", () => {
	browserTest(
		"a colour pick turns it on (one entry) and the preview keys it; a 세기 drag is one entry",
		() => expectSteps("look-chroma"),
	);
});

// covers(ui): segment-backdrop
describe("배경 채우기", () => {
	browserTest(
		"색 and its colour are one entry each and the preview fills the canvas; 흐림 is one entry; 사진 is off with no picture",
		() => expectSteps("look-backdrop"),
	);
});

// covers(ui): segment-motion-blur
describe("모션 블러", () => {
	browserTest("a drag is one entry and ◆ puts a keyframe at the playhead", () =>
		expectSteps("look-motion"),
	);
});

// covers(ui): video-process
describe("영상 처리", () => {
	browserTest(
		"노이즈 감소 runs its job and swaps in the made asset as one entry, undo brings the old one back; 광학 흐름 is off on a 1x clip",
		() => expectSteps("look-process"),
	);
});

// covers(ui): video-remove-background
describe("자동 배경 제거", () => {
	browserTest(
		"macOS Vision swaps in a transparent WebM as one entry (off with its reason where there is no Vision)",
		() => expectSteps("look-remove"),
	);
});

// covers(ui): video-ai-edit
describe("AI 영상 편집 and 인물 보정", () => {
	browserTest(
		"off with the reason while no provider serves video_ai_edit",
		() => expectSteps("look-ai"),
	);
});
