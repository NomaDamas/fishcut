// 기본 소리 (#2812), the screen side: one run of default-sounds-scenario.ts against a real daemon that has no sounds and
// no key (the pins point at a local fake Openverse) and headless Chromium. The command side is
// apps/cli/test/online-sounds.e2e.test.ts and apps/server/test/default-sounds.test.ts. Skips (with a warning) when
// Chromium is missing, unless FISHCUT_E2E_REQUIRE=1.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import {
	startFakeAudioSearch,
	toneWav,
} from "../../../packages/core/providers/test/fake-audio-search.ts";
import { startFakeVisualSearch } from "../../../packages/core/providers/test/fake-visual-search.ts";
import { startDaemon } from "../../../scripts/proof/e2e/daemon.ts";
import { reportLines } from "../../../scripts/proof/e2e/scenario.ts";
import { browserTest } from "../../../scripts/proof/tests/e2e-tools.ts";
import { buildWeb } from "../build.ts";
import { runDefaultSoundsScenario } from "./default-sounds-scenario.ts";
import { REPO_ROOT } from "./edit-helpers.ts";

setDefaultTimeout(300_000);

const temps: string[] = [];
const sounds = startFakeAudioSearch();
const pictures = startFakeVisualSearch();
afterAll(() => {
	sounds.stop();
	pictures.stop();
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

const NAMES = { chime: "Test Chime", music: "Test Song" };
const CHIME = toneWav(1.5);
/** As long as the real default music, so a 45 s short plays it twice. */
const MUSIC = toneWav(25.6);

const pin = (
	id: string,
	kind: "bgm" | "sfx",
	default_for: "bgm" | "card_sfx",
	title: string,
	bytes: Uint8Array,
) => ({
	id,
	kind,
	default_for,
	use_for: ["test"],
	source: "openverse",
	// the fake's Wikimedia CC0 item; it serves `sounds.wav` for every media path
	source_id: "d96f3587-c79d-4ad2-94f4-6871fd75bb05",
	via: "wikimedia_audio",
	sha256: createHash("sha256").update(bytes).digest("hex"),
	bytes: bytes.length,
	duration_ms: Math.round(((bytes.length - 44) / 16_000) * 1000),
	license_id: "CC0-1.0",
	license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
	title,
	author: "Test Author",
	source_url: "https://commons.wikimedia.org/w/index.php?curid=1",
});

// covers(ui): default-sound
describe("기본 소리 on a machine that has none", () => {
	browserTest(
		"a letterbox short longer than its music gets through its six steps without a picked file",
		async () => {
			const tmp = mkdtempSync(join(tmpdir(), "fishcutdefault."));
			temps.push(tmp);
			// a real picture, so the fetch job's probe sees one
			const png = join(tmp, "still.png");
			const made = Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-y",
				"-f",
				"lavfi",
				"-i",
				"color=c=0x3a6ea5:s=90x160",
				"-frames:v",
				"1",
				png,
			]);
			if (made.exitCode !== 0) throw new Error(`ffmpeg: ${made.stderr}`);
			pictures.files = {
				...pictures.files,
				image: new Uint8Array(readFileSync(png)),
			};
			const emptyLibrary = join(tmp, "library-audio");
			mkdirSync(emptyLibrary);
			const list = join(tmp, "starter.json");
			writeFileSync(
				list,
				JSON.stringify({
					sounds: [
						pin("starter_sfx_test", "sfx", "card_sfx", NAMES.chime, CHIME),
						pin("starter_bgm_test", "bgm", "bgm", NAMES.music, MUSIC),
					],
				}),
			);
			const web = await buildWeb(join(tmp, "dist"));
			const daemon = await startDaemon({
				attach: false,
				env: {
					FISHCUT_WEB_DIR: web,
					FISHCUT_LIBRARY_AUDIO_DIR: emptyLibrary,
					FISHCUT_STARTER_SOUNDS: list,
					FISHCUT_API_FAKE_ONLY: "1",
					FISHCUT_API_BASE_OPENVERSE: sounds.base,
					FISHCUT_API_BASE_OPENVERSE_IMAGES: pictures.base,
					FISHCUT_KEY_STORE: "memory",
					FISHCUT_KEYCHAIN_SERVICE: "fishcut-test-nothing-here",
					FISHCUT_PROVIDER_MODULES: join(
						REPO_ROOT,
						"packages/core/providers/test/fake-speech.ts",
					),
				},
			});
			try {
				const outDir = process.env.FISHCUT_E2E_OUT ?? join(tmp, "out");
				const report = await runDefaultSoundsScenario({
					daemon,
					outDir,
					source: sounds,
					chime: CHIME,
					music: MUSIC,
					names: NAMES,
				});
				const lines = reportLines(report, outDir);
				console.log(lines.join("\n"));
				expect(report.status, lines.at(-1)).toBe("pass");
			} finally {
				await daemon.stop();
			}
		},
	);
});
