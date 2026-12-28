// The shared audio pack's install, link and check (audio-pack.ts, #2265): what scripts/tools/tests/test_library_pack.py
// held for the Python install before it moved here. A new data folder installs and repeats offline, the person's audio
// is never replaced, the archive is read as pinned regular files only, and the release comes only from the private
// repository. The fixture's archives are written here (PAX names, as library_pack.py writes them); one test also
// installs an archive that library_pack.py itself built, when python3 is there.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DATA_DIR_ENV } from "../data-folder.ts";
import { PROGRAM_ROOT } from "../program-root.ts";
import {
	AUDIO_PACK_REPOSITORY,
	AudioPackError,
	checkPack,
	type Gh,
	installPack,
	linkPack,
	type PackManifest,
	packProblems,
	readPackManifest,
	unpackPack,
} from "./audio-pack.ts";
import { ADDONS_ENV, libraryAudioFile } from "./index.ts";

const dirs: string[] = [];
const temp = () => {
	const d = mkdtempSync(join(tmpdir(), "fc-audio-pack."));
	dirs.push(d);
	return d;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const sha = (bytes: Buffer | string) =>
	createHash("sha256").update(bytes).digest("hex");

interface Entry {
	readonly name: string;
	readonly data: Buffer;
	readonly type?: string;
	readonly linkname?: string;
}

/** One ustar header; `name` is cut to 100 bytes (a PAX header in front carries the whole name). */
function header(
	name: string,
	size: number,
	type: string,
	linkname = "",
): Buffer {
	const h = Buffer.alloc(512);
	h.write(name.slice(0, 100), 0, 100, "utf8");
	h.write("0000644\0", 100, "latin1");
	h.write("0000000\0", 108, "latin1");
	h.write("0000000\0", 116, "latin1");
	h.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "latin1");
	h.write("00000000000\0", 136, "latin1");
	h.write("        ", 148, "latin1");
	h.write(type, 156, "latin1");
	h.write(linkname, 157, 100, "utf8");
	h.write("ustar\0", 257, "latin1");
	h.write("00", 263, "latin1");
	let sum = 0;
	for (const b of h) sum += b;
	h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
	return h;
}

const pad = (n: number) => Buffer.alloc((512 - (n % 512)) % 512);

/** A tar.gz of these entries; a non-ASCII or long name gets a PAX `path` record, as Python's PAX_FORMAT writes it. */
function tarGz(entries: readonly Entry[]): Buffer {
	const parts: Buffer[] = [];
	for (const e of entries) {
		if (/[^\x20-\x7e]/.test(e.name) || Buffer.byteLength(e.name) > 100) {
			const body = ` path=${e.name}\n`;
			let n = Buffer.byteLength(body) + 1;
			while (String(n).length + Buffer.byteLength(body) !== n)
				n = String(n).length + Buffer.byteLength(body);
			const record = Buffer.from(`${n}${body}`);
			parts.push(
				header("././@PaxHeader", record.length, "x"),
				record,
				pad(record.length),
			);
		}
		parts.push(
			header(e.name, e.data.length, e.type ?? "0", e.linkname),
			e.data,
			pad(e.data.length),
		);
	}
	parts.push(Buffer.alloc(1024));
	return Buffer.from(Bun.gzipSync(Buffer.concat(parts)));
}

interface Fixture {
	/** The program folder's packages/core/library/audio: index.jsonl and pack.json. */
	readonly audio: string;
	/** The person's folder with sfx/ and bgm/ (what a pack is made of). */
	readonly source: string;
	readonly archive: string;
	readonly manifest: PackManifest;
	readonly env: NodeJS.ProcessEnv;
	readonly addons: string;
}

const FILES = [
	{ id: "bgm_001", path: "bgm/한글_bgm_001.wav" },
	{ id: "sfx_001", path: "sfx/한글_sfx_001.wav" },
];

/** Writes pack.json for `archive` (its sha256 and size) and these files. */
function writeManifest(
	audio: string,
	archive: Buffer,
	extra: Record<string, unknown> = {},
): void {
	const files = FILES.map((f) => {
		const data = Buffer.from(`RIFF${f.id.repeat(20)}`);
		return {
			id: f.id,
			path: f.path,
			byteLength: data.length,
			sha256: sha(data),
			license: "unknown",
		};
	});
	writeFileSync(
		join(audio, "pack.json"),
		JSON.stringify({
			schema: "shorts-audio-pack/1",
			repository: AUDIO_PACK_REPOSITORY,
			tag: "assets-test-v1",
			asset: "shorts-assets-test-v1.tar.gz",
			sha256: sha(archive),
			byteLength: archive.length,
			files,
			...extra,
		}),
	);
}

function fixture(): Fixture {
	const root = temp();
	const audio = join(root, "checkout/packages/core/library/audio");
	const source = join(root, "source");
	mkdirSync(audio, { recursive: true });
	const entries: Entry[] = [];
	for (const f of FILES) {
		const data = Buffer.from(`RIFF${f.id.repeat(20)}`);
		mkdirSync(dirname(join(source, f.path)), { recursive: true });
		writeFileSync(join(source, f.path), data);
		entries.push({ name: f.path, data });
	}
	writeFileSync(
		join(audio, "index.jsonl"),
		FILES.map((f) =>
			JSON.stringify({ id: f.id, path: `audio/${f.path}`, license: "unknown" }),
		).join("\n"),
	);
	const bytes = tarGz(entries);
	const archive = join(root, "release/shorts-assets-test-v1.tar.gz");
	mkdirSync(dirname(archive), { recursive: true });
	writeFileSync(archive, bytes);
	writeManifest(audio, bytes);
	const addons = join(root, "addons");
	return {
		audio,
		source,
		archive,
		manifest: readPackManifest(audio),
		env: { [ADDONS_ENV]: addons },
		addons,
	};
}

const noDownload = () => {
	throw new Error("this install must not use the network");
};
const target = (f: Fixture) =>
	join(
		f.addons,
		"audio-pack",
		`assets-test-v1-${f.manifest.sha256.slice(0, 12)}`,
	);

describe("install", () => {
	test("a new data folder installs from the archive and can repeat offline; the program folder is not changed", async () => {
		const f = fixture();
		const r = await installPack({
			audioDir: f.audio,
			env: f.env,
			archive: f.archive,
		});
		expect(r).toEqual({ dir: target(f), source: "archive" });
		expect(await packProblems(r.dir, f.manifest)).toEqual([]);
		expect(existsSync(join(f.audio, "sfx"))).toBe(false);
		const first = f.manifest.files[0]?.path as string;
		expect(libraryAudioFile(f.audio, `audio/${first}`, f.env)).toBe(
			join(r.dir, first),
		);
		const again = await installPack({
			audioDir: f.audio,
			env: f.env,
			download: noDownload,
		});
		expect(again).toEqual({ dir: target(f), source: "present" });
		const check = await checkPack({ audioDir: f.audio, env: f.env });
		expect(check).toMatchObject({
			verified: 2,
			total: 2,
			errors: [],
			places: { [r.dir]: 2 },
		});
	});

	test("the data folder comes from FISHCUT_DATA_DIR (the CLI's --data-dir) when no addons folder is named", async () => {
		const f = fixture();
		const data = join(temp(), "data");
		const r = await installPack({
			audioDir: f.audio,
			env: { [DATA_DIR_ENV]: data },
			archive: f.archive,
		});
		expect(dirname(r.dir)).toBe(join(data, "addons/audio-pack"));
	});

	test("a checkout's verified audio from before the data folder is copied without a download", async () => {
		const f = fixture();
		cpSync(f.source, f.audio, { recursive: true });
		const r = await installPack({
			audioDir: f.audio,
			env: f.env,
			download: noDownload,
		});
		expect(r.source).toBe("checkout");
		expect(await packProblems(r.dir, f.manifest)).toEqual([]);
		// the checkout's own copy stays where it was (the person removes it)
		expect(await packProblems(f.audio, f.manifest)).toEqual([]);
	});

	for (const linked of [false, true])
		test(`the person's audio at the addon is not replaced even when it is partial (${linked ? "a link" : "a folder"})`, async () => {
			const f = fixture();
			const sfx = join(target(f), "sfx");
			mkdirSync(target(f), { recursive: true });
			if (linked) symlinkSync(join(f.source, "sfx"), sfx);
			else {
				mkdirSync(sfx);
				writeFileSync(join(sfx, "mine.wav"), "my audio");
			}
			const before = readFileSync(join(f.source, FILES[1]?.path as string));
			await expect(
				installPack({ audioDir: f.audio, env: f.env, archive: f.archive }),
			).rejects.toThrow(
				linked
					? "linked to your own audio folder"
					: "an incomplete or changed install",
			);
			if (linked) {
				expect(lstatSync(sfx).isSymbolicLink()).toBe(true);
				expect(readFileSync(join(f.source, FILES[1]?.path as string))).toEqual(
					before,
				);
			} else
				expect(readFileSync(join(sfx, "mine.wav"), "utf8")).toBe("my audio");
			expect(existsSync(join(target(f), "bgm"))).toBe(false);
		});

	test("a corrupt archive changes nothing and leaves no temporary folder", async () => {
		const f = fixture();
		writeFileSync(f.archive, "bad archive");
		await expect(
			installPack({ audioDir: f.audio, env: f.env, archive: f.archive }),
		).rejects.toThrow(
			`Audio archive checksum mismatch: ${f.archive} is 11 bytes, sha256 ${createHash("sha256").update("bad archive").digest("hex").slice(0, 12)}, but pack.json pins shorts-assets-test-v1.tar.gz of assets-test-v1: ${f.manifest.byteLength} bytes, sha256 ${f.manifest.sha256.slice(0, 12)}; nothing was installed`,
		);
		expect(existsSync(target(f))).toBe(false);
		expect(readdirSync(dirname(target(f)))).toEqual([]);
	});

	test("an installed file changed in place fails the offline check", async () => {
		const f = fixture();
		const r = await installPack({
			audioDir: f.audio,
			env: f.env,
			archive: f.archive,
		});
		writeFileSync(join(r.dir, f.manifest.files[0]?.path as string), "changed");
		const check = await checkPack({ audioDir: f.audio, env: f.env });
		expect(check.verified).toBe(1);
		expect(check.errors[0]).toStartWith(`changed ${f.manifest.files[0]?.path}`);
	});

	test("without gh the install says how to get it and links nothing", async () => {
		const f = fixture();
		const err = await installPack({
			audioDir: f.audio,
			env: f.env,
			gh: () => null,
		}).catch((e) => e);
		expect(err).toBeInstanceOf(AudioPackError);
		expect(err.message).toContain("gh auth login");
		expect(err.download).toBe(true);
		expect(existsSync(target(f))).toBe(false);
	});

	test("a release that is not published says so (gh: release not found), apart from an access failure", async () => {
		const f = fixture();
		const missing: Gh = (args) =>
			args[0] === "api"
				? { code: 0, stdout: "true\n", stderr: "" }
				: { code: 1, stdout: "", stderr: "release not found\n" };
		const err = await installPack({
			audioDir: f.audio,
			env: f.env,
			gh: missing,
		}).catch((e) => e);
		expect(err.message).toBe(
			`The release assets-test-v1 that pack.json pins is not published in ${AUDIO_PACK_REPOSITORY} (gh: release not found); nothing was installed`,
		);
		expect(err.download).toBe(true);
		const denied: Gh = (args) =>
			args[0] === "api"
				? { code: 0, stdout: "true\n", stderr: "" }
				: { code: 1, stdout: "", stderr: "HTTP 403\n" };
		const other = await installPack({
			audioDir: f.audio,
			env: f.env,
			gh: denied,
		}).catch((e) => e);
		expect(other.message).toContain("Check repository access");
		expect(readdirSync(dirname(target(f)))).toEqual([]);
	});

	test("an empty or malformed pack.json is a clear error", async () => {
		const f = fixture();
		writeFileSync(join(f.audio, "pack.json"), "[]");
		await expect(
			installPack({ audioDir: f.audio, env: f.env, archive: f.archive }),
		).rejects.toThrow("Invalid shared audio pack manifest");
	});

	test("a link the person makes during the download is kept", async () => {
		const f = fixture();
		const err = await installPack({
			audioDir: f.audio,
			env: f.env,
			download: () => {
				mkdirSync(target(f), { recursive: true });
				symlinkSync(join(f.source, "sfx"), join(target(f), "sfx"));
				return f.archive;
			},
		}).catch((e) => e);
		expect(err.message).toContain("while this one ran; it was preserved");
		expect(realpathSync(join(target(f), "sfx"))).toBe(
			realpathSync(join(f.source, "sfx")),
		);
		expect(existsSync(join(target(f), "bgm"))).toBe(false);
	});

	test("a valid pack another installer published at the same moment is used", async () => {
		const f = fixture();
		const r = await installPack({
			audioDir: f.audio,
			env: f.env,
			archive: f.archive,
			rename: (from, to) => {
				cpSync(from, to, { recursive: true });
				throw Object.assign(new Error("Directory not empty"), {
					code: "ENOTEMPTY",
				});
			},
		});
		expect(await packProblems(r.dir, f.manifest)).toEqual([]);
	});

	test("an invalid folder another program published at the same moment is kept and not used", async () => {
		const f = fixture();
		const err = await installPack({
			audioDir: f.audio,
			env: f.env,
			archive: f.archive,
			rename: (_from, to) => {
				mkdirSync(to);
				writeFileSync(join(to, "user-data"), "preserve me");
				throw Object.assign(new Error("Directory not empty"), {
					code: "ENOTEMPTY",
				});
			},
		}).catch((e) => e);
		expect(err).toBeInstanceOf(AudioPackError);
		expect(readFileSync(join(target(f), "user-data"), "utf8")).toBe(
			"preserve me",
		);
	});
});

describe("the archive is pinned regular files only", () => {
	const attacks = [
		"traversal",
		"symlink",
		"hardlink",
		"duplicate",
		"wrong-content",
		"wrong-size",
	] as const;
	for (const attack of attacks)
		test(attack, async () => {
			const f = fixture();
			const entries: Entry[] = [];
			FILES.forEach((file, i) => {
				let data = readFileSync(join(f.source, file.path));
				let entry: Entry = { name: file.path, data };
				if (i === 0) {
					if (attack === "traversal") entry = { name: "../escaped.wav", data };
					else if (attack === "symlink" || attack === "hardlink")
						entry = {
							name: file.path,
							data: Buffer.alloc(0),
							type: attack === "symlink" ? "2" : "1",
							linkname: "../escaped.wav",
						};
					else if (attack === "wrong-content")
						entry = { name: file.path, data: Buffer.alloc(data.length, "x") };
					else if (attack === "wrong-size") {
						data = Buffer.concat([data, Buffer.from("extra")]);
						entry = { name: file.path, data };
					} else entries.push(entry);
				}
				entries.push(entry);
			});
			const bytes = tarGz(entries);
			const archive = join(temp(), "malicious.tar.gz");
			writeFileSync(archive, bytes);
			const pinned = {
				...f.manifest,
				sha256: sha(bytes),
				byteLength: bytes.length,
			};
			const out = join(temp(), "extract");
			mkdirSync(out);
			await expect(unpackPack(archive, out, pinned)).rejects.toBeInstanceOf(
				AudioPackError,
			);
			expect(existsSync(join(dirname(out), "escaped.wav"))).toBe(false);
			expect(existsSync(join(f.audio, "sfx"))).toBe(false);
		});
});

describe("pack.json", () => {
	test("a changed index is not satisfied by the pack of another index", () => {
		const f = fixture();
		writeFileSync(
			join(f.audio, "index.jsonl"),
			`${readFileSync(join(f.audio, "index.jsonl"), "utf8")}\n{"id":"sfx_002","path":"audio/sfx/new.wav","license":"unknown"}`,
		);
		expect(() => readPackManifest(f.audio)).toThrow("does not match");
	});

	for (const former of ["NomaDamas/shorts", "NomaDamas/fishcut"])
		test(`a pack.json that names the former repository ${former} stays readable`, () => {
			const f = fixture();
			writeManifest(f.audio, readFileSync(f.archive), { repository: former });
			expect(readPackManifest(f.audio).repository).toBe(former);
		});

	test("another repository is refused", () => {
		const f = fixture();
		writeManifest(f.audio, readFileSync(f.archive), {
			repository: "someone/else",
		});
		expect(() => readPackManifest(f.audio)).toThrow(
			"Invalid shared audio pack manifest",
		);
	});
});

describe("download", () => {
	for (const former of [
		"NomaDamas/shorts",
		"NomaDamas/fishcut",
		AUDIO_PACK_REPOSITORY,
	])
		test(`a pack.json naming ${former} downloads only from the private ${AUDIO_PACK_REPOSITORY}`, async () => {
			const f = fixture();
			writeManifest(f.audio, readFileSync(f.archive), { repository: former });
			const calls: string[][] = [];
			const gh: Gh = (args) => {
				calls.push([...args]);
				if (args[0] === "api") return { code: 0, stdout: "true\n", stderr: "" };
				const dir = args[args.indexOf("--dir") + 1] as string;
				cpSync(f.archive, join(dir, "shorts-assets-test-v1.tar.gz"));
				return { code: 0, stdout: "", stderr: "" };
			};
			const r = await installPack({ audioDir: f.audio, env: f.env, gh });
			expect(r.source).toBe("release");
			const [visibility, download] = calls;
			expect(visibility).toEqual([
				"api",
				`repos/${AUDIO_PACK_REPOSITORY}`,
				"--jq",
				".private",
			]);
			expect(download?.[(download?.indexOf("--repo") ?? 0) + 1]).toBe(
				AUDIO_PACK_REPOSITORY,
			);
			expect(download).toContain("assets-test-v1");
		});

	test("a repository gh does not see as private is refused before any download", async () => {
		const f = fixture();
		const calls: string[][] = [];
		const gh: Gh = (args) => {
			calls.push([...args]);
			return { code: 0, stdout: "false\n", stderr: "" };
		};
		await expect(
			installPack({ audioDir: f.audio, env: f.env, gh }),
		).rejects.toThrow("Cannot access private");
		expect(calls).toHaveLength(1);
	});
});

describe("link", () => {
	test("a folder becomes the data folder's audio pack and install keeps it", async () => {
		const f = fixture();
		const r = linkPack({ audioDir: f.audio, folder: f.source, env: f.env });
		expect(r.dir).toBe(target(f));
		expect(realpathSync(join(r.dir, "sfx"))).toBe(
			realpathSync(join(f.source, "sfx")),
		);
		expect(lstatSync(join(r.dir, "bgm")).isSymbolicLink()).toBe(true);
		expect(existsSync(join(f.audio, "sfx"))).toBe(false);
		expect((await checkPack({ audioDir: f.audio, env: f.env })).errors).toEqual(
			[],
		);
		expect(
			await installPack({
				audioDir: f.audio,
				env: f.env,
				download: noDownload,
			}),
		).toEqual({
			dir: target(f),
			source: "present",
		});
		expect(lstatSync(join(r.dir, "sfx")).isSymbolicLink()).toBe(true);
		// the same link again is no change
		expect(
			linkPack({ audioDir: f.audio, folder: f.source, env: f.env }).links.every(
				(l) => l.already,
			),
		).toBe(true);
	});

	test("an installed pack is not replaced by a link", async () => {
		const f = fixture();
		await installPack({ audioDir: f.audio, env: f.env, archive: f.archive });
		const other = join(temp(), "other");
		cpSync(f.source, other, { recursive: true });
		expect(() =>
			linkPack({ audioDir: f.audio, folder: other, env: f.env }),
		).toThrow("is a real folder with files");
		expect(lstatSync(join(target(f), "sfx")).isSymbolicLink()).toBe(false);
		expect(await packProblems(target(f), f.manifest)).toEqual([]);
	});

	test("without a pack.json a checkout links into its own audio folder; the app's program folder is never written", () => {
		const f = fixture();
		rmSync(join(f.audio, "pack.json"));
		expect(() =>
			linkPack({
				audioDir: f.audio,
				folder: f.source,
				env: f.env,
				packed: true,
			}),
		).toThrow("is the app's, so nothing is linked into it");
		expect(existsSync(join(f.audio, "sfx"))).toBe(false);
		linkPack({ audioDir: f.audio, folder: f.source, env: f.env });
		expect(realpathSync(join(f.audio, "sfx"))).toBe(
			realpathSync(join(f.source, "sfx")),
		);
		expect(existsSync(join(f.addons, "audio-pack"))).toBe(false);
	});

	test("a folder without sfx/ or bgm/, a missing index and the program folder's own audio folder are refused", () => {
		const f = fixture();
		expect(() =>
			linkPack({ audioDir: f.audio, folder: temp(), env: f.env }),
		).toThrow("has neither sfx/ nor bgm/");
		expect(() =>
			linkPack({ audioDir: f.audio, folder: f.audio, env: f.env }),
		).toThrow("own packages/core/library/audio");
		rmSync(join(f.audio, "index.jsonl"));
		expect(() =>
			linkPack({ audioDir: f.audio, folder: f.source, env: f.env }),
		).toThrow("nothing to link");
	});
});

test("an archive library_pack.py builds installs here (PAX names), when python3 3.11+ is there", async () => {
	const python = Bun.which("python3");
	// library_pack.py needs Python 3.11 (hashlib.file_digest); macOS's own /usr/bin/python3 is older
	if (
		!python ||
		Bun.spawnSync([
			python,
			"-c",
			"import sys; sys.exit(sys.version_info < (3, 11))",
		]).exitCode !== 0
	)
		return;
	const f = fixture();
	const release = join(temp(), "release");
	const tools = join(PROGRAM_ROOT, "scripts/tools");
	if (!existsSync(join(tools, "library_pack.py"))) return; // the app's program folder has no repository tools
	const checkout = dirname(dirname(dirname(dirname(f.audio))));
	const built = Bun.spawnSync(
		[
			python,
			"-I",
			"-c",
			"import sys; sys.path.insert(0, sys.argv[1]); import library_pack, pathlib; a, m = library_pack.build(pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]), pathlib.Path(sys.argv[4]), 'assets-test-v1'); print(a); print(m)",
			tools,
			checkout,
			f.source,
			release,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	expect(built.stderr.toString()).toBe("");
	const [archive, manifest] = built.stdout.toString().trim().split("\n") as [
		string,
		string,
	];
	renameSync(manifest, join(f.audio, "pack.json"));
	const r = await installPack({ audioDir: f.audio, env: f.env, archive });
	expect(r.source).toBe("archive");
	expect((await checkPack({ audioDir: f.audio, env: f.env })).errors).toEqual(
		[],
	);
});
