// Starts the Fishcut desktop window from this checkout on a temp data folder and captures its main window.
//   bun scripts/proof/capcut-flow/fishcut-window.ts --out <folder> [--shots 2] [--gap 2] [--settle 6]
//       [--hold] [--timeout 90]
//
// It starts Electron on apps/desktop/main.cjs with its own --user-data-dir and FISHCUT_DATA_DIR,
// FISHCUT_SOCKET and FISHCUT_PROJECTS_DIR inside one temp folder (never ~/.fishcut or ~/Movies/Fishcut).
// The window's CLI starts the daemon there. Once the window is large enough (windows.ts) it waits --settle seconds,
// takes --shots captures --gap seconds apart (fishcut-1.png, fishcut-2.png, ...) and, with two or more, measures
// the noise floor: the pixel difference between the first two captures of the same screen (pixel-compare.ts).
// With --hold it then prints the pid and waits for SIGINT/SIGTERM, so a later step can capture the same window
// (`windows.ts capture --pid <pid>`). On exit it stops Electron, stops the daemon (`apps/cli/main.ts stop`) and
// removes the temp folder. Prints one JSON line; exit 0, 1 when the window did not appear, 2 on a usage error.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { sourceStamp } from "../../../apps/server/src/build.ts";
import { findElectron, REPO_ROOT } from "../e2e/tools.ts";
import { comparePngs, type PixelDiff } from "./pixel-compare.ts";
import {
	captureEnvironment,
	committedRuntimeSha,
	prepareCaptureRuntime,
	readCaptureBuild,
	recordCaptureBuild,
} from "./provenance.ts";
import {
	type Capture,
	captureWindow,
	listWindows,
	MIN_MAIN_WINDOW,
	pickMainWindow,
	type WindowInfo,
} from "./windows.ts";

export interface FishcutWindow {
	pid: number;
	temp: string;
	dataDir: string;
	socket: string;
	webSha: string;
	verifySource(): void;
	/** The last 4000 characters Electron wrote to stderr. */
	log(): string;
	stop(): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The isolated runtime a captured window runs from (shared by startFishcutWindow and recapture.ts, which drives the
 * window through Playwright): a /tmp temp folder with the data, socket, projects and a web build of the committed
 * runtime sources, the child environment pointing there, and the check that those sources did not change.
 */
export interface WindowRuntime {
	electronPath: string;
	temp: string;
	dataDir: string;
	socket: string;
	childEnv: NodeJS.ProcessEnv;
	webSha: string;
	verifySource(): void;
}

export function prepareWindowRuntime(
	env: NodeJS.ProcessEnv = process.env,
): WindowRuntime {
	const webSha = committedRuntimeSha(REPO_ROOT);
	const expectedStamp = sourceStamp(REPO_ROOT, {});
	const verifySource = () => {
		if (
			committedRuntimeSha(REPO_ROOT) !== webSha ||
			sourceStamp(REPO_ROOT, {}) !== expectedStamp
		)
			throw new Error("capture runtime sources changed during session");
	};
	const electron = findElectron(REPO_ROOT, env);
	if (!electron.ok) throw new Error(`${electron.reason}; fix: ${electron.fix}`);
	// Unix socket paths are short on macOS: keep the base under /tmp.
	const temp = mkdtempSync("/tmp/fcw.");
	const dataDir = join(temp, "data");
	const socket = join(temp, "d.sock");

	const childEnv = captureEnvironment(temp, env);
	prepareCaptureRuntime(
		temp,
		() => {
			const build = Bun.spawnSync(
				["bun", "apps/web/build.ts", "--out", join(temp, "web")],
				{ cwd: REPO_ROOT, env: childEnv, stdout: "pipe", stderr: "pipe" },
			);
			if (build.exitCode !== 0) {
				throw new Error(`capture web build failed: ${build.stderr.toString()}`);
			}
		},
		verifySource,
	);
	writeFileSync(join(temp, "README"), "fishcut-window.ts temp folder\n");
	return {
		electronPath: electron.path,
		temp,
		dataDir,
		socket,
		childEnv,
		webSha,
		verifySource,
	};
}

/** Stops the runtime's daemon (`apps/cli/main.ts stop`) and removes its temp folder. */
export async function stopWindowRuntime(runtime: WindowRuntime): Promise<void> {
	const stop = Bun.spawn(
		[
			"bun",
			join(REPO_ROOT, "apps/cli/main.ts"),
			"stop",
			"--data-dir",
			runtime.dataDir,
			"--socket",
			runtime.socket,
		],
		{ cwd: REPO_ROOT, stdout: "ignore", stderr: "ignore", stdin: "ignore" },
	);
	await stop.exited;
	if (runtime.temp.startsWith("/tmp/fcw."))
		rmSync(runtime.temp, { recursive: true, force: true });
}

/**
 * One evidenced capture of the pid's main window into `path`: the sources and the running daemon's build are checked
 * before and after, and `<path>.build.json` records the build (provenance.ts).
 */
export async function captureEvidenced(
	runtime: Pick<WindowRuntime, "socket" | "webSha" | "verifySource">,
	pid: number,
	path: string,
): Promise<Capture> {
	const window = await waitForMainWindow(pid, 5000);
	runtime.verifySource();
	const before = await readCaptureBuild(runtime.socket);
	if (before.source_stamp !== sourceStamp(REPO_ROOT, {}))
		throw new Error("daemon source stamp differs from capture sources");
	const capture = await captureWindow(window, path);
	const after = await readCaptureBuild(runtime.socket);
	runtime.verifySource();
	recordCaptureBuild(capture.path, before, after, runtime.webSha);
	return capture;
}

/** Starts the desktop window on a fresh temp data folder. The caller must call stop(). */
export function startFishcutWindow(
	env: NodeJS.ProcessEnv = process.env,
): FishcutWindow {
	const runtime = prepareWindowRuntime(env);
	const { temp, dataDir, socket, childEnv, webSha, verifySource } = runtime;
	const child: ChildProcess = spawn(
		runtime.electronPath,
		[
			`--user-data-dir=${join(temp, "electron")}`,
			join(REPO_ROOT, "apps/desktop/main.cjs"),
		],
		{
			cwd: REPO_ROOT,
			env: childEnv,
			stdio: ["ignore", "ignore", "pipe"],
			detached: true,
		},
	);
	let log = "";
	child.stderr?.on("data", (b) => {
		log = (log + String(b)).slice(-4000);
	});
	const pid = child.pid;
	if (pid === undefined) {
		rmSync(temp, { recursive: true, force: true });
		throw new Error("Electron did not start");
	}
	let stopped = false;
	return {
		pid,
		temp,
		dataDir,
		socket,
		webSha,
		verifySource,
		async stop() {
			if (stopped) return;
			stopped = true;
			try {
				process.kill(-pid, "SIGTERM");
			} catch {}
			for (
				let i = 0;
				i < 50 && child.exitCode === null && child.signalCode === null;
				i++
			)
				await sleep(100);
			try {
				process.kill(-pid, "SIGKILL");
			} catch {}
			await stopWindowRuntime(runtime);
		},
		log: () => log,
	};
}

/** Waits until the pid has a main window (windows.ts), or throws after timeoutMs with the windows it saw. */
export async function waitForMainWindow(
	pid: number,
	timeoutMs: number,
): Promise<WindowInfo> {
	const end = Date.now() + timeoutMs;
	let last = "";
	while (Date.now() < end) {
		const pick = pickMainWindow(await listWindows(), pid, MIN_MAIN_WINDOW);
		if (pick.window) return pick.window;
		last = pick.reason;
		await sleep(500);
	}
	throw new Error(`no main window within ${timeoutMs / 1000}s: ${last}`);
}

export interface SessionResult {
	pid: number;
	window_id: number;
	captures: Capture[];
	/** Pixel difference of the first two captures of the same screen, tolerance 0 and 8. */
	noise_floor: { tolerance_0: PixelDiff; tolerance_8: PixelDiff } | null;
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			out: { type: "string" },
			shots: { type: "string" },
			gap: { type: "string" },
			settle: { type: "string" },
			timeout: { type: "string" },
			hold: { type: "boolean" },
		},
	});
	if (!values.out) {
		console.error(
			"usage: fishcut-window.ts --out <folder> [--shots 2] [--gap 2] [--settle 6] [--hold] [--timeout 90]",
		);
		process.exit(2);
	}
	const out = resolve(values.out);
	mkdirSync(out, { recursive: true });
	const shots = Number(values.shots ?? 2);
	const gap = Number(values.gap ?? 2) * 1000;
	const settle = Number(values.settle ?? 6) * 1000;
	const timeout = Number(values.timeout ?? 90) * 1000;
	let win: FishcutWindow | null = null;
	const finish = async (code: number) => {
		await win?.stop();
		process.exit(code);
	};
	process.on("SIGINT", () => void finish(130));
	process.on("SIGTERM", () => void finish(143));
	try {
		win = startFishcutWindow();
		const window = await waitForMainWindow(win.pid, timeout);
		await sleep(settle);
		const captures: Capture[] = [];
		const session = win;
		let shot = 0;
		const captureNext = async () => {
			const capture = await captureEvidenced(
				session,
				session.pid,
				join(out, `fishcut-${++shot}.png`),
			);
			captures.push(capture);
			return capture;
		};
		for (let i = 1; i <= shots; i++) {
			if (i > 1) await sleep(gap);
			await captureNext();
		}
		let noise: SessionResult["noise_floor"] = null;
		const [a, b] = captures;
		if (a && b)
			noise = {
				tolerance_0: await comparePngs(a.path, b.path, 0),
				tolerance_8: await comparePngs(a.path, b.path, 8),
			};
		const result: SessionResult = {
			pid: win.pid,
			window_id: window.id,
			captures,
			noise_floor: noise,
		};
		console.log(JSON.stringify(result));
		if (values.hold) {
			console.error(
				`holding window pid ${win.pid}; send SIGUSR1 to capture process ${process.pid} for another evidenced capture; SIGINT or SIGTERM to stop`,
			);
			let pending = Promise.resolve();
			process.on("SIGUSR1", () => {
				pending = pending
					.then(async () => {
						console.log(JSON.stringify(await captureNext()));
					})
					.catch(async (e) => {
						console.error(String(e));
						await finish(1);
					});
			});
			await new Promise(() => {});
		}
		await finish(0);
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		if (win) console.error(win.log());
		await finish(1);
	}
}
