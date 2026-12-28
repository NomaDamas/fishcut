// The CLI stages an explicitly chosen publish file in the result folder reported by the daemon (#1526). Real MP4s from the pinned ffmpeg (a tiny lavfi clip: moov last as ffmpeg writes by default, moov first with
// +faststart). No daemon, no network, nothing leaves the temp folder.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import {
	importLine,
	moovPlace,
	type RunFfmpeg,
	resolvePublishFile,
} from "../src/import-export.ts";
import { cleanup, tempDir } from "./helpers.ts";

const haveFfmpeg = ffmpegMissing() === undefined;
let root: string;
let project: string;
let folders: { path: string; output_path: string; publish_dir: string };
let outside: string;
let moovLast: string;
let moovFirst: string;

function clip(path: string, faststart: boolean) {
	const r = Bun.spawnSync([
		FFMPEG,
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		"testsrc=size=64x64:rate=10:duration=0.5",
		"-c:v",
		"libx264",
		"-pix_fmt",
		"yuv420p",
		...(faststart ? ["-movflags", "+faststart"] : []),
		path,
	]);
	if (r.exitCode !== 0) throw new Error(String(r.stderr));
}

const bytes = (p: string) => readFileSync(p);
const exportsOf = (dir = project) => readdirSync(join(dir, "exports")).sort();

beforeAll(() => {
	root = tempDir("fc-import.");
	project = join(root, "project");
	folders = {
		path: project,
		output_path: join(project, "exports"),
		publish_dir: join(project, "exports"),
	};
	outside = join(root, "CapCut");
	mkdirSync(project, { recursive: true });
	mkdirSync(outside, { recursive: true });
	if (!haveFfmpeg) return;
	moovLast = join(outside, "final-v3.mp4");
	moovFirst = join(outside, "fast.mp4");
	clip(moovLast, false);
	clip(moovFirst, true);
});
afterAll(() => cleanup(root));

describe("inside the project: unchanged", () => {
	test("a portable path that is a file in the project is passed through", async () => {
		mkdirSync(join(project, "exports"), { recursive: true });
		writeFileSync(join(project, "exports", "a.mp4"), "x");
		const r = await resolvePublishFile(
			"exports/a.mp4",
			join(root, "elsewhere", "exports", "a.mp4"),
			folders,
		);
		expect(r).toEqual({ file: "exports/a.mp4" });
	});
	test("an absolute path that lands in the project becomes its project path, with no copy", async () => {
		const r = await resolvePublishFile(
			join(project, "exports", "a.mp4"),
			join(project, "exports", "a.mp4"),
			folders,
		);
		expect(r).toEqual({ file: "exports/a.mp4" });
		expect(exportsOf()).toEqual(["a.mp4"]);
	});
	test("a symlink in the project that points outside is imported by absolute path; the portable path is left to the daemon, which refuses it", async () => {
		const target = join(root, "linked-target.bin");
		writeFileSync(target, "link bytes");
		const link = join(project, "exports", "link.mp4");
		symlinkSync(target, link);
		const abs = await resolvePublishFile(link, link, folders);
		expect(abs.file).toBe("exports/linked-target.bin");
		expect(abs.imported?.from).toBe(link);
		const rel = await resolvePublishFile("exports/link.mp4", link, folders);
		expect(rel).toEqual({ file: "exports/link.mp4" });
	});
});

describe("errors", () => {
	test("a missing file names where it looked", async () => {
		await expect(
			resolvePublishFile("nope.mp4", join(root, "nope.mp4"), folders),
		).rejects.toMatchObject({ error: { code: "no_file" } });
	});
	test("a folder is not a file", async () => {
		await expect(
			resolvePublishFile(outside, outside, folders),
		).rejects.toMatchObject({ error: { code: "no_file" } });
	});
	test("an MP4 without a moov box is refused and leaves nothing behind", async () => {
		const broken = join(outside, "broken.mp4");
		// ftyp box only
		writeFileSync(
			broken,
			Buffer.from([
				0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0,
			]),
		);
		const before = exportsOf();
		await expect(
			resolvePublishFile(broken, broken, folders),
		).rejects.toMatchObject({ error: { code: "bad_file" } });
		expect(exportsOf()).toEqual(before);
	});
});

describe.skipIf(!haveFfmpeg)("outside the project: imported", () => {
	test("the detector tells moov last from moov first", () => {
		expect(moovPlace(moovLast)).toBe("last");
		expect(moovPlace(moovFirst)).toBe("first");
		expect(moovPlace(join(project, "exports", "a.mp4"))).toBe("not-mp4");
	});

	test("a faststart MP4 is copied byte for byte; the original is untouched; ffmpeg is not run", async () => {
		const before = bytes(moovFirst);
		const mtime = statSync(moovFirst).mtimeMs;
		let ran = 0;
		const spy: RunFfmpeg = async () => {
			ran++;
		};
		const r = await resolvePublishFile(moovFirst, moovFirst, folders, spy);
		expect(ran).toBe(0);
		expect(r.file).toBe("exports/fast.mp4");
		expect(r.imported).toMatchObject({
			from: moovFirst,
			to: "exports/fast.mp4",
			faststart: false,
			reused: false,
		});
		expect(bytes(join(project, r.file)).equals(before)).toBe(true);
		expect(bytes(moovFirst).equals(before)).toBe(true);
		expect(statSync(moovFirst).mtimeMs).toBe(mtime);
		expect(importLine(r.imported as never)).toContain("copied");
	});

	test("a moov-last MP4 is rewritten with moov first without re-encoding; the original keeps moov last", async () => {
		const before = bytes(moovLast);
		const r = await resolvePublishFile(moovLast, moovLast, folders);
		expect(r.file).toBe("exports/final-v3.mp4");
		expect(r.imported?.faststart).toBe(true);
		expect(moovPlace(join(project, r.file))).toBe("first");
		expect(moovPlace(moovLast)).toBe("last");
		expect(bytes(moovLast).equals(before)).toBe(true);
		// the same coded video: stream copy keeps the packet bytes (size of the frame data does not change)
		const probe = (p: string) =>
			Bun.spawnSync([
				FFMPEG,
				"-v",
				"error",
				"-i",
				p,
				"-map",
				"0:v",
				"-c",
				"copy",
				"-f",
				"md5",
				"-",
			]).stdout.toString();
		expect(probe(join(project, r.file))).toBe(probe(moovLast));
		expect(importLine(r.imported as never)).toContain("moov first");
		// no temp file stays in exports/
		expect(exportsOf().some((n) => n.endsWith(".importing"))).toBe(false);
	});

	test("importing the same file again reuses the export (a rewrite gives the same bytes)", async () => {
		const names = exportsOf();
		const r = await resolvePublishFile(moovLast, moovLast, folders);
		expect(r.file).toBe("exports/final-v3.mp4");
		expect(r.imported?.reused).toBe(true);
		expect(importLine(r.imported as never)).toContain("reused");
		expect(exportsOf()).toEqual(names);
	});

	test("the same name with other bytes is never overwritten: a new name", async () => {
		const taken = join(project, "exports", "final-v3.mp4");
		const keep = bytes(taken);
		const other = join(root, "other", "final-v3.mp4");
		mkdirSync(join(root, "other"), { recursive: true });
		clip(other, true);
		writeFileSync(other, Buffer.concat([bytes(other), Buffer.from("tail")]));
		const r = await resolvePublishFile(other, other, folders);
		expect(r.file).toBe("exports/final-v3-2.mp4");
		expect(bytes(taken).equals(keep)).toBe(true);
		expect(bytes(join(project, r.file)).equals(bytes(other))).toBe(true);
		// and the third time, the numbered copy is found again
		const again = await resolvePublishFile(other, other, folders);
		expect(again.file).toBe("exports/final-v3-2.mp4");
		expect(again.imported?.reused).toBe(true);
	});

	test("a non-MP4 file is copied as it is", async () => {
		const mp3 = join(outside, "voice.bin");
		writeFileSync(mp3, "not a video");
		const r = await resolvePublishFile(mp3, mp3, folders, async () => {
			throw new Error("ffmpeg must not run");
		});
		expect(r.file).toBe("exports/voice.bin");
		expect(readFileSync(join(project, r.file), "utf8")).toBe("not a video");
	});

	test("a failing ffmpeg gives a clear error and leaves nothing in exports/", async () => {
		const before = exportsOf();
		const fresh = join(outside, "fresh.mp4");
		clip(fresh, false);
		await expect(
			resolvePublishFile(fresh, fresh, folders, async () => {
				throw new Error("boom");
			}),
		).rejects.toMatchObject({ error: { code: "remux_failed" } });
		expect(exportsOf()).toEqual(before);
		expect(existsSync(fresh)).toBe(true);
	});
});

describe("an external result folder reported by the daemon", () => {
	test("stages by name, skips symlinks and collisions, and reuses only a matching regular file", async () => {
		const output = join(root, "renders", "short");
		mkdirSync(output, { recursive: true });
		const selected = join(outside, "extra.mov");
		writeFileSync(selected, "finished clip bytes");
		symlinkSync(selected, join(output, "extra.mov"));
		writeFileSync(join(output, "extra-2.mov"), "another clip");
		const info = {
			path: project,
			output_path: join(root, "renders", "other"),
			publish_dir: output,
		};
		const first = await resolvePublishFile(selected, selected, info);
		const saved = realpathSync(join(output, "extra-3.mov"));
		expect(first.file).toBe(saved);
		expect(first.resultFolder).toBe("publish");
		expect(first.imported).toMatchObject({ to: saved, reused: false });
		const second = await resolvePublishFile(selected, selected, info);
		expect(second.imported).toMatchObject({ to: saved, reused: true });
		expect(bytes(saved)).toEqual(bytes(selected));
		expect(existsSync(join(project, "exports", "extra.mov"))).toBe(false);
	});

	test("selects existing render and publish files with the same name by their actual result folders", async () => {
		const projectParent = join(root, "other-result");
		const info = {
			path: project,
			output_path: join(projectParent, "renders"),
			publish_dir: join(projectParent, "publish"),
		};
		for (const [kind, dir] of [
			["renders", info.output_path],
			["publish", info.publish_dir],
		] as const) {
			mkdirSync(dir, { recursive: true });
			const path = join(dir, "same.mov");
			writeFileSync(path, `finished ${kind} clip`);
			expect(await resolvePublishFile(path, path, info)).toEqual({
				file: realpathSync(path),
				resultFolder: kind,
			});
		}
	});

	test("a redirected output directory cannot receive a copy", async () => {
		const dest = join(root, "redirected");
		const link = join(root, "linked-results");
		mkdirSync(dest);
		symlinkSync(dest, link);
		const selected = join(outside, "clip.bin");
		writeFileSync(selected, "completed clip");
		await expect(
			resolvePublishFile(selected, selected, {
				path: project,
				output_path: folders.output_path,
				publish_dir: link,
			}),
		).rejects.toMatchObject({ error: { code: "bad_file" } });
		expect(readdirSync(dest)).toEqual([]);
	});
});
