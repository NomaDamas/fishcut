// Electron launch smoke (AC-7, the "app launch smoke" part of the Proof).
//   bun scripts/proof/e2e/electron-smoke.ts [--entry <main file>] [--url <address>]
//       [--expect-selector <css>] [--timeout <s>] [--quit-grace <s>] [--out <folder>] [--show] [--env KEY=VAL]...
//
// It launches the Electron binary (tools.ts finds it) on e2e/electron/smoke-main.cjs, which opens or watches a
// window, waits until a window has finished loading its page (and holds `--expect-selector` when given), writes a
// screenshot of the window, quits the app and reports one JSON line. This script then requires that the process
// exits by itself with code 0 within the grace period. Any timeout kills the whole process group.
//
//   no flags   starts the sample daemon and loads its page; this is the smoke as it stands before apps/desktop
//   --url      the built-in minimal window loads that address (the daemon address, once apps/server exists)
//   --entry    the app's own main file, e.g. apps/desktop/main.cjs: F6 changes only this flag (plus --env for
//              whatever the app reads, such as the daemon address)
//
// Exit 0 pass, 1 fail, 2 Electron is missing or the arguments are wrong.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { startDaemon } from "./daemon.ts";
import { SAMPLE_DAEMON_CMD } from "./sample/daemon-cmd.ts";
import { describeStatus, E2E_DIR, findElectron, REPO_ROOT } from "./tools.ts";

export interface ElectronReady {
	windows: number;
	windowTitle: string;
	pageTitle: string;
	url: string;
	visible: boolean;
	bounds: { x: number; y: number; width: number; height: number };
	selector: boolean | null;
	screenshot: string | null;
	screenshotBytes: number;
	electron: string;
	chrome: string;
	/** What `script` returned (JSON), or null when there was no script; `{error}` when it threw. */
	script: unknown;
}

export interface ElectronSmokeOptions {
	/** Main file of the app under test, required inside the wrapper. */
	entry?: string;
	/** Address the built-in window loads when there is no entry. */
	url?: string;
	expectSelector?: string;
	/**
	 * JavaScript run in the ready window's page (the body of an async function, `return` a JSON value). Its answer is
	 * `ready.script`. It runs in the real window, so a call through the app's own preload bridge is the real IPC.
	 */
	script?: string;
	timeoutMs?: number;
	/** How long the app may take to exit after the window loaded. */
	quitGraceMs?: number;
	outDir: string;
	show?: boolean;
	env?: Record<string, string>;
	electronBin?: string;
}

export interface ElectronSmokeResult {
	ok: boolean;
	/** Why it failed, or one line saying what was seen. */
	detail: string;
	ready: ElectronReady | null;
	exitCode: number | null;
	durationMs: number;
	stdout: string;
	stderr: string;
}

const WRAPPER = join(E2E_DIR, "electron/smoke-main.cjs");

export async function electronSmoke(
	options: ElectronSmokeOptions,
): Promise<ElectronSmokeResult> {
	const started = Date.now();
	let binPath = options.electronBin;
	if (!binPath) {
		const found = findElectron();
		if (!found.ok) {
			return {
				ok: false,
				detail: `no Electron binary: ${found.reason}`,
				ready: null,
				exitCode: null,
				durationMs: 0,
				stdout: "",
				stderr: "",
			};
		}
		binPath = found.path;
	}
	const timeoutMs = options.timeoutMs ?? 30_000;
	const quitGraceMs = options.quitGraceMs ?? 5_000;
	mkdirSync(options.outDir, { recursive: true });
	const userData = realpathSync(
		mkdtempSync(join(tmpdir(), "current-electron.")),
	);

	const env: NodeJS.ProcessEnv = {
		...process.env,
		...options.env,
		FISHCUT_SMOKE_OUT: options.outDir,
		FISHCUT_SMOKE_USER_DATA: userData,
	};
	// An Electron smoke that names a Fishcut endpoint is a test app launch. Mark it so main.cjs refuses to fall back to
	// ~/.fishcut when a caller forgets one half of the endpoint.
	if (
		options.env &&
		("FISHCUT_DATA_DIR" in options.env || "FISHCUT_SOCKET" in options.env)
	)
		env.FISHCUT_TEST_APP = "1";
	// With this set Electron starts as plain Node and never opens a window.
	delete env.ELECTRON_RUN_AS_NODE;
	for (const [key, value] of [
		["FISHCUT_SMOKE_ENTRY", options.entry],
		["FISHCUT_SMOKE_URL", options.url],
		["FISHCUT_SMOKE_SELECTOR", options.expectSelector],
		["FISHCUT_SMOKE_SCRIPT", options.script],
		["FISHCUT_SMOKE_SHOW", options.show ? "1" : undefined],
	] as const) {
		if (value) env[key] = value;
		else delete env[key];
	}

	const child = spawn(binPath, [WRAPPER], {
		cwd: REPO_ROOT,
		env,
		stdio: ["ignore", "pipe", "pipe"],
		// its own process group, so the GPU and renderer helpers go down with it
		detached: true,
	});
	let stdout = "";
	let stderr = "";
	let ready: ElectronReady | null = null;
	let gaveUp: string | null = null;
	let spawnError: string | null = null;
	let lastLoadError = "";
	child.stderr?.on("data", (chunk) => {
		stderr += String(chunk);
	});
	let pending = "";
	child.stdout?.on("data", (chunk) => {
		const text = String(chunk);
		stdout += text;
		pending += text;
		const lines = pending.split("\n");
		pending = lines.pop() ?? "";
		for (const line of lines) {
			if (line.startsWith("FISHCUT_SMOKE_READY "))
				ready = JSON.parse(line.slice("FISHCUT_SMOKE_READY ".length));
			else if (line.startsWith("FISHCUT_SMOKE_FAIL "))
				gaveUp = JSON.parse(line.slice("FISHCUT_SMOKE_FAIL ".length)).error;
			else if (line.startsWith("FISHCUT_SMOKE_LOAD_ERROR ")) {
				const e = JSON.parse(line.slice("FISHCUT_SMOKE_LOAD_ERROR ".length));
				lastLoadError = `${e.description} (${e.code}) ${e.url}`;
			}
		}
	});

	let exited = false;
	let exitCode: number | null = null;
	const exitPromise = new Promise<void>((resolve) => {
		child.once("exit", (code) => {
			exited = true;
			exitCode = code;
			resolve();
		});
		child.once("error", (error) => {
			spawnError = error.message;
			exited = true;
			resolve();
		});
	});

	const killGroup = (signal: NodeJS.Signals) => {
		if (child.pid === undefined) return;
		try {
			process.kill(-child.pid, signal);
		} catch {
			/* already gone */
		}
	};
	const onParentExit = () => killGroup("SIGKILL");
	process.on("exit", onParentExit);
	const stopGroup = async () => {
		killGroup("SIGTERM");
		await Promise.race([exitPromise, Bun.sleep(2000)]);
		killGroup("SIGKILL");
		await Promise.race([exitPromise, Bun.sleep(1000)]);
	};

	const waitFor = async (done: () => boolean, ms: number) => {
		const end = Date.now() + ms;
		while (!done() && Date.now() < end) await Bun.sleep(50);
		return done();
	};

	let detail: string;
	let ok = false;
	try {
		const reachedReady = await waitFor(
			() => ready !== null || gaveUp !== null || exited,
			timeoutMs,
		);
		const got = ready as ElectronReady | null;
		if (spawnError !== null) {
			detail = `could not start Electron: ${spawnError}`;
		} else if (gaveUp !== null) {
			detail = `the smoke wrapper gave up: ${gaveUp}`;
		} else if (!got) {
			detail = !reachedReady
				? `no window finished loading within ${timeoutMs / 1000}s${lastLoadError ? ` (last load error: ${lastLoadError})` : ""}${options.expectSelector ? ` or held ${options.expectSelector}` : ""}`
				: `Electron exited (code ${exitCode}) before any window finished loading${lastLoadError ? ` (last load error: ${lastLoadError})` : ""}`;
		} else if (got.screenshot && got.screenshotBytes === 0) {
			detail = "the window screenshot is empty";
		} else {
			const quit = await waitFor(() => exited, quitGraceMs);
			if (!quit) {
				detail = `the app did not exit within ${quitGraceMs / 1000}s after its window loaded`;
			} else if (exitCode !== 0) {
				detail = `the app exited with code ${exitCode}, not 0`;
			} else {
				ok = true;
				detail = `${got.windows} window${got.windows === 1 ? "" : "s"}, page "${got.pageTitle}" at ${got.url}, ${got.visible ? "visible" : "hidden"} ${got.bounds.width}x${got.bounds.height}${got.selector === null ? "" : `, ${options.expectSelector} found`}, screenshot ${got.screenshotBytes} bytes, exited 0 (electron ${got.electron}, chrome ${got.chrome})`;
			}
		}
	} finally {
		if (!exited) await stopGroup();
		else killGroup("SIGKILL"); // helpers that outlived the main process
		process.off("exit", onParentExit);
		rmSync(userData, { recursive: true, force: true });
	}
	return {
		ok,
		detail,
		ready,
		exitCode,
		durationMs: Date.now() - started,
		stdout,
		stderr,
	};
}

async function main(): Promise<number> {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			entry: { type: "string" },
			url: { type: "string" },
			"expect-selector": { type: "string" },
			timeout: { type: "string" },
			"quit-grace": { type: "string" },
			out: { type: "string" },
			show: { type: "boolean" },
			env: { type: "string", multiple: true },
		},
	});
	const electron = findElectron();
	if (!electron.ok) {
		console.error(describeStatus("electron", electron));
		return 2;
	}
	const extraEnv: Record<string, string> = {};
	for (const pair of values.env ?? []) {
		const at = pair.indexOf("=");
		if (at < 1) {
			console.error(`--env wants KEY=VALUE, got '${pair}'`);
			return 2;
		}
		extraEnv[pair.slice(0, at)] = pair.slice(at + 1);
	}
	const outDir =
		values.out ??
		join(
			process.env.FISHCUT_PROOF_WORK ??
				mkdtempSync(join(tmpdir(), "current-e2e-out.")),
			"electron-smoke",
		);

	const ownDaemon = !values.entry && !values.url;
	const daemon = ownDaemon
		? await startDaemon({ cmd: SAMPLE_DAEMON_CMD, attach: false })
		: null;
	try {
		const result = await electronSmoke({
			entry: values.entry,
			url: values.url ?? daemon?.url,
			expectSelector:
				values["expect-selector"] ??
				(ownDaemon ? '[data-testid="clip"]' : undefined),
			timeoutMs: values.timeout ? Number(values.timeout) * 1000 : undefined,
			quitGraceMs: values["quit-grace"]
				? Number(values["quit-grace"]) * 1000
				: undefined,
			outDir,
			show: values.show,
			env: extraEnv,
			electronBin: electron.path,
		});
		if (!result.ok) {
			console.error(`electron stdout:\n${result.stdout.trim()}`);
			console.error(`electron stderr:\n${result.stderr.trim().slice(-2000)}`);
		}
		console.log(
			`${result.ok ? "PASS" : "FAIL"} electron-smoke: ${result.detail} (${(result.durationMs / 1000).toFixed(1)}s, ${electron.detail})`,
		);
		return result.ok ? 0 : 1;
	} finally {
		await daemon?.stop();
	}
}

if (import.meta.main) process.exit(await main());
