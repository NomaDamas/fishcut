"use strict";
// Main-process wrapper for the Electron launch smoke (e2e/electron-smoke.ts runs `electron <this file>`).
//
//   FISHCUT_SMOKE_ENTRY     main file of the app under test, e.g. apps/desktop/main.cjs. It is required inside this
//                      process, so the wrapper watches the windows the app opens without the app's help.
//                      Unset: the wrapper opens one window itself and loads FISHCUT_SMOKE_URL (the sample page).
//   FISHCUT_SMOKE_URL       address for that built-in window
//   FISHCUT_SMOKE_SELECTOR  optional CSS selector; the window is ready only when the page holds it
//   FISHCUT_SMOKE_SCRIPT    optional JavaScript (the body of an async function) run in the ready window's page; what it
//                      returns (JSON) is `script` in the READY line. The page is the real one, bridge and IPC included.
//   FISHCUT_SMOKE_OUT       folder for the window screenshot
//   FISHCUT_SMOKE_USER_DATA userData folder (a temp one, so a run never touches the person's app data)
//   FISHCUT_SMOKE_SHOW=1    built-in window only: show it without taking focus (default: hidden, still rendered)
//
// stdout, one line each: `FISHCUT_SMOKE_READY {json}` when a window has finished loading (then the app is quit),
// `FISHCUT_SMOKE_FAIL {json}` when the wrapper itself gives up, `FISHCUT_SMOKE_LOAD_ERROR {json}` for a failed load.
// Swapping the app under test is only a different FISHCUT_SMOKE_ENTRY.
const { mkdirSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { app, BrowserWindow } = require("electron");

const env = process.env;
const entry = env.FISHCUT_SMOKE_ENTRY || "";
const url = env.FISHCUT_SMOKE_URL || "";
const selector = env.FISHCUT_SMOKE_SELECTOR || "";
const outDir = env.FISHCUT_SMOKE_OUT || "";
const show = env.FISHCUT_SMOKE_SHOW === "1";
const script = env.FISHCUT_SMOKE_SCRIPT || "";
const POLL_MS = 150;

function say(tag, payload) {
	process.stdout.write(`${tag} ${JSON.stringify(payload)}\n`);
}

function giveUp(message, code = 1) {
	say("FISHCUT_SMOKE_FAIL", { error: message });
	app.exit(code);
}

if (env.FISHCUT_SMOKE_USER_DATA)
	app.setPath("userData", env.FISHCUT_SMOKE_USER_DATA);
if (!entry && !url) {
	giveUp("neither FISHCUT_SMOKE_ENTRY nor FISHCUT_SMOKE_URL is set", 2);
}

let finished = false;

// Every window the app creates, in order. Load failures are reported but do not end the run: an app may show
// a loading page first, and the parent's timeout names the last failure if nothing ever loads.
app.on("browser-window-created", (_event, win) => {
	win.webContents.on(
		"did-fail-load",
		(_e, code, description, validatedUrl, isMainFrame) => {
			if (!isMainFrame) return;
			say("FISHCUT_SMOKE_LOAD_ERROR", { code, description, url: validatedUrl });
			if (!entry)
				giveUp(`load failed: ${description} (${code}) ${validatedUrl}`);
		},
	);
});

async function probe(win) {
	const contents = win.webContents;
	if (win.isDestroyed() || contents.isLoading()) return null;
	const href = contents.getURL();
	if (!href || href === "about:blank") return null;
	const dom = await contents.executeJavaScript(
		`(() => ({
			title: document.title,
			readyState: document.readyState,
			selector: ${JSON.stringify(selector)} ? document.querySelector(${JSON.stringify(selector)}) !== null : null,
		}))()`,
	);
	if (dom.readyState !== "complete") return null;
	if (selector && !dom.selector) return null;
	return { href, dom };
}

async function finish(win, found) {
	finished = true;
	let scriptResult = null;
	if (script) {
		try {
			scriptResult = await win.webContents.executeJavaScript(
				`(async () => {${script}})()`,
			);
		} catch (error) {
			scriptResult = { error: String(error?.message ?? error) };
		}
	}
	let screenshot = null;
	let screenshotBytes = 0;
	if (outDir) {
		mkdirSync(outDir, { recursive: true });
		const png = (await win.webContents.capturePage()).toPNG();
		screenshotBytes = png.length;
		screenshot = join(outDir, "electron-window.png");
		writeFileSync(screenshot, png);
	}
	say("FISHCUT_SMOKE_READY", {
		windows: BrowserWindow.getAllWindows().length,
		windowTitle: win.getTitle(),
		pageTitle: found.dom.title,
		url: found.href,
		visible: win.isVisible(),
		bounds: win.getBounds(),
		selector: selector ? found.dom.selector : null,
		screenshot,
		screenshotBytes,
		electron: process.versions.electron,
		chrome: process.versions.chrome,
		script: scriptResult,
	});
	// the parent waits for the process to end by itself; a hanging quit is its failure to report
	setTimeout(() => app.quit(), 50);
}

const timer = setInterval(async () => {
	if (finished || !app.isReady()) return;
	try {
		for (const win of BrowserWindow.getAllWindows()) {
			const found = await probe(win).catch(() => null);
			if (found && !finished) {
				clearInterval(timer);
				await finish(win, found);
				return;
			}
		}
	} catch (error) {
		clearInterval(timer);
		giveUp(`probe failed: ${error?.message ?? error}`);
	}
}, POLL_MS);

process.on("uncaughtException", (error) =>
	giveUp(`uncaught: ${error.stack || error}`),
);

if (entry) {
	require(resolve(entry));
} else {
	if (!show && process.platform === "darwin" && app.dock) app.dock.hide();
	app.on("window-all-closed", () => app.quit());
	app.whenReady().then(() => {
		const win = new BrowserWindow({
			width: 1280,
			height: 800,
			show: false,
			webPreferences: {
				contextIsolation: true,
				sandbox: true,
				nodeIntegration: false,
			},
		});
		win.loadURL(url).catch(() => {
			/* did-fail-load reports it */
		});
		if (show) win.showInactive();
	});
}
