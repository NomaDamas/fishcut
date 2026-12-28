// No caller finds ffmpeg or ffprobe on PATH (#1114): TypeScript and JavaScript take FFMPEG/FFPROBE from
// packages/core/ffmpeg, Python and shell take $FISHCUT_FFMPEG/$FISHCUT_FFPROBE that their caller sets
// (ffmpegEnv). This reads every tracked code file and fails on a program name in a command position.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM_ROOT } from "../program-root.ts";
import {
	FFMPEG,
	FFMPEG_ENV,
	FFPROBE,
	FFPROBE_ENV,
	ffmpegBuildId,
	ffmpegEnv,
	ffmpegHome,
} from "./index.ts";
import { pathCallers } from "./path-callers.ts";

describe("the pinned ffmpeg", () => {
	test("no caller finds ffmpeg or ffprobe on PATH", () => {
		expect(pathCallers()).toEqual([]);
	});

	test("the check finds a PATH caller in each language and leaves the pinned ones alone", () => {
		const root = mkdtempSync(join(tmpdir(), "ffmpeg-callers."));
		try {
			const files: Record<string, string> = {
				"a.ts":
					'Bun.spawnSync(["ffmpeg", "-i", x]);\nBun.spawn([FFMPEG, "-i", x]);\n',
				"b.ts": 'const tool = Bun.which("ffprobe") ?? "ffprobe";\n',
				"c.py":
					'subprocess.run(["ffprobe", "-v", "error"])\nshutil.which("ffmpeg")\nr["ffmpeg"]\n',
				"d.sh":
					'ffmpeg -i "$a" "$b"\nout=$(ffprobe -v error "$a")\n"$FISHCUT_FFMPEG" -i "$a"\n# ffmpeg in a comment\n',
				"e.md": "run ffmpeg -i a b\n",
			};
			for (const [name, body] of Object.entries(files))
				writeFileSync(join(root, name), body);
			Bun.spawnSync(["git", "init", "-q"], { cwd: root });
			Bun.spawnSync(["git", "add", "."], { cwd: root });
			const hits = pathCallers(root).map((h) =>
				h.split(":").slice(0, 2).join(":"),
			);
			expect([...new Set(hits)].sort()).toEqual([
				"a.ts:1",
				"b.ts:1",
				"c.py:1",
				"c.py:2",
				"d.sh:1",
				"d.sh:2",
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	// 496539a7a (#1114): listing the tools is ordinary data, independently of their ordering or source-language whitespace.
	test("arrays of tool names are distinct from command argument arrays", () => {
		const root = mkdtempSync(join(tmpdir(), "ffmpeg-names."));
		try {
			const names = ["ffmpeg", "ffprobe"];
			for (const ext of ["ts", "py"]) {
				const lines = [];
				for (const ordered of [names, names.toReversed()])
					for (const space of ["", " ", "  "])
						lines.push(
							`tools = [${ordered.map((name) => JSON.stringify(name)).join(`,${space}`)}]`,
						);
				writeFileSync(join(root, `tools.${ext}`), lines.join("\n"));
			}
			expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(
				0,
			);
			expect(Bun.spawnSync(["git", "add", "."], { cwd: root }).exitCode).toBe(
				0,
			);
			expect(pathCallers(root)).toEqual([]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("the build id is the one scripts/ffmpeg/build.sh prints", () => {
		const out = Bun.spawnSync([
			"bash",
			join(PROGRAM_ROOT, "scripts/ffmpeg/build.sh"),
			"id",
		]);
		expect(out.exitCode).toBe(0);
		expect(out.stdout.toString().trim()).toBe(ffmpegBuildId() ?? "");
	});

	test("FFMPEG and FFPROBE are inside the build folder of this checkout", () => {
		expect(FFMPEG).toBe(join(ffmpegHome(), "bin", "ffmpeg"));
		expect(FFPROBE).toBe(join(ffmpegHome(), "bin", "ffprobe"));
	});

	test("a packed program folder uses its own ffmpeg folder", () => {
		const root = mkdtempSync(join(tmpdir(), "ffmpeg-packed."));
		try {
			mkdirSync(join(root, "ffmpeg/bin"), { recursive: true });
			writeFileSync(join(root, "ffmpeg/bin/ffmpeg"), "");
			expect(ffmpegHome(root, {})).toBe(join(root, "ffmpeg"));
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("programs Fishcut starts get the two paths and the bin folder first on PATH", () => {
		const env = ffmpegEnv({ PATH: "/opt/homebrew/bin:/usr/bin" }, "/x/build");
		expect(env[FFMPEG_ENV]).toBe("/x/build/bin/ffmpeg");
		expect(env[FFPROBE_ENV]).toBe("/x/build/bin/ffprobe");
		expect(env.PATH).toBe("/x/build/bin:/opt/homebrew/bin:/usr/bin");
		// not twice when applied again
		expect(ffmpegEnv(env, "/x/build").PATH).toBe(env.PATH);
	});
});
