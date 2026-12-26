// The sound panel's 온라인 view and 기본 소리 묶음 (#1225), the screen side: one run of online-sounds-scenario.ts against a
// real daemon (pointed at the local fake Openverse, an empty library folder and a one-sound test pinned list) and
// headless Chromium, then one test per feature that passes only when its steps passed. The command side is
// apps/cli/test/online-sounds.e2e.test.ts. Skips (with a warning) when Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type FakeAudioSearch,
	startFakeAudioSearch,
	toneWav,
} from "../../../packages/core/providers/test/fake-audio-search.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import {
	reportLines,
	type ScenarioReport,
} from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runOnlineSoundsScenario } from "./online-sounds-scenario.ts";

setDefaultTimeout(300_000);

const STARTER_ID = "starter_bgm_sonata";
const temps: string[] = [];
let fake: FakeAudioSearch | undefined;
afterAll(() => {
	fake?.stop();
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

let running: Promise<ScenarioReport> | undefined;
function report(): Promise<ScenarioReport> {
	running ??= (async () => {
		const tmp = mkdtempSync(join(tmpdir(), "fishcutonline."));
		temps.push(tmp);
		const web = await buildWeb(join(tmp, "dist"));
		fake = startFakeAudioSearch();
		const emptyLibrary = join(tmp, "library-audio");
		mkdirSync(emptyLibrary);
		const list = join(tmp, "starter.json");
		writeFileSync(
			list,
			JSON.stringify({
				sounds: [
					{
						id: STARTER_ID,
						kind: "bgm",
						use_for: ["cinematic"],
						source: "openverse",
						// the fake's Wikimedia CC0 item; it serves toneWav() for every media path
						source_id: "d96f3587-c79d-4ad2-94f4-6871fd75bb05",
						via: "wikimedia_audio",
						sha256: createHash("sha256").update(toneWav()).digest("hex"),
						bytes: toneWav().length,
						duration_ms: 500,
						license_id: "CC0-1.0",
						license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
						title: "Piano Sonata",
						author: "Frederic Chopin",
						source_url: "https://commons.wikimedia.org/w/index.php?curid=1",
					},
				],
			}),
		);
		// its own daemon (never the Proof runner's): the fake source and the lists are part of this test
		const daemon = await startDaemon({
			attach: false,
			env: {
				FISHCUT_WEB_DIR: web,
				FISHCUT_LIBRARY_AUDIO_DIR: emptyLibrary,
				FISHCUT_STARTER_SOUNDS: list,
				FISHCUT_API_FAKE_ONLY: "1",
				FISHCUT_API_BASE_OPENVERSE: fake.base,
				FISHCUT_API_BASE_FREESOUND: fake.base,
				FISHCUT_API_BASE_COVERR_AUDIO: fake.base,
				FISHCUT_KEY_STORE: "memory",
				FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
				FREESOUND_API_KEY: "",
			},
		});
		try {
			const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
			const r = await runOnlineSoundsScenario({
				daemon,
				outDir,
				starterId: STARTER_ID,
			});
			console.log(reportLines(r, outDir).join("\n"));
			return r;
		} finally {
			await daemon.stop();
		}
	})();
	return running;
}

async function expectSteps(...ids: string[]): Promise<void> {
	const r = await report();
	for (const id of ["setup", ...ids]) {
		const step = r.steps.find((s) => s.id === id);
		expect(step, `step ${id} is in the scenario`).toBeDefined();
		expect(step?.status, `${id}: ${step?.detail}`).toBe("passed");
	}
}

// covers(ui): starter-sounds
describe("기본 소리 묶음", () => {
	browserTest(
		"asked once in the library list; 나중에 is kept; the empty list's 기본 소리 받기 takes them and + places one with its 출처 기록",
		() => expectSteps("starter-sounds"),
	);
});

// covers(ui): online-sound-insert
describe("the 온라인 view", () => {
	browserTest(
		"Openverse with its notice, Freesound off without a key, every allowed license with no toggle, a preview through the daemon, + at the playhead",
		() => expectSteps("online-search-insert"),
	);
});

// covers(ui): online-coverr-music
describe("Coverr music in the 온라인 view", () => {
	browserTest(
		"off without a key; with a key a 비상업 row per track and Coverr's clickable logo (white on dark, dark on light) under the results",
		() => expectSteps("online-search-insert", "online-coverr-music"),
	);
});
