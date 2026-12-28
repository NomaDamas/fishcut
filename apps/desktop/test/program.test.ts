// What the desktop main runs (program.cjs): the app's own program folder when packed, a checkout otherwise or with
// FISHCUT_REPO, tool folders on a Finder launch's PATH, and worker pages only for its own program folder.
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import {
	ffmpegHome,
	PROGRAM_FFMPEG_DIR,
} from "../../../packages/core/ffmpeg/index.ts";
import {
	BUILT_IN_APPS_FILE,
	readBuiltInApps,
} from "../../../packages/core/publishing/apps.ts";
import { sourceStamp } from "../../server/src/build.ts";
import {
	listProductionGuides,
	readProductionGuide,
} from "../../server/src/pi-production-guide.ts";
import { PACKED_APP_EXECUTABLE } from "../electron/locations.ts";
import {
	STAGED_PATHS,
	stageBuiltInApps,
	staged,
	stageFfmpeg,
	stageModules,
	stageProductionGuides,
	stageTerminalLauncher,
	stageUv,
	UV_PIN,
	uvRelease,
	webBuildRun,
} from "../stage.ts";

interface Cli {
	bun?: string;
	main?: string;
	cwd?: string;
	env?: Record<string, string | undefined>;
	error?: string;
}
const program = require("../program.cjs") as {
	PROGRAM_DIR: string;
	TOOL_DIRS: string[];
	checkoutDockIcon(
		platform: string,
		packed: boolean,
		desktopDir: string,
	): string | undefined;
	cliCommand(input: {
		packed: boolean;
		resourcesPath?: string;
		desktopDir?: string;
		env?: Record<string, string | undefined>;
		home: string;
		exists?: (path: string) => boolean;
	}): Cli;
	exportPage(root: string): string;
	exportPageEntry(argv: string[], root: string): string | undefined;
	skillRendererEntry(argv: string[], root: string): string | undefined;
	packedRoot(resourcesPath: string): string;
	toolPath(path: string | undefined, home: string, uvBin: string): string;
	UV_BIN: string;
	testAppIsolationError(
		env: Record<string, string | undefined>,
		home: string,
	): string | undefined;
};

const base = realpathSync(mkdtempSync(join(tmpdir(), "fishcutprogram.")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const HOME = "/home/someone";
const FINDER_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const pkg = JSON.parse(
	readFileSync(join(import.meta.dir, "../package.json"), "utf8"),
) as {
	name: string;
	productName?: string;
	build: {
		productName: string;
		mac: { icon: string };
		files: string[];
		extraResources: { from: string; to: string }[];
	};
};

// 67c47883b, 1b5b9131a: staging and the source stamp share the same runtime inputs.
test("packaging and the daemon agree on nested prompt records and neighboring runtime files", () => {
	const folder = join(base, "generated-stamp");
	mkdirSync(folder);
	for (const depth of [0, 1, 3]) {
		const nested = Array.from({ length: depth }, (_, i) => `level-${i}`);
		const date = `2026-12-0${depth + 1}`;
		for (const guides of [false, true]) {
			const parent = guides
				? "packages/core/templates/guides"
				: "apps/server/src";
			for (const stem of [date, `runtime-${depth}`]) {
				for (const suffix of [".json", ".json.tmp", ".json.bak"]) {
					const path = join(parent, ...nested, "prompts", stem + suffix);
					const runtime = suffix === ".json.bak" || (!guides && stem !== date);
					const before = sourceStamp(folder, {});
					mkdirSync(dirname(join(folder, path)), { recursive: true });
					writeFileSync(join(folder, path), "generated");
					expect(staged(path), path).toBe(runtime);
					expect(sourceStamp(folder, {}) !== before, path).toBe(runtime);
				}
			}
		}
	}
});

// 41ca18498 (#1983): only a stock macOS Electron launched from a checkout needs its Dock icon set at startup.
test("the startup mode selects the bundled artwork for every macOS checkout location", () => {
	for (const platform of ["darwin", "linux", "win32"]) {
		for (const packed of [false, true]) {
			for (const name of ["Fishcut", "checkout with spaces", "편집기"]) {
				const dir = join(base, name, "apps", "desktop");
				const expected =
					platform === "darwin" && !packed
						? join(dir, pkg.build.mac.icon)
						: undefined;
				expect(program.checkoutDockIcon(platform, packed, dir)).toBe(expected);
			}
		}
	}
});

describe("cliCommand", () => {
	test("packed: the app's own program folder and bun, no checkout", () => {
		const cli = program.cliCommand({
			packed: true,
			resourcesPath: "/Applications/fishcut.app/Contents/Resources",
			env: { PATH: FINDER_PATH },
			home: HOME,
		});
		const root = "/Applications/fishcut.app/Contents/Resources/fishcut";
		expect(cli).toMatchObject({
			bun: `${root}/bin/bun`,
			main: `${root}/apps/cli/main.ts`,
			cwd: root,
		});
		expect(cli.env?.PATH?.split(":").slice(0, 3)).toEqual([
			"/opt/homebrew/bin",
			"/opt/homebrew/sbin",
			"/usr/local/bin",
		]);
		expect(cli.env?.PATH).toEndWith(`${FINDER_PATH}:${root}/${program.UV_BIN}`);
	});

	test("packed with FISHCUT_REPO: that checkout's CLI on the person's bun", () => {
		const repo = join(base, "repo");
		mkdirSync(join(repo, "apps/cli"), { recursive: true });
		writeFileSync(join(repo, "apps/cli/main.ts"), "");
		const cli = program.cliCommand({
			packed: true,
			resourcesPath: "/x/Resources",
			env: { FISHCUT_REPO: repo, FISHCUT_BUN: "/opt/bun", PATH: FINDER_PATH },
			home: HOME,
		});
		expect(cli).toMatchObject({
			bun: "/opt/bun",
			main: join(repo, "apps/cli/main.ts"),
			cwd: repo,
		});
	});

	test("packed with a FISHCUT_REPO that is not a checkout: an error, nothing to pick", () => {
		for (const repo of [join(base, "nothing"), "relative/dir"]) {
			const cli = program.cliCommand({
				packed: true,
				resourcesPath: "/x/Resources",
				env: { FISHCUT_REPO: repo },
				home: HOME,
			});
			expect(cli.error).toContain("is not a fishcut checkout");
			expect(cli.main).toBeUndefined();
		}
	});

	test("unpacked: the checkout this file sits in, environment as is", () => {
		const desktopDir = resolve(import.meta.dir, "..");
		const env = { PATH: "/custom" };
		const cli = program.cliCommand({
			packed: false,
			desktopDir,
			env,
			home: HOME,
			exists: () => false,
		});
		const repo = resolve(desktopDir, "../..");
		expect(cli).toMatchObject({
			bun: "bun",
			main: join(repo, "apps/cli/main.ts"),
			cwd: repo,
		});
		expect(cli.env).toBe(env);
	});
});

describe("test app isolation", () => {
	test("does not alter the installed app's default workspace", () => {
		expect(program.testAppIsolationError({}, HOME)).toBeUndefined();
	});

	test("requires an explicit data folder and socket for a test app", () => {
		expect(
			program.testAppIsolationError({ FISHCUT_TEST_APP: "1" }, HOME),
		).toContain("FISHCUT_DATA_DIR");
		expect(
			program.testAppIsolationError(
				{ FISHCUT_TEST_APP: "1", FISHCUT_DATA_DIR: "/tmp/fishcut-test" },
				HOME,
			),
		).toContain("FISHCUT_SOCKET");
	});

	test("accepts a throwaway workspace for a test app", () => {
		expect(
			program.testAppIsolationError(
				{
					FISHCUT_TEST_APP: "1",
					FISHCUT_DATA_DIR: "/tmp/fishcut-test/data",
					FISHCUT_SOCKET: "/tmp/fishcut-test/daemon.sock",
				},
				HOME,
			),
		).toBeUndefined();
	});

	test("rejects the real workspace for a test app", () => {
		const data = `${HOME}/.fishcut`;
		expect(
			program.testAppIsolationError(
				{
					FISHCUT_TEST_APP: "1",
					FISHCUT_DATA_DIR: data,
					FISHCUT_SOCKET: `${data}/daemon.sock`,
				},
				HOME,
			),
		).toContain("real Fishcut workspace");
	});

	test("rejects a real data folder or socket even when the other endpoint is temporary", () => {
		const data = `${HOME}/.fishcut`;
		for (const env of [
			{
				FISHCUT_TEST_APP: "1",
				FISHCUT_DATA_DIR: data,
				FISHCUT_SOCKET: "/tmp/fishcut-test/daemon.sock",
			},
			{
				FISHCUT_TEST_APP: "1",
				FISHCUT_DATA_DIR: "/tmp/fishcut-test/data",
				FISHCUT_SOCKET: `${data}/daemon.sock`,
			},
		])
			expect(program.testAppIsolationError(env, HOME)).toContain(
				"real Fishcut workspace",
			);
	});
});

describe("toolPath", () => {
	const UV = "/A.app/Contents/Resources/fishcut/uv/bin";
	const toolPath = (path: string | undefined) =>
		program.toolPath(path, HOME, UV);

	test("adds each tool folder once, in front, keeping the rest in place", () => {
		const path = toolPath(`/opt/homebrew/bin:${FINDER_PATH}`);
		const parts = path.split(":");
		expect(parts.filter((p) => p === "/opt/homebrew/bin")).toHaveLength(1);
		expect(parts).toContain(`${HOME}/.local/bin`);
		expect(parts).toContain(`${HOME}/.bun/bin`);
		expect(path).toEndWith(`/opt/homebrew/bin:${FINDER_PATH}:${UV}`);
		const repeated = "/usr/bin:/opt/homebrew/bin:/bin:/opt/homebrew/bin:/bin";
		const normalized = toolPath(repeated);
		expect(normalized).toEndWith(`/usr/bin:/opt/homebrew/bin:/bin:/bin:${UV}`);
		expect(
			normalized.split(":").filter((p) => p === "/opt/homebrew/bin"),
		).toHaveLength(1);
		expect(toolPath(normalized)).toBe(normalized);
		expect(toolPath(undefined).split(":")).toHaveLength(
			program.TOOL_DIRS.length + 1,
		);
	});

	test("the app's own uv is last, so a uv the person installed comes first (#2809)", () => {
		expect(toolPath(`${UV}:${FINDER_PATH}`)).toEndWith(`${FINDER_PATH}:${UV}`);
		expect(
			toolPath(`${UV}:${FINDER_PATH}:${UV}`)
				.split(":")
				.filter((p) => p === UV),
		).toHaveLength(1);
	});
});

describe("exportPageEntry", () => {
	const root = join(base, "Resources", "fishcut");
	const page = program.exportPage(root);
	mkdirSync(join(page, ".."), { recursive: true });
	writeFileSync(page, "");

	test("runs only its own program folder's export page", () => {
		const argv = [
			"/app/fishcut",
			"--user-data-dir=/tmp/p",
			page,
			"/tmp/job.json",
		];
		expect(program.exportPageEntry(argv, root)).toBe(page);
		// the same file through another spelling of the path
		const other = join(root, "apps/server/src/export/../export/page/main.cjs");
		expect(program.exportPageEntry(["/app/fishcut", other], root)).toBe(page);
	});

	test("any other argument opens the window", () => {
		const elsewhere = join(base, "evil.cjs");
		writeFileSync(elsewhere, "");
		expect(program.exportPageEntry(["/app/fishcut"], root)).toBeUndefined();
		expect(
			program.exportPageEntry(["/app/fishcut", elsewhere], root),
		).toBeUndefined();
		// argv[0] is the binary, never the page
		expect(program.exportPageEntry([page], root)).toBeUndefined();
		expect(
			program.exportPageEntry(["/app/fishcut", page], join(base, "none")),
		).toBeUndefined();
	});
});

test("the packaged skill renderer starts only the built-in sandbox host beside an absolute job path", () => {
	const root = join(base, "packaged-renderer", "Resources", "fishcut");
	const file = "apps/server/src/skill-renderer/main.cjs";
	const page = join(root, file);
	const script = join(base, "skills", "a", "scripts", "main.cjs");
	for (const path of [page, script]) {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "");
	}
	const worker = (args: string[]) =>
		program.skillRendererEntry(["/app/fishcut", ...args], root);
	expect(staged(file)).toBe(true);
	expect(worker(["--user-data-dir=/tmp/p", page, "/tmp/job.json"])).toBe(page);
	expect(worker([script, "/tmp/job.json"])).toBeUndefined();
	expect(worker([page, script, "/tmp/job.json"])).toBeUndefined();
	expect(worker([page, "relative.json"])).toBeUndefined();
	expect(worker([page])).toBeUndefined();
	expect(worker([])).toBeUndefined();
});

describe("packing (package.json, stage.ts, electron/locations.ts agree)", () => {
	test("userData is ~/Library/Application Support/fishcut: productName at the top level", () => {
		// Electron names userData after package.json `productName`, else `name` (@fishcut/desktop)
		expect(pkg.productName).toBe("fishcut");
		expect(pkg.build.productName).toBe(pkg.productName as string);
	});

	test("the staged program folder lands at Contents/Resources/<PROGRAM_DIR>", () => {
		expect(pkg.build.extraResources).toEqual([
			{ from: `dist/stage/${program.PROGRAM_DIR}`, to: program.PROGRAM_DIR },
		]);
		expect(program.packedRoot("/A.app/Contents/Resources")).toBe(
			`/A.app/Contents/Resources/${program.PROGRAM_DIR}`,
		);
	});

	test("the export worker finds the app's Electron from the program folder", () => {
		const root = program.packedRoot("/A.app/Contents/Resources");
		expect(resolve(root, PACKED_APP_EXECUTABLE)).toBe(
			`/A.app/Contents/MacOS/${pkg.productName}`,
		);
	});

	test("the packed app carries terminal-command.cjs and everything main.cjs requires (#2239)", () => {
		const main = readFileSync(join(import.meta.dir, "../main.cjs"), "utf8");
		const required = [...main.matchAll(/require\("\.\/([\w.-]+\.cjs)"\)/g)].map(
			(m) => m[1] as string,
		);
		expect(required).toContain("terminal-command.cjs");
		for (const file of required) expect(pkg.build.files).toContain(file);
	});

	test("the packed app carries program.cjs and no checkout picker", () => {
		expect(pkg.build.files).toContain("program.cjs");
		expect(pkg.build.files).not.toContain("checkout.cjs");
	});

	test("stage.ts leaves out what the build stamp leaves out", () => {
		expect(STAGED_PATHS).toContain("packages/core");
		expect(staged("packages/core/program-root.ts")).toBe(true);
		expect(
			staged("packages/core/templates/guides/styles/dev-demo/settings.json"),
		).toBe(true);
		expect(staged("packages/core/providers/prompts/model.json")).toBe(true);
		expect(
			staged(
				"packages/core/providers/visual/hyperframes/python/tests/test_scripts.py",
			),
		).toBe(true);
		// the addon pins the app's `fishcut addons install hyperframes` and the audio-pack lookup read (#2238)
		for (const pin of [
			"packages/core/providers/visual/hyperframes/package.json",
			"packages/core/providers/visual/hyperframes/bun.lock",
			"packages/core/providers/visual/hyperframes/runtime.json",
			"packages/core/library/audio/pack.json",
			"packages/core/addons/addons.json",
			"packages/core/addons/addons.py",
		])
			expect(staged(pin)).toBe(true);
		// the version the daemon names to a program it starts (#2826)
		expect(STAGED_PATHS).toContain("apps/desktop/package.json");
		expect(staged("apps/desktop/package.json")).toBe(true);
		for (const out of [
			"apps/server/test/daemon.test.ts",
			"apps/server/README.md",
			"packages/core/document/document.test.ts",
			"packages/core/library/audio/.gitignore",
			"apps/web/dist/index.html",
			"packages/core/templates/guides/styles/dev-demo/prompts/2026-11-14.json",
			"packages/core/templates/guides/styles/dev-demo/prompts/2026-11-14.json.tmp",
			"packages/core/templates/prompts/2026-11-23.json",
		])
			expect(staged(out)).toBe(false);
	});

	test("the staged page names the staged folder's build, not the checkout's (#2088)", () => {
		// the checkout's stamp counts untracked files the app does not carry (an installed audio pack): the page built
		// there with that stamp called the app's daemon an old build of the same commit
		const stageDir = join(base, "stage-web");
		const identity = {
			git_sha: "0123456789abcdef0123456789abcdef01234567",
			source_stamp: "feedfacefeedface",
		};
		const run = webBuildRun(stageDir, identity, { PATH: process.env.PATH });
		expect(run.env.FISHCUT_BUILD_STAMP).toBe(identity.source_stamp);
		expect(run.env.FISHCUT_BUILD_SHA).toBe(identity.git_sha);
		const built = Bun.spawnSync(run.cmd, {
			cwd: resolve(import.meta.dir, "../../.."),
			env: run.env,
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(built.exitCode).toBe(0);
		const dist = join(stageDir, "apps/web/dist");
		const bundle = readdirSync(dist).find(
			(f) => f.startsWith("index-") && f.endsWith(".js"),
		);
		expect(bundle).toBeDefined();
		const text = readFileSync(join(dist, bundle as string), "utf8");
		expect(text).toContain(
			`"git_sha":"${identity.git_sha}","source_stamp":"${identity.source_stamp}"`,
		);
	}, 60_000);

	test("the build's built-in app client goes into the program folder; its value is never printed (#1120)", () => {
		const secret = "built-in-desktop-secret-NOT-PRINTED";
		const id = "5678-builtin.apps.googleusercontent.com";
		const printed: string[] = [];
		const warn = spyOn(console, "warn").mockImplementation(
			(...a: unknown[]) => void printed.push(a.map(String).join(" ")),
		);
		try {
			const folder = (name: string) => {
				const dir = join(base, name);
				mkdirSync(dir);
				return dir;
			};
			const with_ = folder("stage-with");
			const without = folder("stage-without");
			const bad = folder("stage-bad");
			expect(
				stageBuiltInApps(with_, {
					FISHCUT_BUILT_IN_YOUTUBE_CLIENT_ID: id,
					FISHCUT_BUILT_IN_YOUTUBE_CLIENT_SECRET: secret,
				}),
			).toEqual(["youtube"]);
			expect(readBuiltInApps(with_, {}).youtube).toEqual({
				clientId: id,
				clientSecret: secret,
			});
			// a source build: no file, a warning that names the variables
			expect(stageBuiltInApps(without, {})).toEqual([]);
			expect(existsSync(join(without, BUILT_IN_APPS_FILE))).toBe(false);
			expect(printed.join("\n")).toContain(
				"FISHCUT_BUILT_IN_YOUTUBE_CLIENT_ID",
			);
			// a wrong id is left out rather than packed
			expect(
				stageBuiltInApps(bad, {
					FISHCUT_BUILT_IN_YOUTUBE_CLIENT_ID: "not-an-id",
					FISHCUT_BUILT_IN_YOUTUBE_CLIENT_SECRET: secret,
				}),
			).toEqual([]);
			expect(existsSync(join(bad, BUILT_IN_APPS_FILE))).toBe(false);
			expect(printed.join("\n")).not.toContain(secret);
			expect(printed.join("\n")).not.toContain("not-an-id");
		} finally {
			warn.mockRestore();
		}
	});
});

describe("stageProductionGuides", () => {
	test("an app can read the same public guides at their original paths", () => {
		const stage = join(base, "packed-production-guides");
		stageProductionGuides(stage);
		for (const { path, topic } of listProductionGuides()) {
			expect(STAGED_PATHS).toContain(path);
			expect(staged(path)).toBe(true);
			expect(readProductionGuide({ path }, stage)).toEqual(
				readProductionGuide({ topic }),
			);
		}
		expect(staged(".agents/skills/fishcut/scripts/fishcut.py")).toBe(false);
		const approved =
			"packages/core/templates/guides/styles/dev-demo/refs/approved-topic-first";
		expect(staged(`${approved}/script.md`)).toBe(false);
		expect(staged(`${approved}/raw.json`)).toBe(false);
		expect(existsSync(join(stage, approved))).toBe(false);
		expect(staged("docs/production/README.md")).toBe(false);
		expect(staged(".agents/skills/fishcut/references/unlisted.md")).toBe(false);
		expect(existsSync(join(stage, ".agents/skills/fishcut/scripts"))).toBe(
			false,
		);

		const original = sourceStamp(stage, {});
		const mirrored = join(base, "other-packed-production-guides");
		stageProductionGuides(mirrored);
		expect(sourceStamp(mirrored, {})).toBe(original);
		writeFileSync(
			join(mirrored, ".agents/skills/fishcut/references/WORKFLOW.md"),
			"different guide",
		);
		expect(sourceStamp(mirrored, {})).not.toBe(original);
	});
});

describe("the packed skill (#2591)", () => {
	const SKILL = ".agents/skills/fishcut";
	const stage = join(base, "packed skill");
	stageProductionGuides(stage);
	stageTerminalLauncher(stage);
	const text = () => readFileSync(join(stage, SKILL, "SKILL.md"), "utf8");

	test("the CLI its instructions name is executable, three levels above the skill", () => {
		expect(text()).toContain("`<program>/bin/fishcut <CLI args>`");
		expect(text()).toContain("three levels above its real folder");
		const program = resolve(stage, SKILL, "../../..");
		expect(program).toBe(stage);
		expect(statSync(join(program, "bin/fishcut")).mode & 0o111).not.toBe(0);
	});

	test("every file the skill and the workflow send an agent to is packed", () => {
		// read by maintainers only: decision records, the glossary and the CapCut comparison's repository tools
		const outside = [
			"docs/decisions/2026-11.md",
			"docs/glossary.md",
			"docs/capcut/test-set.md",
			"docs/capcut/thresholds.md",
			"scripts/capcut-proof/README.md",
		];
		const checkout = resolve(import.meta.dir, "../../..");
		const listed = Bun.spawnSync(
			["git", "ls-files", "-z", "--", ...STAGED_PATHS],
			{ cwd: checkout },
		);
		expect(listed.exitCode).toBe(0);
		// a new file of a guide path is not tracked yet, so the guides are counted as staged
		const packed = [
			...listed.stdout.toString().split("\0").filter(Boolean).filter(staged),
			...listProductionGuides().map((guide) => guide.path),
		];
		const missing: string[] = [];
		for (const file of [
			`${SKILL}/SKILL.md`,
			".agents/skills/fishcut/references/WORKFLOW.md",
		])
			for (const match of readFileSync(join(stage, file), "utf8").matchAll(
				/\]\(([^)\s]+)\)/g,
			)) {
				const [link] = (match[1] as string).split("#");
				if (!link || link.includes("://")) continue;
				const path = relative(stage, resolve(stage, dirname(file), link));
				if (outside.includes(path)) continue;
				if (!packed.some((p) => p === path || p.startsWith(`${path}/`)))
					missing.push(`${file} -> ${path}`);
			}
		expect(missing).toEqual([]);
	});
});

describe("stageFfmpeg", () => {
	test("copies the pinned build into the program folder, where PROGRAM_ROOT finds it in the app", () => {
		const home = join(base, "ffmpeg-build");
		mkdirSync(join(home, "bin"), { recursive: true });
		mkdirSync(join(home, "licenses", "FFmpeg"), { recursive: true });
		for (const name of ["ffmpeg", "ffprobe"])
			writeFileSync(join(home, "bin", name), "#!/bin/sh\n");
		writeFileSync(join(home, "licenses", "FFmpeg", "COPYING.GPLv2"), "GPL");
		const dir = join(base, "staged-ffmpeg");
		mkdirSync(dir);
		expect(stageFfmpeg(dir, home)).toBeGreaterThan(0);
		expect(
			existsSync(
				join(dir, PROGRAM_FFMPEG_DIR, "licenses", "FFmpeg", "COPYING.GPLv2"),
			),
		).toBe(true);
		expect(ffmpegHome(dir, {})).toBe(join(dir, PROGRAM_FFMPEG_DIR));
	});

	test("refuses to pack without a build", () => {
		const empty = join(base, "no-ffmpeg-build");
		mkdirSync(empty);
		expect(() => stageFfmpeg(join(base, "staged-none"), empty)).toThrow(
			"./fishcut ffmpeg build",
		);
	});
});

describe("stageModules", () => {
	const fixture = (name: string) => {
		const root = join(base, name, "checkout");
		const stage = join(base, name, "stage");
		const packageAt = (dir: string, manifest: Record<string, unknown> = {}) => {
			const path = join(root, dir);
			mkdirSync(path, { recursive: true });
			writeFileSync(join(path, "package.json"), JSON.stringify(manifest));
			writeFileSync(join(path, "index.js"), "export default 'packed';");
			return path;
		};
		packageAt("", { devDependencies: { "dev-only": "*" } });
		packageAt("apps/server", {
			dependencies: { "@scope/isolated": "*", "@fishcut/core": "workspace:*" },
			optionalDependencies: { "not-for-this-platform": "*", installed: "*" },
		});
		packageAt("apps/cli", {
			dependencies: { "@fishcut/core": "workspace:*" },
		});
		const core = packageAt("packages/core");
		const isolated = packageAt(
			"node_modules/.bun/@scope+isolated@1/node_modules/@scope/isolated",
			{
				dependencies: { leaf: "*", hoisted: "*" },
				peerDependencies: { "optional-peer": "*" },
				peerDependenciesMeta: { "optional-peer": { optional: true } },
			},
		);
		const leaf = packageAt("node_modules/.bun/leaf@1/node_modules/leaf");
		packageAt("node_modules/hoisted");
		packageAt("node_modules/installed");
		packageAt("node_modules/dev-only");
		const link = (from: string, to: string) => {
			const dst = join(root, from);
			mkdirSync(dirname(dst), { recursive: true });
			symlinkSync(relative(dirname(dst), to), dst);
		};
		link("apps/server/node_modules/@scope/isolated", isolated);
		link("node_modules/.bun/@scope+isolated@1/node_modules/leaf", leaf);
		link("apps/server/node_modules/@fishcut/core", core);
		link("apps/cli/node_modules/@fishcut/core", core);
		return { root, stage, packageAt, isolated };
	};

	test("keeps isolated, hoisted, optional and workspace dependencies in their runtime locations", () => {
		const { root, stage } = fixture("runtime-deps");
		mkdirSync(join(stage, "packages/core"), { recursive: true });
		expect(stageModules(root, stage)).toBeGreaterThan(0);
		const stored = join(
			stage,
			"node_modules/.bun/@scope+isolated@1/node_modules",
		);
		expect(
			realpathSync(join(stage, "apps/server/node_modules/@scope/isolated")),
		).toBe(realpathSync(join(stored, "@scope/isolated")));
		expect(realpathSync(join(stored, "leaf"))).toBe(
			realpathSync(join(stage, "node_modules/.bun/leaf@1/node_modules/leaf")),
		);
		expect(
			realpathSync(join(stage, "apps/cli/node_modules/@fishcut/core")),
		).toBe(realpathSync(join(stage, "packages/core")));
		expect(existsSync(join(stage, "node_modules/hoisted/index.js"))).toBe(true);
		expect(existsSync(join(stage, "node_modules/installed/index.js"))).toBe(
			true,
		);
		expect(existsSync(join(stage, "node_modules/dev-only"))).toBe(false);
	});

	test("fails the build for a missing required runtime package", () => {
		const { root, stage, packageAt } = fixture("missing-runtime-dep");
		packageAt("apps/server", { dependencies: { missing: "*" } });
		expect(() => stageModules(root, stage)).toThrow(
			'missing runtime dependency "missing" of apps/server',
		);
	});

	test("does not copy an installed package file that points outside its package", () => {
		const { root, stage, isolated } = fixture("escaping-runtime-dep");
		symlinkSync(join(root, "package.json"), join(isolated, "escaped.json"));
		expect(() => stageModules(root, stage)).toThrow("leaves its package");
	});

	test("every runtime external import in staged workspaces is listed in runtime dependencies", () => {
		const root = resolve(import.meta.dir, "../../..");
		const missing: string[] = [];
		for (const ws of ["apps/server", "apps/cli", "packages/core"]) {
			const wsDir = join(root, ws);
			const manifest = JSON.parse(
				readFileSync(join(wsDir, "package.json"), "utf8"),
			) as {
				dependencies?: Record<string, string>;
				optionalDependencies?: Record<string, string>;
			};
			const declared = new Set([
				...Object.keys(manifest.dependencies ?? {}),
				...Object.keys(manifest.optionalDependencies ?? {}),
			]);
			const walk = (dir: string) => {
				for (const name of readdirSync(dir)) {
					if (
						name.startsWith(".") ||
						name === "test" ||
						name === "dist" ||
						name === "node_modules"
					)
						continue;
					const file = join(dir, name);
					const rel = relative(root, file);
					if (existsSync(file) && !staged(rel)) continue;
					try {
						if (readdirSync(file)) {
							walk(file);
							continue;
						}
					} catch {
						// regular file
					}
					if (!/\.[cm]?[jt]sx?$/.test(name)) continue;
					const src = readFileSync(file, "utf8");
					for (const match of src.matchAll(
						/(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\sfrom\s+)?["']([^"']+)["']/g,
					)) {
						const spec = match[1];
						if (
							!spec ||
							spec.startsWith(".") ||
							spec.startsWith("node:") ||
							spec.startsWith("bun:") ||
							spec === "bun"
						)
							continue;
						const pkgName = spec.startsWith("@")
							? spec.split("/").slice(0, 2).join("/")
							: (spec.split("/")[0] ?? spec);
						if (!declared.has(pkgName)) missing.push(`${rel}: ${pkgName}`);
					}
				}
			};
			walk(wsDir);
		}
		expect(missing).toEqual([]);
	});
});

describe("the app's own uv (#2809)", () => {
	const build = join(base, "uv-release");
	const release = "uv-1.2.3";
	const files = {
		[`${release}.data/scripts/uv`]:
			'#!/bin/sh\necho "uv $* tools=${DEVELOPER_DIR-unset}"\nexit 7\n',
		[`${release}.data/scripts/uvx`]:
			'#!/bin/sh\necho "uvx $* tools=${DEVELOPER_DIR-unset}"\n',
		[`${release}.dist-info/licenses/LICENSE-MIT`]: "MIT text",
		[`${release}.dist-info/licenses/LICENSE-APACHE`]: "Apache text",
		[`${release}.dist-info/sboms/uv.cyclonedx.json`]: "{}",
		"uv/__init__.py": "",
	};
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(build, name)), { recursive: true });
		writeFileSync(join(build, name), text);
	}
	const wheel = join(base, `${release}.whl`);
	const zipped = Bun.spawnSync(["zip", "-q", "-r", wheel, "."], { cwd: build });
	const bytes = readFileSync(wheel);
	const pin = {
		version: "1.2.3",
		url: `https://files.example.test/packages/${release}.whl`,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		license: "MIT OR Apache-2.0",
	};
	const answering = (body: Uint8Array, status = 200) => {
		const asked: string[] = [];
		const get = async (url: string) => {
			asked.push(url);
			return new Response(body as Uint8Array<ArrayBuffer>, { status });
		};
		return { asked, get };
	};

	test("the two programs and every notice of the release go into the program folder", () => {
		expect(zipped.exitCode).toBe(0);
		const stage = join(base, "stage uv");
		stageUv(stage, wheel);
		const bin = join(stage, program.UV_BIN);
		for (const folder of [bin, resolve(bin, "../libexec")]) {
			expect(readdirSync(folder).sort()).toEqual(["uv", "uvx"]);
			for (const name of ["uv", "uvx"])
				expect(statSync(join(folder, name)).mode & 0o777).toBe(0o755);
		}
		expect(readFileSync(resolve(bin, "../libexec/uv"), "utf8")).toBe(
			files[`${release}.data/scripts/uv`] as string,
		);
		expect(readdirSync(resolve(bin, "../licenses")).sort()).toEqual([
			"LICENSE-APACHE",
			"LICENSE-MIT",
			"uv.cyclonedx.json",
		]);
	});

	test("a Mac without Apple's developer tools gets no install window from the programs uv tries", () => {
		const stage = join(base, "stage uv tools");
		stageUv(stage, wheel);
		const run = (
			name: string,
			xcodeSelectExit: number,
			env: Record<string, string> = {},
		) => {
			const fake = join(base, `xcode-select ${xcodeSelectExit}`);
			mkdirSync(fake, { recursive: true });
			writeFileSync(
				join(fake, "xcode-select"),
				`#!/bin/sh\necho noise\nexit ${xcodeSelectExit}\n`,
				{ mode: 0o755 },
			);
			const out = Bun.spawnSync(
				[join(stage, program.UV_BIN, name), "run", "a  b"],
				{
					env: { PATH: `${fake}:/usr/bin:/bin`, ...env },
					stdout: "pipe",
					stderr: "pipe",
				},
			);
			return [out.stdout.toString().trim(), out.exitCode];
		};
		// /usr/bin/python3 and install_name_tool open the window unless the developer folder they are told is not there
		expect(run("uv", 2)).toEqual(["uv run a  b tools=/var/empty", 7]);
		expect(run("uvx", 2)).toEqual(["uvx run a  b tools=/var/empty", 0]);
		// with the tools installed nothing changes, the person's own choice of them included
		expect(run("uv", 0)).toEqual(["uv run a  b tools=unset", 7]);
		const chosen = "/Applications/Xcode-beta.app/Contents/Developer";
		expect(run("uv", 0, { DEVELOPER_DIR: chosen })).toEqual([
			`uv run a  b tools=${chosen}`,
			7,
		]);
	});

	test("a release without its programs or notices is not packed", () => {
		const empty = join(base, "empty.whl");
		const other = join(base, "other");
		mkdirSync(other);
		writeFileSync(join(other, "readme"), "");
		Bun.spawnSync(["zip", "-q", "-r", empty, "."], { cwd: other });
		expect(() => stageUv(join(base, "stage empty uv"), empty)).toThrow(
			"uv's libexec is not in empty.whl",
		);
	});

	test("the pinned file is downloaded once and checked against its SHA-256 each time", async () => {
		const cache = join(base, "uv cache");
		const first = answering(bytes);
		const file = await uvRelease(pin, cache, first.get);
		expect(readFileSync(file)).toEqual(bytes);
		expect(first.asked).toEqual([pin.url]);
		const again = answering(bytes);
		expect(await uvRelease(pin, cache, again.get)).toBe(file);
		expect(again.asked).toEqual([]);
		// a cached file that is not the pinned one is fetched again
		writeFileSync(file, "cut short");
		const repaired = answering(bytes);
		expect(await uvRelease(pin, cache, repaired.get)).toBe(file);
		expect(repaired.asked).toEqual([pin.url]);
		expect(readFileSync(file)).toEqual(bytes);
	});

	test("another file or an error answer stops the staging and leaves nothing in the cache", async () => {
		const cache = join(base, "uv refused");
		const wrong = answering(new TextEncoder().encode("not uv"));
		await expect(uvRelease(pin, cache, wrong.get)).rejects.toThrow("SHA-256");
		const gone = answering(new Uint8Array(), 404);
		await expect(uvRelease(pin, cache, gone.get)).rejects.toThrow("404");
		expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
	});

	test("the pin names one exact Apple Silicon release file", () => {
		expect(UV_PIN.version).toMatch(/^\d+\.\d+\.\d+$/);
		expect(UV_PIN.sha256).toMatch(/^[0-9a-f]{64}$/);
		const url = new URL(UV_PIN.url);
		expect(url.protocol).toBe("https:");
		expect(url.pathname).toMatch(
			new RegExp(`/uv-${UV_PIN.version}-py3-none-macosx_[0-9_]+_arm64\\.whl$`),
		);
	});
});
