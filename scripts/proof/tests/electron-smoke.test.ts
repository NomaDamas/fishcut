// Tests of the Electron launch smoke (e2e/electron-smoke.ts): it opens a real window, tells a page that loaded
// from one that did not, swaps the app under test with the entry alone, and kills what hangs.
import { afterAll, describe, expect, setDefaultTimeout } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { freePort } from "../../test-port.ts";
import { startDaemon } from "../e2e/daemon.ts";
import { electronSmoke } from "../e2e/electron-smoke.ts";
import { SAMPLE_DAEMON_CMD } from "../e2e/sample/daemon-cmd.ts";
import { electronTest } from "./e2e-tools.ts";
import {
	alive,
	cleanTemps,
	REPO_ROOT,
	sh,
	tempDir,
	writeFiles,
} from "./helpers.ts";

setDefaultTimeout(60_000);
afterAll(cleanTemps);

const SMOKE = join(REPO_ROOT, "scripts/proof/e2e/electron-smoke.ts");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

async function withSamplePage<T>(run: (url: string) => Promise<T>): Promise<T> {
	const daemon = await startDaemon({ cmd: SAMPLE_DAEMON_CMD, attach: false });
	try {
		return await run(daemon.url);
	} finally {
		await daemon.stop();
	}
}

/** An app main file: the script text goes into a temp folder and its path comes back. */
function appMain(body: string): string {
	const dir = tempDir("fishcutelectron.");
	writeFiles(dir, {
		"main.cjs": `const { app, BrowserWindow } = require("electron");\n${body}\n`,
	});
	return join(dir, "main.cjs");
}

describe("electron smoke", () => {
	electronTest(
		"opens a window on the sample page, finds its content, shoots it and exits 0",
		async () => {
			await withSamplePage(async (url) => {
				const outDir = tempDir("fishcutelectron.");
				const r = await electronSmoke({
					url,
					expectSelector: '[data-testid="clip"]',
					outDir,
					timeoutMs: 20_000,
				});
				expect(r.detail).toMatch(/^1 window, page "Fishcut e2e sample"/);
				expect(r.ok).toBe(true);
				expect(r.exitCode).toBe(0);
				expect(r.ready?.windows).toBe(1);
				expect(r.ready?.selector).toBe(true);
				expect(r.ready?.screenshotBytes).toBeGreaterThan(1000);
				const png = readFileSync(join(outDir, "electron-window.png"));
				expect(png.subarray(0, 4).equals(PNG)).toBe(true);
				expect(png.length).toBe(r.ready?.screenshotBytes ?? -1);
			});
		},
	);

	electronTest(
		"the CLI with no arguments does the same through the sample daemon and exits 0",
		async () => {
			const r = await sh([
				"bun",
				SMOKE,
				"--out",
				join(tempDir("fishcutelectron."), "out"),
			]);
			expect(r.code).toBe(0);
			expect(r.stdout).toMatch(
				/^PASS electron-smoke: 1 window, page "Fishcut e2e sample"/,
			);
			expect(r.stdout.trim().split("\n")).toHaveLength(1);
		},
	);

	electronTest(
		"only the entry changes for another app: its own window, its own environment",
		async () => {
			await withSamplePage(async (url) => {
				const entry = appMain(
					`app.whenReady().then(() => {
					const win = new BrowserWindow({ show: false, width: 640, height: 480 });
					win.loadURL(process.env.APP_URL);
				});
				app.on("window-all-closed", () => app.quit());`,
				);
				const r = await electronSmoke({
					entry,
					env: { APP_URL: url },
					expectSelector: '[data-testid="undo"]',
					outDir: tempDir("fishcutelectron."),
					timeoutMs: 20_000,
				});
				expect(r.detail).toMatch(
					/page "Fishcut e2e sample".*640x480.*\[data-testid="undo"\] found/,
				);
				expect(r.ok).toBe(true);
			});
		},
	);

	electronTest(
		"an app that opens no window fails at the timeout and leaves no process",
		async () => {
			const pidFile = join(tempDir("fishcutelectron."), "pid");
			const entry = appMain(
				`require("node:fs").writeFileSync(process.env.PID_FILE, String(process.pid));
			app.whenReady().then(() => { /* started, never opens a window */ });`,
			);
			const started = Date.now();
			const r = await electronSmoke({
				entry,
				env: { PID_FILE: pidFile },
				outDir: tempDir("fishcutelectron."),
				timeoutMs: 3000,
			});
			expect(r.ok).toBe(false);
			expect(r.detail).toBe("no window finished loading within 3s");
			expect(Date.now() - started).toBeLessThan(15_000);
			expect(existsSync(pidFile)).toBe(true);
			expect(alive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
		},
	);

	electronTest(
		"a window whose page lacks the expected content fails and says which selector",
		async () => {
			await withSamplePage(async (url) => {
				const r = await electronSmoke({
					url,
					expectSelector: "#nothing-like-this",
					outDir: tempDir("fishcutelectron."),
					timeoutMs: 3000,
				});
				expect(r.ok).toBe(false);
				expect(r.detail).toBe(
					"no window finished loading within 3s or held #nothing-like-this",
				);
			});
		},
	);

	electronTest(
		"a page that cannot load fails at once with the load error",
		async () => {
			const r = await electronSmoke({
				// not port 1 and friends: Chromium calls them unsafe and refuses before connecting
				url: `http://127.0.0.1:${freePort()}/`,
				outDir: tempDir("fishcutelectron."),
				timeoutMs: 20_000,
			});
			expect(r.ok).toBe(false);
			expect(r.detail).toMatch(
				/^the smoke wrapper gave up: load failed: .*ERR_CONNECTION_REFUSED/,
			);
			expect(r.durationMs).toBeLessThan(15_000);
		},
	);

	electronTest(
		"an app that refuses to quit fails after the grace period and is killed",
		async () => {
			const pidFile = join(tempDir("fishcutelectron."), "pid");
			const entry = appMain(
				`require("node:fs").writeFileSync(process.env.PID_FILE, String(process.pid));
			app.whenReady().then(() => {
				const win = new BrowserWindow({ show: false });
				win.loadURL("data:text/html,<title>stuck</title><p>x</p>");
			});
			app.on("before-quit", (event) => event.preventDefault());`,
			);
			const r = await electronSmoke({
				entry,
				env: { PID_FILE: pidFile },
				outDir: tempDir("fishcutelectron."),
				timeoutMs: 20_000,
				quitGraceMs: 1500,
			});
			expect(r.ready?.pageTitle).toBe("stuck");
			expect(r.ok).toBe(false);
			expect(r.detail).toBe(
				"the app did not exit within 1.5s after its window loaded",
			);
			expect(alive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
		},
	);

	electronTest("a missing binary is reported, not thrown", async () => {
		const r = await electronSmoke({
			url: "http://127.0.0.1:1/",
			outDir: tempDir("fishcutelectron."),
			electronBin: "/nonexistent/Electron",
			timeoutMs: 3000,
		});
		expect(r.ok).toBe(false);
		expect(r.detail).toMatch(
			/^could not start Electron: .*(ENOENT|no such file)/i,
		);
	});
});
