// The 게시 panel on the screen (#947 row 39): one run of publishpanel-scenario.ts against a real daemon (fake platform server,
// fake tokens, no real service reachable) and headless Chromium, then one test per feature that passes only when its step
// passed. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1. macOS only (the tokens go to the keychain).
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	CANARY,
	startFakePlatforms,
} from "../../../packages/core/publishing/test/fake-platform-server.ts";
import { recordingBrowser } from "../../../packages/core/publishing/test/recording-browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runPublishPanelScenario } from "./publishpanel-scenario.ts";

setDefaultTimeout(300_000);

const SERVICE = `fishcut-test-publish-panel-${process.pid}-${Date.now()}`;
const temps: string[] = [];
afterAll(() => {
	if (process.platform === "darwin")
		for (let i = 0; i < 20; i++)
			if (
				Bun.spawnSync(["security", "delete-generic-password", "-s", SERVICE], {
					stdout: "ignore",
					stderr: "ignore",
				}).exitCode !== 0
			)
				break;
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutpubpanel."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const fake = startFakePlatforms();
		const browser = recordingBrowser(tmp);
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_PROJECTS_DIR: join(tmp, "projects"),
				FISHCUT_BROWSER: browser.program,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_API_BASE_YOUTUBE: fake.url,
				FISHCUT_API_BASE_INSTAGRAM: fake.url,
				FISHCUT_API_BASE_TIKTOK: fake.url,
				FISHCUT_API_BASE_DRIVE: fake.url,
				FISHCUT_PUBLISH_POLL_MS: "0",
				FISHCUT_SLEEP_HOLD: "off",
				FISHCUT_KEYCHAIN_SERVICE: SERVICE,
				FISHCUT_YOUTUBE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
				FISHCUT_YOUTUBE_CLIENT_SECRET: CANARY.ytSecret,
				FISHCUT_INSTAGRAM_APP_ID: "123456789",
				FISHCUT_INSTAGRAM_CONFIG_ID: "987654321",
				FISHCUT_INSTAGRAM_APP_SECRET: CANARY.igSecret,
				FISHCUT_TIKTOK_CLIENT_KEY: "tt-key-1",
				FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
			},
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runPublishPanelScenario({
				daemon,
				outDir,
				secrets: Object.values(CANARY),
				modes: fake.modes,
				opened: browser,
				browse: async (authorizeUrl) => {
					const hop = await fetch(authorizeUrl, { redirect: "manual" });
					await fetch(hop.headers.get("location") ?? "");
				},
			});
			console.log(reportLines(r, outDir).join("\n"));
			return r;
		} finally {
			await daemon.stop();
			fake.stop();
		}
	})();
	return running;
}

async function expectSteps(...ids: string[]): Promise<void> {
	const r = await report();
	for (const id of ids) {
		const step = r.steps.find((s) => s.id === id);
		expect(step, `step ${id} is in the scenario`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

// covers(ui): publish-panel
describe("the 게시 panel", () => {
	browserTest(
		"connect, pick the channel, edit the words (one step per edit), review, upload, see the history",
		() => expectSteps("publish-panel"),
	);
});

// covers(ui): publish-schedule
describe("publishing schedules in the 게시 panel", () => {
	browserTest(
		"native YouTube publishing and a cancelable Trial Reel with a reviewed local time",
		() => expectSteps("publish-schedule"),
	);
});
// covers(ui): publish-panel
describe("a publish that may or may not be out", () => {
	browserTest(
		"is not shown as a success; its record says the step, why, the service's numbers and not to send again",
		() => expectSteps("publish-uncertain"),
	);
});
// covers(ui): publish-drive
describe("Google Drive in the 게시 panel", () => {
	browserTest(
		"connect Drive from the panel: the daemon opens the sign-in, the account is shown, no token on the page",
		() => expectSteps("publish-drive"),
	);
});

// covers(ui): publish-metrics
describe("the numbers in the 게시 panel", () => {
	browserTest(
		"the numbers of a finished publish are read and shown; the ones a service does not give are named",
		() => expectSteps("publish-metrics"),
	);
});
