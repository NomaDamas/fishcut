// API keys and API models on the screen (#304; UI side): one run of apikeys-scenario.ts against a real daemon (fake
// keys, no real API reachable) and headless Chromium, then one test per feature that passes only when its step
// passed. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeKeyCheckServer } from "../../../packages/core/providers/test/fake-key-check-server.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runApiKeysScenario } from "./apikeys-scenario.ts";

setDefaultTimeout(300_000);

const SECRETS = ["tc-FAKE-ui-0001", "or-FAKE-ui-0003"];
const GOOD = "gi-FAKE-ui-good-0004";
const WRONG = "gi-FAKE-ui-wrong-0005";
const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutapikeys."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		// the free check goes to this fake GIPHY on 127.0.0.1; the daemon keeps keys in memory, not in the keychain
		const fake = startFakeKeyCheckServer(
			{ "/gi": GOOD },
			{ "/gi": { query: "api_key" } },
		);
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_API_CHECK_URL_GIPHY_API_KEY: `${fake.url}/gi?limit=1&q=ok`,
				GIPHY_API_KEY: "",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				TYPECAST_API_KEY: SECRETS[0] ?? "",
				OPENROUTER_API_KEY: SECRETS[1] ?? "",
				ELEVENLABS_API_KEY: "",
			},
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runApiKeysScenario({
				daemon,
				outDir,
				secrets: SECRETS,
				goodKey: GOOD,
				wrongKey: WRONG,
				checkCalls: () => fake.requests.length,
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

// covers(ui): api-keys-settings
describe("API keys in the settings", () => {
	browserTest(
		"the gear button and Cmd+, open the settings screen over the start screen; the key names and whether each is present are listed, never a value",
		() => expectSteps("api-keys-settings"),
	);
	browserTest(
		"switching to Settings keeps the editor mounted and prevents editing shortcuts from reaching it",
		() => expectSteps("settings-over-editor"),
	);
});

// covers(ui): api-key-connect
describe("registering an API key and checking its connection", () => {
	browserTest(
		"a key typed into the page is saved, checked with a free call (연결됨 / 확인 실패) and removed",
		() => expectSteps("api-key-connect"),
	);
});

// covers(ui): api-model-choice
describe("choosing an API model for the narration", () => {
	browserTest(
		"the model list offers API models, disables one whose key is missing and keeps the local default",
		() => expectSteps("api-model-choice"),
	);
});
