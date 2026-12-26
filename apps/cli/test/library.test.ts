// `fishcut library install|link|check` (apps/cli/src/library.ts, #2265): what the command prints and its exit codes, on a
// fixture audio folder and a temp data folder; no daemon and no network (a fake gh answers the download). The install,
// link and check rules themselves are packages/core/addons/audio-pack.test.ts.
import { afterAll, afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { CliFailure } from "../src/client.ts";
import { runLibrary } from "../src/library.ts";
import { tempDir } from "./helpers.ts";

const roots: string[] = [];
const PATH = process.env.PATH;
afterEach(() => {
	process.env.PATH = PATH;
});
afterAll(() => {
	for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const FILES = ["sfx/001_a.wav", "bgm/001_b.mp3"];

/** An audio folder (index.jsonl, pack.json), the person's folder with the files, and a new data folder. */
function fixture() {
	const root = tempDir("fc-library.");
	roots.push(root);
	const audio = join(root, "program/packages/core/library/audio");
	const source = join(realpathSync(root), "sounds");
	mkdirSync(audio, { recursive: true });
	const files = FILES.map((path, i) => {
		const data = Buffer.from(`RIFF-${path}`);
		mkdirSync(dirname(join(source, path)), { recursive: true });
		writeFileSync(join(source, path), data);
		return {
			id: `s_${i}`,
			path,
			byteLength: data.length,
			sha256: createHash("sha256").update(data).digest("hex"),
			license: "unknown",
		};
	});
	writeFileSync(
		join(audio, "index.jsonl"),
		files
			.map((f) =>
				JSON.stringify({
					id: f.id,
					path: `audio/${f.path}`,
					license: f.license,
				}),
			)
			.join("\n"),
	);
	writeFileSync(
		join(audio, "pack.json"),
		JSON.stringify({
			schema: "shorts-audio-pack/1",
			repository: "NomaDamas/fishcut-dev",
			tag: "assets-test-v1",
			asset: "shorts-assets-test-v1.tar.gz",
			sha256: "0".repeat(64),
			byteLength: 10,
			files,
		}),
	);
	return { root, audio, source, data: join(root, "data") };
}

async function library(
	args: string[],
	f: ReturnType<typeof fixture>,
	values: { json?: boolean; archive?: string } = {},
) {
	const out: string[] = [];
	const err: string[] = [];
	const saved = process.env.FISHCUT_ADDONS_DIR;
	delete process.env.FISHCUT_ADDONS_DIR;
	try {
		const code = await runLibrary(
			args,
			{ ...values, "data-dir": f.data },
			{ out: (t) => out.push(t), err: (t) => err.push(t) },
			f.audio,
		);
		return { code, out: out.join("\n"), err: err.join("\n") };
	} finally {
		if (saved !== undefined) process.env.FISHCUT_ADDONS_DIR = saved;
	}
}

const failed = async (p: Promise<unknown>) => {
	const e = await p.catch((x) => x);
	expect(e).toBeInstanceOf(CliFailure);
	return (e as CliFailure).error;
};

test("link connects the person's folder as the data folder's pack, then check verifies it; nothing in the program folder", async () => {
	const f = fixture();
	const link = await library(["link", f.source], f);
	expect(link.code).toBe(0);
	const pack = join(f.data, "addons/audio-pack/assets-test-v1-000000000000");
	expect(link.out).toBe(
		[
			`  ${join(pack, "sfx")} -> ${join(f.source, "sfx")}`,
			`  ${join(pack, "bgm")} -> ${join(f.source, "bgm")}`,
			"2/2 indexed audio files present",
		].join("\n"),
	);
	expect(existsSync(join(f.audio, "sfx"))).toBe(false);
	const check = await library(["check"], f);
	expect(check).toEqual({
		code: 0,
		out: `2/2 audio files verified (SHA-256): 2 in ${pack}`,
		err: "",
	});
	writeFileSync(join(f.source, FILES[0] as string), "changed");
	const changed = await library(["check"], f, { json: true });
	expect(changed.code).toBe(1);
	const body = JSON.parse(changed.out);
	expect(body).toMatchObject({
		ok: true,
		id: "audio-pack",
		verified: 1,
		total: 2,
	});
	expect(body.errors[0]).toStartWith(`changed ${FILES[0]}`);
});

test("install copies a checkout's verified files without the network and says where they came from", async () => {
	const f = fixture();
	cpSync(f.source, f.audio, { recursive: true });
	process.env.PATH = "/nonexistent"; // no gh: a download would fail
	const r = await library(["install"], f);
	expect(r.code).toBe(0);
	const lines = r.out.split("\n");
	expect(lines[0]).toStartWith("installed the shared audio pack in ");
	expect(lines[0]).toEndWith("(from this checkout's own verified files)");
	expect(lines[1]).toStartWith("note: this program folder still has ");
	expect(lines.at(-1)).toContain("2/2 audio files verified (SHA-256)");
	const again = await library(["install"], f);
	expect(again.out.split("\n")[0]).toStartWith(
		"the shared audio pack is already in ",
	);
});

test("a release that is not published names the cause and the two ways without it", async () => {
	const f = fixture();
	const bin = join(f.root, "bin");
	mkdirSync(bin);
	writeFileSync(
		join(bin, "gh"),
		'#!/bin/sh\nif [ "$1" = api ]; then echo true; exit 0; fi\necho "release not found" >&2\nexit 1\n',
		{ mode: 0o755 },
	);
	process.env.PATH = `${bin}:/usr/bin:/bin`;
	const e = await failed(library(["install"], f));
	expect(e.code).toBe("addon_install_failed");
	expect(e.retryable).toBe(true);
	expect(e.message).toContain(
		"The release assets-test-v1 that pack.json pins is not published in NomaDamas/fishcut-dev (gh: release not found)",
	);
	expect(e.message).toContain("`bun apps/cli/main.ts library link <folder>`");
	expect(e.message).toContain(
		"`bun apps/cli/main.ts library install --archive <file>`",
	);
	expect(
		existsSync(join(f.data, "addons/audio-pack/assets-test-v1-000000000000")),
	).toBe(false);
});

test("pack and usage are the checkout's repository tools; a link needs a folder", async () => {
	const f = fixture();
	for (const sub of ["pack", "usage"])
		expect((await failed(library([sub], f))).message).toContain(
			`./fishcut library ${sub}`,
		);
	expect((await failed(library(["link"], f))).code).toBe("usage");
	expect((await failed(library([], f))).message).toContain(
		"library takes install",
	);
});
