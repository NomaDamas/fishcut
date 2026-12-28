// Stages fishcut.app's program folder (docs/glossary.md) at apps/desktop/dist/stage/fishcut (build output), which
// electron-builder copies to Contents/Resources/fishcut (package.json `build.extraResources`). Same layout as the
// checkout, so every path the code derives from PROGRAM_ROOT (packages/core/program-root.ts) resolves inside the app:
//   bin/bun                         the bun running this script (the daemon, the CLI and the job workers run on it)
//   bin/fishcut                     the terminal command's launcher (apps/desktop/terminal/fishcut, #2239): follows its
//                                   own symlinks to this folder and runs bin/bun on apps/cli/main.ts. The app menu links
//                                   `fishcut` in ~/.local/bin (else /usr/local/bin) to it. A script, so the app's seal
//                                   covers it as a resource (build/adhoc-sign.cjs signs no file for it); outside the
//                                   build stamp's paths
//   ffmpeg/                         the pinned ffmpeg build of this checkout (packages/core/ffmpeg, #1114): bin/ffmpeg,
//                                   bin/ffprobe, licenses/, build-info.json; signed with the app (build/adhoc-sign.cjs)
//   uv/                             the uv release uv.json pins (#2809): libexec/uv, libexec/uvx with their publisher's
//                                   signature, bin/uv and bin/uvx that run them (terminal/uv), and licenses/ (its
//                                   license texts and the list of linked packages). The daemon and the workers find it
//                                   at the end of PATH (program.cjs `UV_BIN`)
//   build.json                      the checkout's git sha and the bun version (programBuild, no git in the app)
//   built-in-apps.json              Fishcut's built-in app clients (glossary 내장 앱 클라이언트, #1120), from the build's
//                                   environment (BUILT_IN_BUILD_ENV in packages/core/publishing/apps.ts); left out when
//                                   it has none, and the app then asks for the person's own client. Never committed.
//   apps/server, apps/cli, packages/core, bun.lock, package.json
//                                   the tracked files the build stamp counts (apps/server/src/build.ts), so the packed
//                                   stamp equals the checkout's; JS/TS tests, other Markdown and dot files are left out
//   public production guides         the canonical Fishcut skill, workflow and references the Pi agent reads
//   apps/desktop/electron/locations.ts   the Electron lookup the export worker imports
//   apps/web/dist                   the built web app (bun apps/web/build.ts --out)
//   node_modules and workspace node_modules: the installed runtime dependency graph and relative links
// Model-bound Python and its uv environments and the repository tools (scripts/tools: library pack|usage, compare, ...)
// are not staged (apps/desktop/README.md "앱으로 묶기"); the 3D kit is, in packages/core (the CLI's `3d` and the
// daemon's 3D provider run its kit/cli.py with python3). The pinned HyperFrames CLI and the shared audio pack are addons in the
// data folder (packages/core/addons): their pins (hyperframes/package.json, bun.lock, runtime.json; library/audio/pack.json)
// are tracked and staged, so the app's `fishcut addons install hyperframes` and `fishcut library install` install the same
// version; the installs are not.
//   bun apps/desktop/stage.ts      (`bun run dist` runs it first)
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
	FFMPEG_HOME,
	ffmpegMissing,
	PROGRAM_FFMPEG_DIR,
} from "../../packages/core/ffmpeg/index.ts";
import {
	PROGRAM_BUILD_FILE,
	type ProgramBuild,
} from "../../packages/core/program-root.ts";
import {
	BUILT_IN_APPS_FILE,
	BUILT_IN_BUILD_ENV,
	builtInAppsFromEnv,
} from "../../packages/core/publishing/apps.ts";
import {
	gitSha,
	isPrivateProductionReference,
	isProductionGuidePath,
	isPromptRecord,
	PRODUCTION_GUIDE_PATHS,
	readProductionGuideBytes,
	sourceStamp,
} from "../server/src/build.ts";

const ROOT = resolve(import.meta.dir, "../..");
export const STAGE_DIR = join(import.meta.dir, "dist", "stage", "fishcut");

/** Checkout paths whose tracked files the program folder carries. */
export const STAGED_PATHS = [
	"apps/server",
	"apps/cli",
	"packages/core",
	"apps/desktop/electron/locations.ts",
	// the app's version, which the daemon names to a program it starts (apps/server/src/claude-code.ts)
	"apps/desktop/package.json",
	"bun.lock",
	"package.json",
	...PRODUCTION_GUIDE_PATHS,
];

/** The terminal command's launcher in the program folder and its source in the checkout (program.cjs `TERMINAL_LAUNCHER`). */
export const TERMINAL_LAUNCHER = "bin/fishcut";
export const TERMINAL_LAUNCHER_SOURCE = join(
	import.meta.dir,
	"terminal",
	"fishcut",
);

/** Writes the launcher to <dir>/bin/fishcut, executable. Returns its path. */
export function stageTerminalLauncher(
	dir: string,
	source: string = TERMINAL_LAUNCHER_SOURCE,
): string {
	const dst = join(dir, TERMINAL_LAUNCHER);
	mkdirSync(dirname(dst), { recursive: true });
	copyFileSync(source, dst);
	chmodSync(dst, 0o755);
	return dst;
}

/** Workspaces whose node_modules the program folder needs (what apps/server and apps/cli import at run time). */
const WORKSPACES = ["apps/server", "apps/cli", "packages/core"];

/** Skip test/ trees, JS/TS test files, build output, dot entries and Markdown except for public Pi guides.
 * Provider python/tests/ files are stamped and staged together (see test/program.test.ts). */
export function staged(path: string): boolean {
	if (isProductionGuidePath(path)) return true;
	if (isPromptRecord(path) || isPrivateProductionReference(path)) return false;
	const parts = path.split("/");
	const name = parts.at(-1) ?? "";
	if (
		parts.some(
			(p) =>
				p.startsWith(".") ||
				p === "test" ||
				p === "dist" ||
				p === "__pycache__",
		)
	)
		return false;
	if (parts.includes("node_modules")) return false;
	return !name.endsWith(".md") && !/\.test\.[cm]?[jt]sx?$/.test(name);
}

function trackedFiles(): string[] {
	const out = Bun.spawnSync(["git", "ls-files", "-z", "--", ...STAGED_PATHS], {
		cwd: ROOT,
		stdout: "pipe",
		stderr: "pipe",
	});
	if (out.exitCode !== 0)
		throw new Error(`git ls-files failed: ${out.stderr.toString()}`);
	const files = out.stdout
		.toString()
		.split("\0")
		.filter(Boolean)
		.filter(staged);
	for (const path of PRODUCTION_GUIDE_PATHS)
		if (!files.includes(path))
			throw new Error(`stage: production guide is not tracked: ${path}`);
	return files;
}

/** Copy only the guides the installed Pi can read, with the same path and bytes as the checkout. */
export function stageProductionGuides(dir: string, root: string = ROOT): void {
	for (const path of PRODUCTION_GUIDE_PATHS) {
		const content = readProductionGuideBytes(path, root);
		const dst = join(dir, path);
		mkdirSync(dirname(dst), { recursive: true });
		writeFileSync(dst, content, { mode: 0o644 });
	}
}

interface PackageManifest {
	readonly dependencies?: Record<string, string>;
	readonly optionalDependencies?: Record<string, string>;
	readonly peerDependencies?: Record<string, string>;
	readonly peerDependenciesMeta?: Record<
		string,
		{ readonly optional?: boolean }
	>;
}

/** Resolve a package directory as Bun/Node do, including Bun's isolated store and hoisted installs. */
function installedPackage(
	root: string,
	consumer: string,
	name: string,
): string | undefined {
	for (let dir = consumer; ; dir = dirname(dir)) {
		if (basename(dir) !== "node_modules") {
			const candidate = join(dir, "node_modules", name);
			try {
				lstatSync(candidate);
				return candidate;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
		if (dir === root) return undefined;
	}
}

/** Copy only the runtime dependency closure, preserving the installed resolution layout and package identity. */
export function stageModules(root: string, stageDir: string): number {
	root = realpathSync(root);
	const workspaces = new Set(
		WORKSPACES.map((workspace) => join(root, workspace)),
	);
	const visited = new Set<string>();
	const links = new Set<string>();
	const stagedPath = (src: string) => join(stageDir, relative(root, src));
	let bytes = 0;

	const visit = (dir: string) => {
		if (visited.has(dir)) return;
		visited.add(dir);
		const manifest = JSON.parse(
			readFileSync(join(dir, "package.json"), "utf8"),
		) as PackageManifest;
		for (const name of Object.keys({
			...manifest.peerDependencies,
			...manifest.dependencies,
			...manifest.optionalDependencies,
		})) {
			const link = installedPackage(root, dir, name);
			if (!link) {
				if (
					Object.hasOwn(manifest.optionalDependencies ?? {}, name) ||
					(!Object.hasOwn(manifest.dependencies ?? {}, name) &&
						manifest.peerDependenciesMeta?.[name]?.optional)
				)
					continue;
				throw new Error(
					`stage: missing runtime dependency "${name}" of ${relative(root, dir) || "."}`,
				);
			}
			const real = realpathSync(link);
			if (!real.startsWith(`${root}${sep}`))
				throw new Error(
					`stage: dependency ${relative(root, link)} leaves the checkout`,
				);
			if (
				!workspaces.has(real) &&
				!relative(root, real).split(sep).includes("node_modules")
			)
				throw new Error(
					`stage: dependency ${relative(root, real)} is outside the staged workspaces`,
				);

			if (link !== real && !links.has(link)) {
				links.add(link);
				const dst = stagedPath(link);
				mkdirSync(dirname(dst), { recursive: true });
				symlinkSync(relative(dirname(dst), stagedPath(real)), dst);
			}
			if (!workspaces.has(real) && !visited.has(real)) {
				const dst = stagedPath(real);
				cpSync(real, dst, {
					recursive: true,
					dereference: true,
					filter: (file) => {
						if (basename(file) === "node_modules") return false;
						if (
							lstatSync(file).isSymbolicLink() &&
							!realpathSync(file).startsWith(`${real}${sep}`)
						)
							throw new Error(
								`stage: dependency file ${relative(root, file)} leaves its package`,
							);
						return true;
					},
				});
				bytes += sizeOf(dst);
			}
			visit(real);
		}
	};

	visit(root);
	for (const workspace of workspaces) visit(workspace);
	return bytes;
}

function sizeOf(dir: string): number {
	let total = 0;
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		const st = lstatSync(p);
		if (st.isSymbolicLink()) continue;
		total += st.isDirectory() ? sizeOf(p) : st.size;
	}
	return total;
}

/**
 * Writes the built-in app clients the build's environment gives into the program folder. Prints names and presence only,
 * never a value. Returns the platforms written.
 */
export function stageBuiltInApps(
	dir: string,
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	const { apps, missing } = builtInAppsFromEnv(env);
	for (const [platform, why] of Object.entries(missing))
		console.warn(
			`stage: no built-in ${platform} app client (${why}); the app will ask for the person's own. Set ${Object.values(BUILT_IN_BUILD_ENV[platform as keyof typeof BUILT_IN_BUILD_ENV] ?? {}).join(", ")} for a release build`,
		);
	const platforms = Object.keys(apps);
	if (platforms.length)
		writeFileSync(
			join(dir, BUILT_IN_APPS_FILE),
			`${JSON.stringify(apps, null, "\t")}\n`,
			{ mode: 0o644 },
		);
	return platforms;
}

/**
 * Copies the pinned ffmpeg build (packages/core/ffmpeg) into the program folder's ffmpeg/, where PROGRAM_ROOT finds
 * it in the app. A build without it would fall back to nothing: the app carries no other ffmpeg.
 */
export function stageFfmpeg(dir: string, home: string = FFMPEG_HOME): number {
	const missing = ffmpegMissing(home);
	if (missing) throw new Error(`stage: ${missing}`);
	const dst = join(dir, PROGRAM_FFMPEG_DIR);
	cpSync(home, dst, { recursive: true, dereference: true });
	for (const name of ["ffmpeg", "ffprobe"])
		chmodSync(join(dst, "bin", name), 0o755);
	return sizeOf(dst);
}

interface UvPin {
	readonly version: string;
	readonly url: string;
	readonly sha256: string;
	readonly license: string;
}

/** The uv release the app carries (uv.json). */
export const UV_PIN: UvPin = JSON.parse(
	readFileSync(join(import.meta.dir, "uv.json"), "utf8"),
);

/** The uv folder's place inside a packed program folder; program.cjs `UV_BIN` is its bin/. */
const PROGRAM_UV_DIR = "uv";
/** The checkout file behind uv/bin/uv and uv/bin/uvx; the reason is in it. */
const UV_LAUNCHER_SOURCE = join(import.meta.dir, "terminal", "uv");

/** The pinned release file, from the build cache beside ffmpeg's or downloaded into it. Throws for any other file. */
export async function uvRelease(
	pin: UvPin = UV_PIN,
	cache: string = join(homedir(), ".cache", "fishcut", "uv"),
	get: (url: string) => Promise<Response> = fetch,
): Promise<string> {
	const pinned = (bytes: Uint8Array) =>
		createHash("sha256").update(bytes).digest("hex") === pin.sha256;
	const file = join(cache, basename(new URL(pin.url).pathname));
	if (existsSync(file) && pinned(readFileSync(file))) return file;
	const answer = await get(pin.url);
	if (!answer.ok)
		throw new Error(`stage: ${pin.url} answered ${answer.status}`);
	const bytes = new Uint8Array(await answer.arrayBuffer());
	if (!pinned(bytes))
		throw new Error(
			`stage: ${pin.url} does not have the SHA-256 in apps/desktop/uv.json`,
		);
	mkdirSync(cache, { recursive: true });
	// two stagings can run at once: the cache holds a whole file or none
	const part = `${file}.${process.pid}`;
	writeFileSync(part, bytes);
	renameSync(part, file);
	return file;
}

/** Puts uv, uvx, their launcher and the release's notices into the program folder's uv/. The release file is a zip. */
export function stageUv(dir: string, release: string): number {
	const dst = join(dir, PROGRAM_UV_DIR);
	const extract = (folder: string, ...names: string[]) => {
		const to = join(dst, folder);
		mkdirSync(to, { recursive: true });
		const out = Bun.spawnSync(
			["unzip", "-q", "-o", "-j", release, ...names, "-d", to],
			{ stdout: "pipe", stderr: "pipe" },
		);
		if (out.exitCode !== 0)
			throw new Error(
				`stage: uv's ${folder} is not in ${basename(release)}: ${out.stderr.toString().trim()}`,
			);
	};
	extract("libexec", "*.data/scripts/uv", "*.data/scripts/uvx");
	extract("licenses", "*.dist-info/licenses/*", "*.dist-info/sboms/*");
	mkdirSync(join(dst, "bin"), { recursive: true });
	for (const name of ["uv", "uvx"]) {
		chmodSync(join(dst, "libexec", name), 0o755);
		const launcher = join(dst, "bin", name);
		copyFileSync(UV_LAUNCHER_SOURCE, launcher);
		chmodSync(launcher, 0o755);
	}
	return sizeOf(dst);
}

/**
 * How the staging builds the app's page: `apps/web/build.ts` into the staged folder, with the staged folder's build
 * identity in the environment (`buildIdentity` reads FISHCUT_BUILD_SHA and FISHCUT_BUILD_STAMP before the files), so
 * the page names the build the app's daemon reports.
 */
export function webBuildRun(
	stageDir: string,
	identity: { git_sha: string; source_stamp: string },
	env: NodeJS.ProcessEnv = process.env,
): { cmd: string[]; env: NodeJS.ProcessEnv } {
	return {
		cmd: [
			process.execPath,
			join(ROOT, "apps/web/build.ts"),
			"--out",
			join(stageDir, "apps/web/dist"),
		],
		env: {
			...env,
			FISHCUT_BUILD_SHA: identity.git_sha,
			FISHCUT_BUILD_STAMP: identity.source_stamp,
		},
	};
}

export async function stage(): Promise<{
	build: ProgramBuild;
	stamp: string;
	builtIn: string[];
}> {
	rmSync(dirname(STAGE_DIR), { recursive: true, force: true });
	mkdirSync(STAGE_DIR, { recursive: true });
	const files = trackedFiles();
	for (const rel of files) {
		if (isProductionGuidePath(rel)) continue;
		const dst = join(STAGE_DIR, rel);
		mkdirSync(dirname(dst), { recursive: true });
		copyFileSync(join(ROOT, rel), dst);
		// stat, not lstat: a tracked symlink is copied as the file it points to and takes that file's mode
		chmodSync(dst, statSync(join(ROOT, rel)).mode & 0o777);
	}
	stageProductionGuides(STAGE_DIR);
	const moduleBytes = stageModules(ROOT, STAGE_DIR);

	// The page and the daemon of the app must name one build: the page is built in the checkout, so it is handed the
	// staged folder's stamp. The checkout's own stamp counts untracked files the app does not carry (a checkout's own
	// audio sfx/ and bgm/ under packages/core/library, from before the audio pack was an addon), and a page with it calls
	// the app's daemon old (#2088).
	const build: ProgramBuild = { git_sha: gitSha(ROOT), bun: Bun.version };
	const stamp = sourceStamp(STAGE_DIR, {});
	const webRun = webBuildRun(STAGE_DIR, { ...build, source_stamp: stamp });
	const web = Bun.spawnSync(webRun.cmd, {
		cwd: ROOT,
		env: webRun.env,
		stdout: "inherit",
		stderr: "inherit",
	});
	if (web.exitCode !== 0) throw new Error("web build failed");

	const bun = join(STAGE_DIR, "bin", "bun");
	mkdirSync(dirname(bun), { recursive: true });
	copyFileSync(realpathSync(process.execPath), bun);
	chmodSync(bun, 0o755);

	stageTerminalLauncher(STAGE_DIR);

	const ffmpegBytes = stageFfmpeg(STAGE_DIR);
	const uvBytes = stageUv(STAGE_DIR, await uvRelease());

	writeFileSync(
		join(STAGE_DIR, PROGRAM_BUILD_FILE),
		`${JSON.stringify(build, null, "\t")}\n`,
	);

	const builtIn = stageBuiltInApps(STAGE_DIR);

	const staged = sourceStamp(STAGE_DIR, {});
	if (staged !== stamp)
		throw new Error(
			`stage: the staged source stamp changed from ${stamp} to ${staged} after the web build; the page would call the app's daemon another build`,
		);
	const checkout = sourceStamp(ROOT, {});
	if (stamp !== checkout)
		console.warn(
			`stage: source stamp ${stamp} differs from the checkout's ${checkout} (untracked files under ${STAGED_PATHS.slice(0, 3).join(", ")}?); the app's page carries ${stamp}`,
		);
	const mb = (sizeOf(STAGE_DIR) / 1e6).toFixed(1);
	console.log(
		`staged ${basename(STAGE_DIR)}: ${files.length} files, ${mb} MB (runtime dependencies ${(moduleBytes / 1e6).toFixed(1)} MB, ffmpeg ${(ffmpegBytes / 1e6).toFixed(1)} MB from ${basename(FFMPEG_HOME)}, uv ${UV_PIN.version} ${(uvBytes / 1e6).toFixed(1)} MB), git ${build.git_sha.slice(0, 12)}, stamp ${stamp}, bun ${build.bun}, built-in app clients: ${builtIn.join(", ") || "none"}`,
	);
	return { build, stamp, builtIn };
}

if (import.meta.main) await stage();
