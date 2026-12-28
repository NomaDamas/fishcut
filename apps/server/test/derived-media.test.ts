// #1328: an alpha .mov the browser cannot decode gets a VP9 alpha copy with its alpha intact; a file over 2 GB is
// streamed (hash, copy) and never read whole. All media are made here with the pinned ffmpeg; the big file is sparse.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	truncateSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG, FFPROBE } from "@fishcut/core/ffmpeg";
import {
	conversionStats,
	derivedPath,
	MAX_CONVERSIONS,
	needOf,
	playable,
} from "../src/derived-media.ts";
import { hashFile } from "../src/media-cache.ts";

const temp = mkdtempSync(join(tmpdir(), "derived-media-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function ffmpeg(args: string[]): Uint8Array {
	const r = Bun.spawnSync([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		...args,
	]);
	if (r.exitCode !== 0)
		throw new Error(`ffmpeg ${args.join(" ")}: ${r.stderr}`);
	return r.stdout;
}

/** 64x64, 5 frames: the left half fully transparent, the right half opaque red. */
const ALPHA_SRC = [
	"-f",
	"lavfi",
	"-i",
	"color=c=red:s=64x64:d=0.5:r=10,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(X,32),0,255)'",
];

describe("alpha video the browser cannot decode", () => {
	const mov = join(temp, "alpha.mov");
	const dir = join(temp, "derived");
	test("a ProRes 4444 .mov becomes one H.264 stream: color premultiplied above, alpha as gray below (#1347)", async () => {
		ffmpeg([
			...ALPHA_SRC,
			"-c:v",
			"prores_ks",
			"-profile:v",
			"4444",
			"-pix_fmt",
			"yuva444p10le",
			mov,
		]);
		const got = await playable(mov, dir);
		const out = got.file;
		expect(got).toMatchObject({ alpha: true, stacked: true, derived: true });
		expect(out).toBe(derivedPath(dir, mov, "alpha"));
		expect(out.endsWith(".mp4")).toBe(true);
		const rgb = ffmpeg([
			"-i",
			out,
			"-frames:v",
			"1",
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"-",
		]);
		expect(rgb.length).toBe(64 * 128 * 3); // 64x64 stacked to 64x128
		const px = (x: number, y: number) => {
			const i = (y * 64 + x) * 3;
			return [rgb[i], rgb[i + 1], rgb[i + 2]] as number[];
		};
		// top: the left half is transparent (premultiplied to black), the right half is red
		expect(px(10, 32).every((v) => v < 12)).toBe(true);
		expect(px(50, 32)[0]).toBeGreaterThan(200);
		expect(px(50, 32)[1]).toBeLessThan(40);
		// bottom: alpha as gray, 0 on the left and 255 on the right
		expect(px(10, 64 + 32)[0]).toBeLessThan(12);
		expect(px(50, 64 + 32)[0]).toBeGreaterThan(243);
	});

	test("the copy is made once and reused; a file without alpha is served as it is", async () => {
		const first = (await playable(mov, dir)).file;
		const at = statSync(first).mtimeMs;
		expect((await playable(mov, dir)).file).toBe(first);
		expect(statSync(first).mtimeMs).toBe(at);
		expect((await playable(first, dir)).derived).toBe(false);
		const plain = join(temp, "plain.mov");
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"color=c=blue:s=64x64:d=0.5:r=10",
			"-c:v",
			"mpeg4",
			plain,
		]);
		expect((await playable(plain, dir)).derived).toBe(false);
	});

	test("ProRes without alpha becomes H.264 without B-frames, with its picture", async () => {
		const prores = join(temp, "prores.mov");
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=64x64:d=0.5:r=10",
			"-c:v",
			"prores_ks",
			"-profile:v",
			"2",
			"-pix_fmt",
			"yuv422p10le",
			prores,
		]);
		const got = await playable(prores, dir);
		expect(got).toMatchObject({ alpha: false, derived: true });
		expect(got.file.endsWith(".mp4")).toBe(true);
		const info = JSON.parse(
			new TextDecoder().decode(
				Bun.spawnSync([
					FFMPEG.replace(/ffmpeg$/, "ffprobe"),
					"-v",
					"error",
					"-show_entries",
					"stream=codec_name,has_b_frames",
					"-of",
					"json",
					got.file,
				]).stdout,
			),
		) as { streams: { codec_name: string; has_b_frames: number }[] };
		expect(info.streams[0]).toMatchObject({
			codec_name: "h264",
			has_b_frames: 0,
		});
		const rgb = ffmpeg([
			"-i",
			got.file,
			"-frames:v",
			"1",
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"-",
		]);
		expect(rgb[0]).toBeGreaterThan(200);
		expect(rgb[1]).toBeLessThan(60);
	});
});

describe("a file over 2 GB", () => {
	const big = join(temp, "big.mp4");
	ffmpeg([
		"-f",
		"lavfi",
		"-i",
		"color=c=gray:s=64x64:d=1:r=10",
		"-c:v",
		"mpeg4",
		"-movflags",
		"+faststart",
		big,
	]);
	truncateSync(big, 3 * 1024 * 1024 * 1024); // sparse: the bytes after the movie are holes

	test("it is over 2 GB", () => {
		expect(statSync(big).size).toBe(3 * 1024 ** 3);
	});

	test("hashing streams it without reading it whole", async () => {
		const h = await hashFile(big);
		expect(h.bytes).toBe(3 * 1024 ** 3);
		expect(h.sha256).toMatch(/^[0-9a-f]{64}$/);
	}, 120_000);
});

describe("a file ffprobe cannot read", () => {
	// 7b9b23d06 (#1305), 025c0496e (#1328): an unreadable first probe must allow a later valid one at the same cache key.
	test("a repaired ProRes file is re-probed even when its name, size and modification time are unchanged", async () => {
		const sample = join(temp, "probe-source.mov");
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"color=c=red:s=64x48:d=0.3:r=10",
			"-c:v",
			"prores_ks",
			"-pix_fmt",
			"yuv422p10le",
			sample,
		]);
		const good = readFileSync(sample);
		for (const tag of ["a", "b", "c"]) {
			const testFile = join(temp, `repair-${tag}.mov`);
			const time = new Date("2020-01-01T00:00:00.000Z");
			writeFileSync(testFile, Buffer.alloc(good.length, tag));
			utimesSync(testFile, time, time);
			const before = statSync(testFile);
			expect((await needOf(testFile)).need).toBe("none");
			writeFileSync(testFile, good);
			utimesSync(testFile, time, time);
			expect(statSync(testFile)).toMatchObject({
				size: before.size,
				mtimeMs: before.mtimeMs,
			});
			expect((await needOf(testFile)).need).toBe("plain");
		}
	});
	test("is handed on as it is, not refused", async () => {
		const junk = join(temp, "junk.mp4");
		await Bun.write(junk, "not a video");
		expect(await playable(junk, join(temp, "derived"))).toEqual({
			file: junk,
			alpha: false,
			stacked: false,
			derived: false,
		});
	});
});

describe("a VP9 alpha WebM", () => {
	test("is derived the same way, and its alpha is kept (ffmpeg reads it with libvpx-vp9)", async () => {
		const webm = join(temp, "alpha.webm");
		ffmpeg([
			...ALPHA_SRC,
			"-c:v",
			"libvpx-vp9",
			"-pix_fmt",
			"yuva420p",
			"-auto-alt-ref",
			"0",
			webm,
		]);
		const got = await playable(webm, join(temp, "derived"));
		expect(got).toMatchObject({ alpha: true, stacked: true, derived: true });
		const rgb = ffmpeg([
			"-i",
			got.file,
			"-frames:v",
			"1",
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"-",
		]);
		const bottom = (x: number, y: number) =>
			rgb[((64 + y) * 64 + x) * 3] as number;
		expect(bottom(10, 32)).toBeLessThan(12); // transparent half
		expect(bottom(50, 32)).toBeGreaterThan(243); // opaque half
	});
});

function probeField(file: string, field: string): string {
	const r = Bun.spawnSync([
		FFPROBE,
		"-v",
		"error",
		"-select_streams",
		"v:0",
		"-show_entries",
		`stream=${field}`,
		"-of",
		"csv=p=0",
		file,
	]);
	return new TextDecoder().decode(r.stdout).trim();
}

describe("RGB sources keep their colour (#1305)", () => {
	// 7b9b23d06: the tag and encoded YUV pixels must agree on BT.709 for each primary and neutral colour.
	test("RGB animation colours are encoded with the BT.709 matrix recorded in their derived file", async () => {
		for (const [hex, rgb] of [
			["ff0000", [1, 0, 0]],
			["00ff00", [0, 1, 0]],
			["0000ff", [0, 0, 1]],
			["ffffff", [1, 1, 1]],
		] as const) {
			const mov = join(temp, `rgb-${hex}.mov`);
			ffmpeg([
				"-f",
				"lavfi",
				"-i",
				`color=c=0x${hex}:s=96x64:d=0.5:r=10,format=rgb24`,
				"-c:v",
				"qtrle",
				mov,
			]);
			const got = await playable(mov, join(temp, "derived-rgb"));
			expect(got.derived).toBe(true);
			expect(probeField(got.file, "color_space")).toBe("bt709");
			const yuv = ffmpeg([
				"-i",
				got.file,
				"-frames:v",
				"1",
				"-vf",
				"crop=2:2:10:10,format=yuv444p",
				"-f",
				"rawvideo",
				"-",
			]);
			const [r, g, b] = rgb;
			const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
			const planes = [
				16 + 219 * y,
				128 + (112 * (b - y)) / (1 - 0.0722),
				128 + (112 * (r - y)) / (1 - 0.2126),
			];
			for (const [i, want] of planes.entries())
				expect(
					Math.abs(Number(yuv[4 * i]) - want),
					`${hex} plane ${i}`,
				).toBeLessThan(3);
		}
	});

	test("a YUV source keeps the tags it has (no matrix is invented)", async () => {
		const mov = join(temp, "yuv.mov");
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"color=c=0x00ff00:s=96x64:d=0.5:r=10,format=yuv422p10le",
			"-c:v",
			"prores_ks",
			mov,
		]);
		const got = await playable(mov, join(temp, "derived-rgb"));
		expect(got.derived).toBe(true);
		expect(probeField(got.file, "color_space")).not.toBe("bt709");
	});
});

describe("conversions are limited", () => {
	test("at most MAX_CONVERSIONS x264 runs at once, the rest wait", async () => {
		const files = Array.from({ length: MAX_CONVERSIONS + 3 }, (_, i) => {
			const f = join(temp, `many-${i}.mov`);
			ffmpeg([
				"-f",
				"lavfi",
				"-i",
				`color=c=0x${(i * 40 + 16).toString(16).padStart(2, "0")}8040:s=96x64:d=2:r=10,format=yuv422p10le`,
				"-c:v",
				"prores_ks",
				f,
			]);
			return f;
		});
		await Promise.all(
			files.map((f) => playable(f, join(temp, "derived-many"))),
		);
		expect(conversionStats.peak).toBeGreaterThan(0);
		expect(conversionStats.peak).toBeLessThanOrEqual(MAX_CONVERSIONS);
	});
});

describe("a conversion several callers wait on", () => {
	// 1b8496bc5 (#1417): canceling a subset of waiters leaves every other waiter sharing one finished conversion.
	test("shared conversions survive every nonempty proper subset of three waiters cancelling", async () => {
		const src = join(temp, "waiter-masks.mov");
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"testsrc2=s=128x96:d=0.5:r=15,format=yuv422p10le",
			"-c:v",
			"prores_ks",
			src,
		]);
		for (let mask = 1; mask < 7; mask++) {
			const dir = join(temp, `wait-cache-${mask}`);
			const signals = Array.from({ length: 3 }, () => new AbortController());
			const pending = signals.map((c) => playable(src, dir, c.signal));
			const settled = Promise.allSettled(pending);
			for (const [i, c] of signals.entries()) if (mask & (1 << i)) c.abort();
			const results = await settled;
			const paths = new Set<string>();
			for (const [i, result] of results.entries()) {
				expect(result.status).toBe(mask & (1 << i) ? "rejected" : "fulfilled");
				if (result.status === "fulfilled") {
					expect(result.value.derived).toBe(true);
					paths.add(result.value.file);
				}
			}
			expect(paths.size).toBe(1);
		}
	}, 20_000);
	/** A ProRes clip long enough that its conversion is still running when a caller gives up. */
	const slowClip = (name: string) => {
		const f = join(temp, name);
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"testsrc2=s=1280x720:d=8:r=30,format=yuv422p10le",
			"-c:v",
			"prores_ks",
			f,
		]);
		return f;
	};

	test("one caller's cancel ends only its own wait; the others get the copy", async () => {
		const file = slowClip("shared.mov");
		const dir = join(temp, "derived-shared");
		const cancel = new AbortController();
		const first = playable(file, dir, cancel.signal);
		const second = playable(file, dir);
		await Bun.sleep(150);
		cancel.abort();
		await expect(first).rejects.toThrow();
		const got = await second;
		expect(got.derived).toBe(true);
		expect(statSync(got.file).size).toBeGreaterThan(0);
	}, 60_000);

	test("when every caller has given up, the conversion stops and leaves no file", async () => {
		const file = slowClip("alone.mov");
		const dir = join(temp, "derived-alone");
		const cancel = new AbortController();
		const only = playable(file, dir, cancel.signal);
		await Bun.sleep(150);
		cancel.abort();
		await expect(only).rejects.toThrow();
		await Bun.sleep(300);
		expect(existsSync(derivedPath(dir, file, "plain"))).toBe(false);
		expect(readdirSync(dir).filter((f) => f.includes(".part"))).toEqual([]);
	}, 60_000);

	test("a caller already cancelled starts no conversion; the next caller gets its copy", async () => {
		const file = join(temp, "cancelled-first.mov");
		ffmpeg([
			"-f",
			"lavfi",
			"-i",
			"testsrc2=s=160x96:d=1:r=10,format=yuv422p10le",
			"-c:v",
			"prores_ks",
			file,
		]);
		const dir = join(temp, "derived-cancelled-first");
		const cancel = new AbortController();
		const reason = new Error("the export was cancelled");
		cancel.abort(reason);
		await expect(playable(file, dir, cancel.signal)).rejects.toBe(reason);
		// a conversion of this small clip is done well within this wait: none may have run
		await Bun.sleep(1_500);
		expect(existsSync(derivedPath(dir, file, "plain"))).toBe(false);
		const got = await playable(file, dir);
		expect(got.derived).toBe(true);
		expect(statSync(got.file).size).toBeGreaterThan(0);
	}, 60_000);
});
