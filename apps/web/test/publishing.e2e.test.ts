// Publishing on the screen (#947 row 38; UI side): one run of publishing-scenario.ts against a real daemon (fake platform
// server, fake tokens, no real service reachable) and headless Chromium, then one test per feature that passes only when its
// step passed. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1. macOS only (the tokens go to the keychain).
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILT_IN_APPS_FILE_ENV } from "../../../packages/core/publishing/apps.ts";
import {
	CANARY,
	startFakePlatforms,
} from "../../../packages/core/publishing/test/fake-platform-server.ts";
import { startFakeRelay } from "../../../packages/core/publishing/test/fake-relay.ts";
import { recordingBrowser } from "../../../packages/core/publishing/test/recording-browser.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import {
	preparePublishing,
	runPublishingScenario,
} from "./publishing-scenario.ts";

setDefaultTimeout(300_000);

const SERVICE = `fishcut-test-publish-ui-${process.pid}-${Date.now()}`;
const BUILT_IN_ID = "5678-builtin.apps.googleusercontent.com";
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
		const tmp = mkdtempSync(join(tmpdir(), "fishcutpublish."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		const fake = startFakePlatforms({
			ttScopes: "user.info.basic,user.info.profile,video.upload",
		});
		const browser = recordingBrowser(tmp);
		// Instagram has no own app here either: it signs in through the auth relay (the real relay code, #1121)
		const relay = startFakeRelay(fake.url);
		// YouTube has no own app here: it takes the built-in app client of this "build" (#1120)
		const builtIn = join(tmp, "built-in-apps.json");
		writeFileSync(
			builtIn,
			JSON.stringify({
				youtube: {
					clientId: BUILT_IN_ID,
					clientSecret: CANARY.ytBuiltInSecret,
				},
			}),
		);
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_API_FAKE_ONLY: "1",
				// not registered: the settings show the YouTube terms where this key is taken
				YOUTUBE_DATA_API_KEY: "",
				FISHCUT_API_BASE_YOUTUBE: fake.url,
				FISHCUT_API_BASE_INSTAGRAM: fake.url,
				FISHCUT_API_BASE_TIKTOK: fake.url,
				FISHCUT_PUBLISH_POLL_MS: "0",
				FISHCUT_KEYCHAIN_SERVICE: SERVICE,
				FISHCUT_BROWSER: browser.program,
				[BUILT_IN_APPS_FILE_ENV]: builtIn,
				FISHCUT_AUTH_RELAY_URL: relay.url,
				FISHCUT_TIKTOK_CLIENT_KEY: "tt-key-1",
				FISHCUT_TIKTOK_CLIENT_SECRET: CANARY.ttSecret,
			},
		});
		try {
			const projectFolder = join(tmp, "short");
			mkdirSync(join(projectFolder, "exports"), { recursive: true });
			writeFileSync(
				join(projectFolder, "exports", "short.mp4"),
				new Uint8Array(40_000).map((_, i) => i % 251),
			);
			const options = {
				daemon,
				outDir: process.env.FISHCUT_E2E_OUT ?? join(tmp, "out"),
				secrets: Object.values(CANARY),
				projectFolder,
				opened: browser,
				builtInClientId: BUILT_IN_ID,
				browse: async (authorizeUrl: string) => {
					const hop = await fetch(authorizeUrl, { redirect: "manual" });
					await fetch(hop.headers.get("location") ?? "");
				},
			};
			await preparePublishing(options);
			const r = await runPublishingScenario(options);
			console.log(reportLines(r, options.outDir).join("\n"));
			return r;
		} finally {
			await daemon.stop();
			relay.stop();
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

// covers(ui): publish-connect
describe("a connected channel in the settings", () => {
	browserTest(
		"the connected channel and the apps' state are listed, no token or secret on the page",
		() => expectSteps("publish-connect"),
	);
	browserTest(
		"연결 해제 in a browser tab shows the CLI command; after it ran the channel is gone",
		() => expectSteps("publish-disconnect"),
	);
});

// covers(ui): publish-upload
describe("an upload in the settings", () => {
	browserTest(
		"the upload is listed as a finished publish record with its link",
		() => expectSteps("publish-upload"),
	);
});

// covers(ui): publish-built-in-app
describe("connecting with the built-in app client in the settings", () => {
	browserTest(
		"the settings say YouTube uses the built-in app client, show the own-app command, and connect without a key",
		() => expectSteps("publish-built-in-app"),
	);
});

// covers(ui): publish-auth-relay
describe("connecting Instagram through the auth relay in the settings", () => {
	browserTest(
		"Instagram says it uses the built-in app client through the relay; 연결 comes back by itself with no paste",
		() => expectSteps("publish-auth-relay"),
	);
});

// covers(ui): publish-tiktok-profile
describe("a TikTok channel's profile in the settings", () => {
	browserTest(
		"the bio, the 인증 배지 and the profile link show on the channel line, view only (#1871)",
		() => expectSteps("publish-tiktok-profile"),
	);
});

// covers(ui): publish-exposure-check
describe("an Instagram channel's exposure check in the settings", () => {
	browserTest(
		"노출 점검 shows where the settings are and keeps the day of 확인함 (#2203)",
		() => expectSteps("publish-exposure-check"),
	);
});
