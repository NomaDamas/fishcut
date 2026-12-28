// The read-only lists the 만들기 steps fill their controls from: the model catalog (`GET /api/models`) and a
// sound of the shared audio library (`GET /api/library/audio/:id`, its file only when this machine has it).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.ts";
import {
	findLibrarySound,
	LIBRARY_AUDIO_ENV,
	libraryAudioDirs,
	libraryInstallAdvice,
	libraryInstallHint,
	listLibrarySounds,
} from "../src/library.ts";

const root = mkdtempSync(join("/tmp", "fc-lib."));
const audio = join(root, "packages/core/library/audio");
let daemon: Daemon;
let token = "";
const saved = process.env[LIBRARY_AUDIO_ENV];

const api = (path: string) =>
	fetch(`${daemon.url}${path}`, {
		headers: { authorization: `Bearer ${token}` },
	});

beforeAll(() => {
	mkdirSync(join(audio, "sfx"), { recursive: true });
	writeFileSync(
		join(audio, "index.jsonl"),
		[
			{
				id: "sfx_026",
				kind: "sfx",
				name: "띠딩2",
				path: "audio/sfx/026_x.wav",
			},
			{
				id: "bgm_009",
				kind: "bgm",
				name: "gone",
				artist: "Someone",
				duration: 92.5,
				use_for: ["calm"],
				path: "audio/bgm/009.mp3",
			},
			{
				id: "sfx_040",
				kind: "sfx",
				name: "never used",
				tier: "never",
				path: "audio/sfx/040.wav",
			},
			{ id: "sfx_666", kind: "sfx", name: "escape", path: "../../etc/passwd" },
		]
			.map((e) => JSON.stringify(e))
			.join("\n"),
	);
	writeFileSync(join(audio, "sfx/026_x.wav"), "RIFF-not-really");
	process.env[LIBRARY_AUDIO_ENV] = audio;
	daemon = new Daemon({
		dataDir: join(root, "data"),
		socket: join(root, "d.sock"),
		webDir: join(root, "web"),
		gitSha: "test",
	});
	daemon.start();
	token = JSON.parse(
		readFileSync(join(root, "data/daemon.json"), "utf8"),
	).token;
});

afterAll(async () => {
	await daemon.stop();
	if (saved === undefined) delete process.env[LIBRARY_AUDIO_ENV];
	else process.env[LIBRARY_AUDIO_ENV] = saved;
	rmSync(root, { recursive: true, force: true });
});

describe("GET /api/models", () => {
	// 31087dafd: each capability endpoint is the corresponding subset of the complete catalog.
	test("every generated capability selection preserves the full matching model rows", async () => {
		const all = (await (await api("/api/models")).json()) as {
			models: { id: string; capability: string }[];
		};
		expect(all.models.length).toBeGreaterThan(0);
		for (const capability of new Set(all.models.map((m) => m.capability))) {
			const selected = (await (
				await api(`/api/models?capability=${encodeURIComponent(capability)}`)
			).json()) as typeof all;
			expect(selected.models).toEqual(
				all.models.filter((m) => m.capability === capability),
			);
		}
	});
	test("lists the catalog with voices; a capability narrows it", async () => {
		const all = (await (await api("/api/models")).json()) as {
			models: { id: string; capability: string; voices: { id: string }[] }[];
		};
		expect(all.models.map((m) => m.id)).toContain("whisper-large-v3-turbo");
		const tts = (await (
			await api("/api/models?capability=text_to_speech")
		).json()) as typeof all;
		expect(new Set(tts.models.map((m) => m.capability))).toEqual(
			new Set(["text_to_speech"]),
		);
		const preset = tts.models.find(
			(m) => m.id === "qwen3-tts-customvoice-1.7b",
		);
		expect(preset?.voices.map((v) => v.id)).toContain("sohee");
	});
});

describe("audio library", () => {
	test("a listed sound with its file: available, served", async () => {
		const res = await api("/api/library/audio/sfx_026");
		const body = (await res.json()) as {
			available: boolean;
			url: string;
			file_name: string;
			name: string;
		};
		expect(body.available).toBe(true);
		expect(body).toMatchObject({ listed: true });
		expect(body.name).toBe("띠딩2");
		expect(body.file_name).toBe("sfx_026-026_x.wav");
		const file = await api(body.url);
		expect(file.status).toBe(200);
		expect(await file.text()).toBe("RIFF-not-really");
	});

	test("listed but not on this machine: unavailable, the file is a 404 naming the install", async () => {
		const body = (await (await api("/api/library/audio/bgm_009")).json()) as {
			available: boolean;
			url: string | null;
		};
		expect(body.available).toBe(false);
		expect(body.url).toBeNull();
		const file = await api("/api/library/audio/bgm_009/file");
		expect(file.status).toBe(404);
		// this daemon runs from a checkout: its own spelling, not the app's (#2278)
		expect(
			((await file.json()) as { error: { message: string } }).error.message,
		).toContain("`./fishcut library install`");
	});

	test("the list says how this daemon's program folder spells the install command (#2278)", async () => {
		const body = (await (await api("/api/library/audio")).json()) as {
			install: { command: string; menu: string | null };
		};
		expect(body.install).toEqual({
			command: "./fishcut library install",
			menu: null,
		});
	});

	test("fishcut.app's daemon names fishcut and the app menu that makes it (#2278)", () => {
		const app = mkdtempSync(join(tmpdir(), "fc-app-"));
		try {
			writeFileSync(
				join(app, "build.json"),
				JSON.stringify({ git_sha: "abc", bun: "1.3.0" }),
			);
			expect(libraryInstallHint(app)).toEqual({
				command: "fishcut library install",
				menu: "터미널 명령 설치…",
			});
			expect(libraryInstallAdvice(app)).toBe(
				"`fishcut library install` (install the terminal command first from the app menu: 터미널 명령 설치…)",
			);
		} finally {
			rmSync(app, { recursive: true, force: true });
		}
	});

	// covers(command): audio-library
	test("the list: music and sound effects once each, never-tier left out, whether this machine has the file", async () => {
		const body = (await (await api("/api/library/audio")).json()) as {
			sounds: {
				id: string;
				kind: string;
				name: string;
				artist: string;
				duration_us: number;
				use_for: string[];
				available: boolean;
			}[];
		};
		expect(body.sounds.map((s) => s.id)).toEqual([
			"sfx_026",
			"bgm_009",
			"sfx_666",
		]);
		expect(body.sounds[0]).toMatchObject({ kind: "sfx", available: true });
		expect(body.sounds[1]).toMatchObject({
			kind: "bgm",
			name: "gone",
			artist: "Someone",
			duration_us: 92_500_000,
			use_for: ["calm"],
			available: false,
		});
		expect(body.sounds[2]?.available).toBe(false);
		expect(listLibrarySounds([join(root, "nowhere")])).toEqual([]);
	});

	// 31087dafd: listing and resolving one sound agree when only some indexed copies are installed.
	test("a sound listed in multiple catalogues appears once and resolves to the first installed copy", () => {
		for (let mask = 0; mask < 8; mask++) {
			const dirs = [0, 1, 2].map((i) => {
				const dir = join(root, `sounds-${mask}-${i}`, "audio");
				mkdirSync(dir, { recursive: true });
				const entry = {
					id: "fixture",
					name: `Title ${i}`,
					kind: "sfx",
					path: "audio/fixture.wav",
					duration: (i + 1) / 2,
				};
				writeFileSync(join(dir, "index.jsonl"), JSON.stringify(entry));
				if (mask & (1 << i))
					writeFileSync(join(dir, "fixture.wav"), `recording ${i}`);
				return dir;
			});
			const expected = dirs.filter((_, i) => mask & (1 << i))[0];
			expect(listLibrarySounds(dirs)).toMatchObject([
				{
					id: "fixture",
					name: "Title 0",
					duration_us: 500_000,
					available: Boolean(expected),
				},
			]);
			const resolved = findLibrarySound("fixture", dirs);
			expect(resolved?.file).toBe(
				expected ? join(expected, "fixture.wav") : null,
			);
			if (resolved?.file)
				expect(readFileSync(resolved.file, "utf8")).toBe(
					`recording ${dirs.indexOf(expected ?? "")}`,
				);
		}
	});
	test("unknown ids and paths out of the library are never served", async () => {
		const unknown = await api("/api/library/audio/nope");
		expect(unknown.status).toBe(200);
		expect(await unknown.json()).toMatchObject({
			listed: false,
			available: false,
			url: null,
		});
		expect((await api("/api/library/audio/sfx_666/file")).status).toBe(404);
		expect(findLibrarySound("../x", [audio])).toBeUndefined();
		expect(findLibrarySound("sfx_666", [audio])?.file).toBeNull();
	});

	// #2238: the shared pack's files are an addon in the data folder; the index (and its tier, name) stays in the program folder
	test("a row's file comes from the audio-pack addon of the pack.json next to the index, then from next to the index", () => {
		const library = join(root, "addon-program", "audio");
		mkdirSync(join(library, "sfx"), { recursive: true });
		writeFileSync(
			join(library, "index.jsonl"),
			[
				{
					id: "sfx_001",
					kind: "sfx",
					name: "원본 이름",
					path: "audio/sfx/001.wav",
				},
				{
					id: "sfx_002",
					kind: "sfx",
					name: "never",
					tier: "never",
					path: "audio/sfx/002.wav",
				},
			]
				.map((e) => JSON.stringify(e))
				.join("\n"),
		);
		writeFileSync(
			join(library, "pack.json"),
			JSON.stringify({
				tag: "assets-test-v1",
				sha256: "a".repeat(64),
				files: [
					{ path: "sfx/001.wav", byteLength: 4 },
					{ path: "sfx/002.wav", byteLength: 4 },
				],
			}),
		);
		const env = { FISHCUT_ADDONS_DIR: join(root, "addon-data", "addons") };
		const pack = join(
			env.FISHCUT_ADDONS_DIR,
			"audio-pack",
			`assets-test-v1-${"a".repeat(12)}`,
		);
		expect(findLibrarySound("sfx_001", [library], env)?.file).toBeNull();
		writeFileSync(join(library, "sfx/001.wav"), "here");
		expect(findLibrarySound("sfx_001", [library], env)?.file).toBe(
			join(library, "sfx/001.wav"),
		);
		mkdirSync(join(pack, "sfx"), { recursive: true });
		writeFileSync(join(pack, "sfx/001.wav"), "pack");
		writeFileSync(join(pack, "sfx/002.wav"), "pack");
		expect(findLibrarySound("sfx_001", [library], env)).toMatchObject({
			name: "원본 이름",
			file: join(pack, "sfx/001.wav"),
		});
		expect(listLibrarySounds([library], env)).toMatchObject([
			{ id: "sfx_001", name: "원본 이름", available: true },
		]);
	});

	test("a git worktree also looks in its main checkout's library", () => {
		const main = join(root, "main");
		const wt = join(root, "wt");
		mkdirSync(join(main, ".git/worktrees/wt"), { recursive: true });
		mkdirSync(wt, { recursive: true });
		writeFileSync(
			join(wt, ".git"),
			`gitdir: ${join(main, ".git/worktrees/wt")}\n`,
		);
		expect(libraryAudioDirs({}, wt)).toEqual([
			join(wt, "packages/core/library/audio"),
			join(main, "packages/core/library/audio"),
		]);
		expect(libraryAudioDirs({ [LIBRARY_AUDIO_ENV]: audio }, wt)).toEqual([
			audio,
		]);
		expect(libraryAudioDirs({}, main)).toEqual([
			join(main, "packages/core/library/audio"),
		]);
	});
});
