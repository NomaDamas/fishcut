// The ffmpeg build (#1114) runs in a folder only the person building can reach: a fixed shared path such as
// /tmp/<name> could be made first, or symlinked, by another user of the machine to change the build or to turn the
// script's rm -rf elsewhere. These tests run the script's own private_dir, read how build() uses it,
// and look for build, temp or home paths in the built programs.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "../../../scripts/ffmpeg/build.sh");
const source = readFileSync(script, "utf8");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "ffmpeg-build-test-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Runs private_dir from the sourced script with TMPDIR set, and returns the folder it printed. */
function privateDir(parent = tmp): string {
	const run = Bun.spawnSync(
		["bash", "-c", 'source "$1" && private_dir', "bash", script],
		{
			env: { ...process.env, TMPDIR: parent },
		},
	);
	expect(run.stderr.toString()).toBe("");
	expect(run.exitCode).toBe(0);
	return run.stdout.toString().trim();
}

/** The body of one shell function of the script. */
function fn(name: string): string {
	const start = source.indexOf(`\n${name}() {\n`);
	expect(start).toBeGreaterThan(-1);
	return source.slice(start, source.indexOf("\n}\n", start));
}

describe("ffmpeg build folder", () => {
	test("private_dir makes a new folder per build: random name, mode 700, owned by this user, no symlink", () => {
		// 5d25216ac (#1114): independent builds allocate a fresh directory under the requested temporary root.
		const seen = new Set<string>();
		for (const prefix of ["plain", "with spaces", "중첩/tmp"]) {
			const parent = join(tmp, prefix);
			mkdirSync(parent, { recursive: true });
			for (let build = 0; build < 3; build++) {
				const dir = privateDir(parent);
				expect(seen.has(dir)).toBe(false);
				seen.add(dir);
				expect(dir.startsWith(`${parent}/fishcut-ffmpeg.`)).toBe(true);
				const st = lstatSync(dir);
				expect(st.isDirectory()).toBe(true);
				expect(st.isSymbolicLink()).toBe(false);
				expect(st.mode & 0o777).toBe(0o700);
				expect(st.uid).toBe(process.getuid?.() ?? -1);
				expect(realpathSync(dir)).toBe(dir);
			}
		}
	});

	test("build() works only in private_dir's folder and removes it on exit", () => {
		const build = fn("build");
		expect(build).toContain("work=$(private_dir)");
		expect(build).toContain(`trap 'rm -rf "$work"' EXIT`);
		// no fixed shared work path anywhere in the script
		expect(source).not.toMatch(/work_base|\/private\/tmp|="?\/tmp\//);
	});

	test("FFmpeg's configure line (printed by ffmpeg -version) holds no path into the build folder", () => {
		const build = fn("build");
		const configure = build.slice(
			build.indexOf("./configure --prefix=/fishcut-ffmpeg"),
		);
		const call = configure.slice(0, configure.indexOf("make -j"));
		expect(call).toContain('--extra-cflags="$ffmpeg_cflags"');
		expect(call).toContain('--extra-ldflags="$ffmpeg_ldflags"');
		expect(call).not.toMatch(/\$work|\$prefix|\$cflags|\$ldflags|\$prefix_map/);
		const flags = build.match(/local ffmpeg_cflags=.*$/m)?.[0] ?? "";
		expect(flags).not.toMatch(/\$work|\$prefix\b|\$prefix_map/);
		// the libraries keep their build paths out through -ffile-prefix-map
		expect(source).toContain(
			'prefix_map="-ffile-prefix-map=$work=/fishcut-ffmpeg"',
		);
	});

	// the build of this checkout's pin, when it is built: no build folder path (random, so it would also break
	// reproducibility), no temp or home folder
	const built = Bun.spawnSync(["bash", script, "dir"]).stdout.toString().trim();
	test.skipIf(!existsSync(join(built, "bin/ffmpeg")))(
		"the built ffmpeg and ffprobe name no build, temp or home folder",
		() => {
			for (const name of ["ffmpeg", "ffprobe"]) {
				const bytes = readFileSync(join(built, "bin", name)).toString("latin1");
				for (const bad of [
					"/fishcut-ffmpeg.",
					"/var/folders/",
					"/private/tmp/",
					`${homedir()}/`,
				]) {
					expect(`${name}: ${bytes.includes(bad) ? bad : "clean"}`).toBe(
						`${name}: clean`,
					);
				}
			}
		},
	);
});
