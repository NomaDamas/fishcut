// AC-4's 프리비즈 clip rule (#1588) on broken controls: a clip that holds one frame while the reference moves, a clip
// that stays still while the track says the person moves, and a still person under a moving camera all fail; a clip
// that moves with its cut passes. The ffmpeg part reads real encoded clips: a moving test pattern and the same clip
// with its tail held (`tpad` clone, what the old producer did).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG, ffmpegMissing } from "@fishcut/core/ffmpeg";
import {
	clipChanges,
	PREVIZ_CLIP_RULES,
	previzClipVerdict,
} from "../src/remake-proof/previz-clip.ts";

const moving = (n: number, level = 1.2) =>
	Array.from({ length: n }, (_, i) => level + 0.3 * Math.sin(i));
const track = { hands: 0.4, objects: 0.1, head_deg: 5, body: 0.2 };

describe("previz clip verdict", () => {
	test("a clip that moves with its cut passes", () => {
		const v = previzClipVerdict({
			clip: moving(40),
			reference: moving(40, 0.8),
			track,
			wrists: { track: 0.3, drawn: 0.28 },
			seconds: 41 / 30,
		});
		expect(v.problems).toEqual([]);
		expect(v.pass).toBe(true);
	});

	test("a held tail while the reference moves fails; a still stretch where the reference is still too passes", () => {
		const held = [...moving(12), ...new Array(20).fill(0)];
		const v = previzClipVerdict({
			clip: held,
			reference: moving(32),
			track,
			seconds: 33 / 30,
		});
		expect(v.pass).toBe(false);
		expect(v.problems[0]).toMatch(
			/holds one frame for 21 frames from frame 12/,
		);
		const calm = previzClipVerdict({
			clip: held,
			reference: [...moving(12), ...new Array(20).fill(0.02)],
			track: null,
			seconds: 33 / 30,
		});
		expect(calm.problems.filter((p) => p.startsWith("holds"))).toEqual([]);
	});

	test("a hold shorter than hold_frames is a pause, not a held frame", () => {
		const short = PREVIZ_CLIP_RULES.hold_frames - 2;
		const v = previzClipVerdict({
			clip: [...moving(10), ...new Array(short).fill(0), ...moving(10)],
			reference: moving(20 + short),
			track: null,
			seconds: 1,
		});
		expect(v.pass).toBe(true);
	});

	test("a still clip while the track says the person moves fails", () => {
		const v = previzClipVerdict({
			clip: new Array(30).fill(0.005),
			reference: moving(30),
			track,
			seconds: 1,
		});
		expect(v.problems.some((p) => p.startsWith("static"))).toBe(true);
	});

	test("only the camera moving while the drawn hands stay put fails", () => {
		const v = previzClipVerdict({
			clip: moving(30),
			reference: moving(30),
			track,
			wrists: { track: 0.3, drawn: 0.01 },
			seconds: 1,
		});
		expect(v.problems).toHaveLength(1);
		expect(v.problems[0]).toMatch(/drawn hands travel/);
	});
});

const have = ffmpegMissing() === undefined;
const temp = mkdtempSync(join(tmpdir(), "fishcut-test-previz-clip-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe("previz clip frames", () => {
	(have ? test : test.skip)(
		"a moving pattern changes every frame; the same clip with a held tail reads as still from the hold on",
		() => {
			const make = (out: string, vf: string) => {
				const r = Bun.spawnSync([
					FFMPEG,
					"-v",
					"error",
					"-y",
					"-f",
					"lavfi",
					"-i",
					"testsrc2=size=108x192:rate=30:duration=1",
					"-vf",
					vf,
					"-frames:v",
					"30",
					"-c:v",
					"libx264",
					"-pix_fmt",
					"yuv420p",
					out,
				]);
				expect(r.exitCode).toBe(0);
				expect(existsSync(out)).toBe(true);
			};
			const a = join(temp, "moving.mp4");
			const b = join(temp, "held.mp4");
			make(a, "null");
			make(b, "trim=end_frame=10,tpad=stop_mode=clone:stop=20");
			const ca = clipChanges(a, { frames: 30, fps: 30 }) ?? [];
			// 26e62ea7e: a requested interval requires that many decoded frames, including intervals starting partway in.
			for (const start of [0, 3, 6, 15]) {
				const available = 30 - start;
				for (const length of [
					2,
					available - 1,
					available,
					available + 1,
					available + 3,
				]) {
					const changes = clipChanges(a, {
						start_s: start / 30,
						frames: length,
						fps: 30,
					});
					if (length > available) expect(changes).toBeNull();
					else expect(changes?.length).toBe(length - 1);
				}
			}
			const cb = clipChanges(b, { frames: 30, fps: 30 }) ?? [];
			expect(ca).toHaveLength(29);
			expect(clipChanges(a, { frames: 31, fps: 30 })).toBeNull();
			expect(Math.min(...ca)).toBeGreaterThan(PREVIZ_CLIP_RULES.still);
			expect(cb.slice(10).every((x) => x < PREVIZ_CLIP_RULES.still)).toBe(true);
			const v = previzClipVerdict({
				clip: cb,
				reference: ca,
				track,
				seconds: 1,
			});
			expect(v.pass).toBe(false);
			expect(
				previzClipVerdict({ clip: ca, reference: ca, track, seconds: 1 }).pass,
			).toBe(true);
		},
	);
});
