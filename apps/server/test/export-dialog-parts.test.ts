// Export dialog parts on the daemon side (#1145): the renderer's failures always read as words (a DOMException
// from WebCodecs used to reach the job record as "[object Object]"), a typed file name never replaces another
// document's export, and the codec list follows what this ffmpeg can make.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coverArgs } from "../src/export/cover.ts";
import { codecAvailability } from "../src/export/encoders.ts";
import { plainError } from "../src/export/page/plain-error.ts";
import {
	type RenderNames,
	selectRenderOutput,
} from "../src/export/render-output.ts";

describe("renderer failures", () => {
	test("a DOMException keeps its name and message", () => {
		const e = plainError(
			new DOMException(
				"Failed to execute 'drawImage': The VideoFrame has been closed",
				"InvalidStateError",
			),
		);
		expect(e).toBeInstanceOf(Error);
		expect(e.message).toBe(
			"InvalidStateError: Failed to execute 'drawImage': The VideoFrame has been closed",
		);
	});

	test("an Error passes through; nothing becomes [object Object]", () => {
		const err = new Error("frame at 1 µs not decoded");
		expect(plainError(err)).toBe(err);
		for (const value of [{}, { code: 3 }, "text", 42, null, undefined]) {
			const m = plainError(value).message;
			expect(m.length).toBeGreaterThan(0);
			expect(m).not.toContain("[object Object]");
		}
		expect(plainError({ code: 3 }).message).toBe('{"code":3}');
	});
});

describe("typed export names", () => {
	test("a free name stays; the same document state keeps it; another state gets -2, -3", () => {
		const dir = mkdtempSync("/tmp/fc-typed-output.");
		try {
			const names: RenderNames = {
				project: dir,
				folder: dir,
				stem: "쇼츠",
				ext: ".mp4",
				revision: null,
				hash: "aaa",
				audioExt: null,
				coverDir: null,
			};
			const next = () => selectRenderOutput(names).name;
			expect(next()).toBe("쇼츠.mp4");
			writeFileSync(join(dir, "쇼츠.mp4"), "aaa");
			mkdirSync(join(dir, ".fishcut"));
			writeFileSync(
				join(dir, ".fishcut", "exports.jsonl"),
				JSON.stringify({
					path: "쇼츠.mp4",
					document_hash: "aaa",
					bytes: 3,
					created_at: new Date().toISOString(),
				}),
			);
			expect(next()).toBe("쇼츠.mp4");
			names.hash = "bbb";
			expect(next()).toBe("쇼츠-2.mp4");
			writeFileSync(join(dir, "쇼츠-2.mp4"), "unknown");
			expect(next()).toBe("쇼츠-3.mp4");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("codec availability", () => {
	test("a codec is on only when its encoder is listed", () => {
		const list = codecAvailability(new Set(["libx264", "prores_ks"]));
		const on = (id: string) => list.find((c) => c.id === id)?.available;
		expect(on("h264")).toBe(true);
		expect(on("prores_422_hq")).toBe(true);
		expect(on("hevc")).toBe(false);
		expect(list.find((c) => c.id === "hevc")?.reason).toContain("libx265");
	});
});

describe("the export cover's ffmpeg arguments (#1164)", () => {
	test("a frame cover selects that output frame of the finished file; an image cover fills the video size", () => {
		const frame = coverArgs({
			video: "/p/a.mp4",
			frame: 15,
			image: null,
			width: 720,
			height: 1280,
			out: "/p/a.cover.jpg",
		});
		expect(frame).toContain("/p/a.mp4");
		expect(frame[frame.indexOf("-vf") + 1]).toBe("select=eq(n\\,15)");
		expect(frame.slice(-1)).toEqual(["/p/a.cover.jpg"]);
		const image = coverArgs({
			video: "/p/a.mp4",
			frame: null,
			image: "/p/media/still.png",
			width: 720,
			height: 1280,
			out: "/p/a.cover.jpg",
		});
		expect(image).toContain("/p/media/still.png");
		expect(image).not.toContain("/p/a.mp4");
		expect(image[image.indexOf("-vf") + 1]).toBe(
			"scale=720:1280:force_original_aspect_ratio=increase:flags=lanczos,crop=720:1280",
		);
	});
});
