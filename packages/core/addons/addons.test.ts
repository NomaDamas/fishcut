// The addons contract (README.md): the addons folder, the keys, the audio-pack lookup, and the same answers from the Python
// side (addons.py, which gsap_pin.py and mix_audio.py read) on the same folders.
import { afterAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DATA_DIR_ENV, defaultDataDir } from "../data-folder.ts";
import { PROGRAM_BUILD_FILE, PROGRAM_ROOT } from "../program-root.ts";
import contract from "./addons.json" with { type: "json" };
import {
	ADDON_IDS,
	ADDONS_ENV,
	addonDir,
	addonInstallCommand,
	addonPinDir,
	addonsDir,
	audioPackDir,
	audioPackManifest,
	audioPackMissing,
	cliAdvice,
	hyperframesKey,
	libraryAudioFile,
	programCliName,
	terminalMenuItem,
	terminalMenuNote,
} from "./index.ts";

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fc-addons."));
	dirs.push(d);
	return d;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const SHA = "4d7fb63323c210683c8c9913c5260af881b75dc55b75b4b10eef82f35d3720e3";

/** A library folder with an index row, a pack.json for it and one file of `bytes` bytes. */
function library(withPack = true): { audio: string; rel: string } {
	const root = join(temp(), "library");
	const audio = join(root, "audio");
	mkdirSync(audio, { recursive: true });
	const rel = "audio/sfx/001_한글.wav";
	writeFileSync(
		join(audio, "index.jsonl"),
		`${JSON.stringify({ id: "sfx_001", kind: "sfx", path: rel })}\n`,
	);
	if (withPack)
		writeFileSync(
			join(audio, "pack.json"),
			JSON.stringify({
				tag: "assets-test-v1",
				sha256: SHA,
				files: [{ path: "sfx/001_한글.wav", byteLength: 4, sha256: SHA }],
			}),
		);
	return { audio, rel };
}

describe("the addons folder and keys", () => {
	test("FISHCUT_ADDONS_DIR, else <FISHCUT_DATA_DIR or ~/.fishcut>/addons", () => {
		expect(addonsDir({ [ADDONS_ENV]: "/x/addons", [DATA_DIR_ENV]: "/d" })).toBe(
			"/x/addons",
		);
		expect(addonsDir({ [DATA_DIR_ENV]: "/d" })).toBe("/d/addons");
		expect(addonsDir({ [DATA_DIR_ENV]: "  " })).toBe(
			join(defaultDataDir(), "addons"),
		);
		expect(addonsDir({})).toBe(join(homedir(), ".fishcut", "addons"));
		expect(
			addonDir("hyperframes", "0.9.16-abc", { [DATA_DIR_ENV]: "/d" }),
		).toBe("/d/addons/hyperframes/0.9.16-abc");
	});

	test("the data file names the same data folder as data-folder.ts", () => {
		expect(contract.data_dir_env).toBe(DATA_DIR_ENV);
		expect(contract.default_data_dir).toBe(basename(defaultDataDir()));
		expect(ADDON_IDS).toEqual(["hyperframes", "audio-pack"]);
	});

	test("the shipped pins give keys: HyperFrames from package.json + bun.lock, the audio pack from pack.json", () => {
		expect(hyperframesKey(addonPinDir("hyperframes"))).toMatch(
			/^\d+\.\d+\.\d+-[0-9a-f]{12}$/,
		);
		const pack = audioPackManifest(addonPinDir("audio-pack"));
		// a public export has no pack.json; this private checkout does
		if (pack) expect(pack.files.length).toBeGreaterThan(0);
		expect(hyperframesKey(temp())).toBeUndefined();
	});
});

describe("the audio pack lookup", () => {
	test("a row's file: the audio-pack addon first, then next to the index; nothing outside either", () => {
		const { audio, rel } = library();
		const addons = join(temp(), "addons");
		const env = { [ADDONS_ENV]: addons };
		const pack = audioPackDir(audio, env) as string;
		expect(pack).toBe(
			join(addons, "audio-pack", "assets-test-v1-4d7fb63323c2"),
		);
		expect(libraryAudioFile(audio, rel, env)).toBeUndefined();
		mkdirSync(join(audio, "sfx"));
		writeFileSync(join(audio, "sfx/001_한글.wav"), "here");
		expect(libraryAudioFile(audio, rel, env)).toBe(
			join(audio, "sfx/001_한글.wav"),
		);
		mkdirSync(join(pack, "sfx"), { recursive: true });
		writeFileSync(join(pack, "sfx/001_한글.wav"), "pack");
		expect(libraryAudioFile(audio, rel, env)).toBe(
			join(pack, "sfx/001_한글.wav"),
		);
		for (const bad of ["audio/../../x", "/etc/passwd", "audio/sfx/../../../x"])
			expect(libraryAudioFile(audio, bad, env)).toBeUndefined();
	});

	test("a folder without pack.json (a public export, 내 라이브러리) looks only next to its index", () => {
		const { audio, rel } = library(false);
		const env = { [ADDONS_ENV]: join(temp(), "addons") };
		expect(audioPackDir(audio, env)).toBeUndefined();
		mkdirSync(join(audio, "sfx"));
		writeFileSync(join(audio, "sfx/001_한글.wav"), "mine");
		expect(libraryAudioFile(audio, rel, env)).toBe(
			join(audio, "sfx/001_한글.wav"),
		);
		expect(audioPackMissing(audio, env)).toContain("has no shared audio pack");
	});

	test("installed: every pack file in the addon with its size; a link to the person's folder counts", () => {
		const { audio } = library();
		const env = { [ADDONS_ENV]: join(temp(), "addons") };
		const pack = audioPackDir(audio, env) as string;
		expect(audioPackMissing(audio, env)).toBe(
			`the shared audio pack assets-test-v1 is not installed in ${pack} (1 of 1 files missing or another size); install it with \`${programCliName()} library install\`, or link a folder that has it with \`${programCliName()} library link <folder>\``,
		);
		// the Fishcut CLI names the command it was run by (#2248)
		expect(audioPackMissing(audio, env, "fishcut")).toEndWith(
			"install it with `fishcut library install`, or link a folder that has it with `fishcut library link <folder>`",
		);
		const own = join(temp(), "own");
		mkdirSync(join(own, "sfx"), { recursive: true });
		writeFileSync(join(own, "sfx/001_한글.wav"), "abc");
		mkdirSync(pack, { recursive: true });
		symlinkSync(join(own, "sfx"), join(pack, "sfx"));
		expect(audioPackMissing(audio, env)).toContain(
			"1 of 1 files missing or another size",
		);
		writeFileSync(join(own, "sfx/001_한글.wav"), "abcd");
		expect(audioPackMissing(audio, env)).toBeNull();
	});
});

describe("the Python side (addons.py) answers the same", () => {
	test("addons folder, keys and file lookup on the same folders", () => {
		const { audio, rel } = library();
		const pinDir = join(temp(), "pin");
		mkdirSync(pinDir);
		for (const f of ["package.json", "bun.lock"])
			copyFileSync(join(addonPinDir("hyperframes"), f), join(pinDir, f));
		const cases: NodeJS.ProcessEnv[] = [
			{ [ADDONS_ENV]: join(temp(), "addons") },
			{ [DATA_DIR_ENV]: join(temp(), "data") },
			{ HOME: temp() },
		];
		for (const env of cases) {
			const pack = audioPackDir(audio, env) as string;
			mkdirSync(join(pack, "sfx"), { recursive: true });
			writeFileSync(join(pack, "sfx/001_한글.wav"), "pack");
			const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(PROGRAM_ROOT, "packages/core/addons"))})
import addons
from pathlib import Path
audio, rel, pin = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
print(json.dumps({
  "dir": str(addons.addons_dir()),
  "hf": str(addons.addon_dir("hyperframes", addons.hyperframes_key(pin))),
  "pack": str(addons.audio_pack_dir(audio)),
  "file": str(addons.library_audio_file(audio, rel)),
  "outside": addons.library_audio_file(audio, "audio/../../x"),
}))`;
			const run = Bun.spawnSync(["python3", "-c", code, audio, rel, pinDir], {
				env: { PATH: process.env.PATH, ...env },
			});
			expect(run.stderr.toString()).toBe("");
			const py = JSON.parse(run.stdout.toString());
			expect(py).toEqual({
				dir: addonsDir(env),
				hf: addonDir("hyperframes", hyperframesKey(pinDir) as string, env),
				pack,
				file: libraryAudioFile(audio, rel, env),
				outside: null,
			});
		}
	});
});

describe("how a hint spells the CLI of a program folder (#2278)", () => {
	/** A program folder as fishcut.app stages it: a build file (programBuild); a checkout has none. */
	const app = () => {
		const root = temp();
		writeFileSync(
			join(root, PROGRAM_BUILD_FILE),
			JSON.stringify({ git_sha: "abc", bun: "1.3.0" }),
		);
		return root;
	};

	test("fishcut.app says fishcut and where to get it, a checkout says ./fishcut", () => {
		expect(programCliName(app())).toBe("fishcut");
		expect(programCliName(temp())).toBe("./fishcut");
		expect(terminalMenuItem(app())).toBe("터미널 명령 설치…");
		expect(terminalMenuItem(temp())).toBeNull();
		expect(addonInstallCommand("audio-pack", programCliName(app()))).toBe(
			"fishcut library install",
		);
		expect(addonInstallCommand("hyperframes", programCliName(temp()))).toBe(
			"./fishcut addons install hyperframes",
		);
		expect(cliAdvice("fishcut library install", app())).toBe(
			"`fishcut library install` (install the terminal command first from the app menu: 터미널 명령 설치…)",
		);
		expect(cliAdvice("./fishcut library install", temp())).toBe(
			"`./fishcut library install`",
		);
		expect(terminalMenuNote(app())).toBe(
			" 터미널 명령이 없으면 앱 메뉴 「터미널 명령 설치…」로 먼저 만드세요.",
		);
		expect(terminalMenuNote(temp())).toBe("");
	});

	test("a build file that names no sha or bun is not an app", () => {
		const root = temp();
		writeFileSync(join(root, PROGRAM_BUILD_FILE), '{"git_sha":"abc"}');
		expect(programCliName(root)).toBe("./fishcut");
	});

	test("this program folder is a checkout in the tests, so the default is ./fishcut", () => {
		expect(addonInstallCommand("audio-pack")).toBe("./fishcut library install");
	});

	test("the Python side (provider scripts) spells it the same way, from the same contract", () => {
		expect(contract.program_build_file).toBe(PROGRAM_BUILD_FILE);
		const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(join(PROGRAM_ROOT, "packages/core/addons"))})
import addons
from pathlib import Path
print(json.dumps([addons.program_cli_name(Path(p)) for p in sys.argv[1:]] + [addons.install_command("audio-pack", Path(sys.argv[1]))]))`;
		const a = app();
		const c = temp();
		const run = Bun.spawnSync(["python3", "-c", code, a, c], {
			env: { PATH: process.env.PATH },
		});
		expect(run.stderr.toString()).toBe("");
		expect(JSON.parse(run.stdout.toString())).toEqual([
			programCliName(a),
			programCliName(c),
			addonInstallCommand("audio-pack", programCliName(a)),
		]);
	});
});
