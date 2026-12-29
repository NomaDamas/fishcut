"use strict";
// Fishcut desktop shell (Electron main). The app is the web app the local daemon serves; this file only
//   1. asks the CLI for the window's launch URL (`<bun> apps/cli/main.ts web-url --json`), which attaches to the
//      daemon of the data folder or starts it (the CLI's start lock keeps it to one daemon per data folder),
//   2. opens dashboard and project windows on that URL (the daemon mints the window's session cookie and redirects to the app).
// Which CLI and bun run is program.cjs: unpacked, the checkout this file sits in; fishcut.app, its own program folder
// in Contents/Resources/fishcut (no checkout, no question at launch); FISHCUT_REPO points the app at a checkout.
// The daemon outlives the window: it is the device's daemon, shared with the CLI and other windows. A daemon of this
// same program folder whose build differs (the checkout changed, fishcut.app was replaced at its path) is restarted
// when the app opens a window, whatever windows or phones are connected to it (#1014, #2509: `--over-windows`), and this
// app's open windows load again from the new one. Only work holds it (a job, an AI answer, a drag, an unsaved project):
// then the page shows a banner and main asks again until the work ends. A daemon from another program folder (a checkout while the app opens, or
// the other way round) is never restarted: the CLI only warns (#1812). The restart keeps the remote mode and the open
// projects (apps/server/README.md).
// The packed app's menu installs and removes the terminal command, a link `fishcut` (in ~/.local/bin, else
// /usr/local/bin) to the program folder's bin/fishcut launcher (#2239, #2347, terminal-command.cjs); a daemon it starts
// runs from this same program folder.
// fishcut.app is also the daemon's Electron for the export page and the isolated skill renderer.
// On macOS the window has a native chrome (#634): the page draws a Finder-style toolbar in the title
// bar with the window buttons inset over it, and the sidebar shows the window's vibrancy. The page's theme
// choice (light, dark, system) becomes the app appearance through one validated message (#724).
//
// Environment (all optional):
//   FISHCUT_DATA_DIR   daemon data folder (CLI default ~/.fishcut)
//   FISHCUT_SOCKET     daemon socket (CLI default <data>/daemon.sock)
//   FISHCUT_BUN           bun binary for a checkout run (default: ~/.bun/bin/bun, then `bun` on PATH)
//   FISHCUT_REPO          packed app (fishcut.app) only: run this checkout's CLI instead of the app's own
//   FISHCUT_KEEP_DAEMON=1  never restart a daemon of a different build (the CLI only warns)
const { execFile } = require("node:child_process");
const { homedir } = require("node:os");
const { join } = require("node:path");
const {
	app,
	BrowserWindow,
	dialog,
	ipcMain,
	Menu,
	nativeTheme,
	shell,
} = require("electron");

const {
	appMenuTemplate,
	CHANNELS,
	closeWindowOrSettings,
	checkChannelId,
	checkKeyName,
	checkKeyValue,
	checkProviderId,
	checkShowFile,
	projectAssetFile,
	checkTheme,
	keyNames,
	windowChrome,
	folderDialogOptions,
	pickedFolder,
	rememberSettingsOpen,
	runFolderGrantCli,
	skillActionHandler,
	runExternalAgentCli,
	runExternalAgentsCli,
	runDisconnectCli,
	runBusinessDisconnectCli,
	runKeyCli,
	runProviderCli,
	providerSaveHandler,
} = require("./bridge.cjs");
const {
	checkoutDockIcon,
	cliCommand,
	exportPageEntry,
	packedRoot,
	skillRendererEntry,
	terminalLauncher,
	testAppIsolationError,
} = require("./program.cjs");
const {
	elevationDialog,
	installTerminalCommand,
	outcomeDialog,
	removeTerminalCommand,
} = require("./terminal-command.cjs");

const {
	DesktopWindows,
	dashboardFailure,
	workspacePage,
} = require("./windows.cjs");
// The windows whose page reported its settings screen open (#2110). A navigation or a crash of the page ends the report.
const settingsOpen = new WeakSet();
const windows = new DesktopWindows(
	launchUrl,
	createWindow,
	(win, id) => win.webContents.send(CHANNELS.revealAssistant, id),
	(win, at) =>
		win.webContents.send(
			CHANNELS.reopenEditor,
			...(at === undefined ? [] : [at]),
		),
);

/** The CLI to run (program.cjs), shared by the launch URL and the key calls. */
function cliOf() {
	return cliCommand({
		packed: app.isPackaged,
		resourcesPath: process.resourcesPath,
		desktopDir: __dirname,
		env: process.env,
		home: homedir(),
	});
}

/** Whether an open window holds text the person did not send or save; loading it again would lose that text. */
async function holdsInput() {
	const answers = await Promise.all(
		windows
			.open()
			.map((win) =>
				win.webContents
					.executeJavaScript("window.fishcutHoldsInput?.() === true")
					.catch(() => false),
			),
	);
	return answers.includes(true);
}

/**
 * The launch URL from the CLI (it starts the daemon when none answers). A daemon of an older build is restarted on the
 * way whatever is connected to it, unless one of this app's windows holds unsent text: then a later look does it.
 */
async function launchUrl() {
	const cli = cliOf();
	if (cli.error) throw new Error(cli.error);
	const holds = await holdsInput();
	return new Promise((resolveUrl, reject) => {
		execFile(
			cli.bun,
			[cli.main, "web-url", ...(holds ? [] : ["--over-windows"]), "--json"],
			{ cwd: cli.cwd, timeout: 45_000, env: cli.env },
			(error, stdout, stderr) => {
				let body;
				try {
					body = JSON.parse(String(stdout).trim().split("\n").pop() || "{}");
				} catch {
					body = undefined;
				}
				// the CLI's one-line notice: it restarted a daemon of a different build, or left one running (busy, another program folder)
				const notice = String(stderr).trim();
				if (notice) console.warn(`fishcut: ${notice}`);
				if (body?.ok && typeof body.url === "string") {
					// the old daemon took the open windows' session with it; the one being opened is not among them yet
					if (body.restarted) void windows.relaunch(body.url);
					if (body.stale?.waiting || (holds && body.stale)) restartLater();
					return resolveUrl(body.url);
				}
				const why =
					body?.error?.message ||
					String(stderr).trim() ||
					error?.message ||
					"no answer";
				reject(new Error(`could not reach the fishcut daemon: ${why}`));
			},
		);
	});
}

const RESTART_LOOK_MS = 10_000;
let restartTimer;

/** A daemon of an older build was left running for its work or for unsent text (#2509): ask again until it is restarted. */
function restartLater() {
	if (restartTimer) return;
	restartTimer = setTimeout(async () => {
		restartTimer = undefined;
		if (await holdsInput()) return restartLater();
		await launchUrl().catch((error) => {
			console.warn(`fishcut: ${error.message}`);
			restartLater();
		});
	}, RESTART_LOOK_MS);
}

// The window chrome (#634, #2166): the window buttons at the place packages/core/window-chrome.json gives (their middle
// is the 52px head's middle, the page's content starts after them at the file's `lead`), vibrancy behind the
// transparent page ground. The page's head size and lead come from the same file (apps/web/build.ts).
function macChrome() {
	const place = windowChrome(cliOf().cwd);
	return {
		titleBarStyle: "hiddenInset",
		...(place ? { trafficLightPosition: place } : {}),
		vibrancy: "sidebar",
		visualEffectState: "followWindow",
		backgroundColor: "#00000000",
	};
}
const CHROME =
	process.platform === "darwin"
		? macChrome
		: () => ({ backgroundColor: "#1b1b1e" });

function isAppUrl(target, origin) {
	try {
		return new URL(target).origin === origin;
	} catch {
		return false;
	}
}

function createWindow(origin) {
	const win = new BrowserWindow({
		width: 1440,
		height: 900,
		minWidth: 960,
		minHeight: 600,
		title: "fishcut",
		...CHROME(),
		show: false,
		webPreferences: {
			preload: join(__dirname, "preload.cjs"),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
		},
	});
	// The window stays on the daemon's origin; anything else opens in the person's browser. A restarted daemon can be on
	// another port, so the origin is the one the window has now.
	const here = () => windows.originOf(win) ?? origin;
	win.webContents.setWindowOpenHandler(({ url: target }) => {
		if (/^https?:/.test(target) && !isAppUrl(target, here()))
			void shell.openExternal(target);
		return { action: "deny" };
	});
	win.webContents.on("will-navigate", (event, target) => {
		if (!workspacePage(target, here())) event.preventDefault();
	});
	win.webContents.on("will-redirect", (event, target) => {
		if (!workspacePage(target, here())) event.preventDefault();
	});
	// A page that loads again (a reload, a new launch address) reports its settings screen afresh, and one that crashed
	// has none: Cmd+W must not wait for a close the page cannot answer. A hash change is not a navigation here.
	const forgetSettings = () => settingsOpen.delete(win);
	win.webContents.on("did-navigate", forgetSettings);
	win.webContents.on("render-process-gone", forgetSettings);
	return win;
}

// What the page may ask of the window (preload.cjs). Only this app's windows on the daemon's origin are heard;
// bridge.cjs checks the values.
function ownWindow(event) {
	const win = BrowserWindow.fromWebContents(event.sender);
	const origin = win && windows.originOf(win);
	if (!origin || event.senderFrame !== event.sender.mainFrame) return undefined;
	return workspacePage(event.senderFrame.url, origin) ? win : undefined;
}

/** Register workspace IPC and open the dashboard when Electron is ready. */
function startWindow() {
	ipcMain.handle(CHANNELS.openEditor, (event, id, at) =>
		ownWindow(event) ? windows.openEditor(id, at) : false,
	);
	ipcMain.handle(CHANNELS.showDashboard, (event, view, id) =>
		ownWindow(event) ? windows.showDashboard(view, id) : false,
	);
	// The page's theme choice drives the app appearance; "system" hands it back to macOS.
	ipcMain.on(CHANNELS.theme, (event, preference) => {
		if (!ownWindow(event)) return;
		const theme = checkTheme(preference);
		if (theme) nativeTheme.themeSource = theme;
	});

	// The page's report of its settings screen (#2110): the File menu's Cmd+W is taken before the page sees the key, so
	// main must know whether to close the screen or the window.
	ipcMain.on(CHANNELS.settingsOpen, (event, open) =>
		rememberSettingsOpen(settingsOpen, ownWindow(event), open),
	);

	// Project keeps its original create-folder behavior; model selection opens an existing folder only.
	ipcMain.handle(CHANNELS.pickFolder, async (event, purpose) => {
		const win = ownWindow(event);
		if (!win) return null;
		const options = folderDialogOptions(purpose);
		if (!options) return null;
		return pickedFolder(await dialog.showOpenDialog(win, options));
	});

	// The export dialog's 저장 위치 (#1164): the native picker, then a one-time grant from the daemon's socket for that
	// folder. Only the person's pick in this app's window makes a grant; the page never names a folder to the port.
	ipcMain.handle(CHANNELS.pickExportFolder, async (event) => {
		const win = ownWindow(event);
		if (!win) return null;
		const result = await dialog.showOpenDialog(win, {
			title: "내보낼 폴더",
			buttonLabel: "고르기",
			properties: ["openDirectory", "createDirectory", "promptToCreate"],
		});
		const folder = pickedFolder(result);
		if (!folder) return null;
		const cli = cliOf();
		if (cli.error) return null;
		return runFolderGrantCli(cli, folder, execFile);
	});

	// "Finder에서 보기": an exported file (the export band) or a project's document.json (모든 영상's project menu).
	ipcMain.handle(CHANNELS.showFile, (event, path) => {
		if (!ownWindow(event)) return false;
		const file = checkShowFile(path);
		if (!file) return false;
		shell.showItemInFolder(file);
		return true;
	});

	ipcMain.handle(CHANNELS.showAsset, async (event, projectId, assetId) => {
		const win = ownWindow(event);
		if (!win) return false;
		const file = await projectAssetFile(
			event.sender.session,
			windows.originOf(win),
			projectId,
			assetId,
		);
		if (!file) return false;
		shell.showItemInFolder(file);
		return true;
	});

	// API keys (#947): the daemon accepts a key change on its Unix socket only, so the window asks main and main runs the
	// bundled CLI (`keys set NAME` with the value on stdin, `keys remove NAME`). Only this app's window, only a name
	// from api-keys.json, only a plain visible value; the value is on no argument list and is not answered back.
	const keyCall = async (event, op, name, value) => {
		if (!ownWindow(event)) return { ok: false, error: "not this app's window" };
		const cli = cliOf();
		if (cli.error) return { ok: false, error: cli.error };
		const key = checkKeyName(name, keyNames(cli.cwd));
		if (!key) return { ok: false, error: "unknown key name" };
		if (op === "set" && !checkKeyValue(value))
			return {
				ok: false,
				error:
					"a key must be visible characters without spaces, quotes or backslashes",
			};
		return runKeyCli(cli, op, key, op === "set" ? value : "", execFile);
	};
	ipcMain.handle(CHANNELS.keySave, (event, name, value) =>
		keyCall(event, "set", name, value),
	);
	ipcMain.handle(CHANNELS.keyRemove, (event, name) =>
		keyCall(event, "remove", name, ""),
	);

	// Pi providers (#2464): the daemon changes them on its Unix socket only, so the window asks main and main runs the
	// bundled CLI (`agent providers register ID --params -` with the body on stdin, `agent providers remove ID`), the
	// same commands a terminal uses. Only this app's window, only a valid provider id and a plain JSON object under 128 KiB;
	// a save waits for the person's click in a native dialog, which a script in the page cannot press.
	ipcMain.handle(
		CHANNELS.providerSave,
		providerSaveHandler({
			ownWindow,
			cliOf,
			execFile,
			showMessageBox: (win, options) => dialog.showMessageBox(win, options),
		}),
	);
	ipcMain.handle(CHANNELS.providerRemove, (event, id) => {
		if (!ownWindow(event)) return { ok: false, error: "not this app's window" };
		const provider = checkProviderId(id);
		if (!provider) return { ok: false, error: "bad provider id" };
		const cli = cliOf();
		if (cli.error) return { ok: false, error: cli.error };
		return runProviderCli(cli, "remove", provider, undefined, execFile);
	});

	ipcMain.handle(
		CHANNELS.skillAction,
		skillActionHandler({
			ownWindow,
			cliOf,
			execFile,
			showOpenDialog: (win, options) => dialog.showOpenDialog(win, options),
			showMessageBox: (win, options) => dialog.showMessageBox(win, options),
			openPath: (folder) => shell.openPath(folder),
		}),
	);

	// 외부 에이전트 연결 (#2591): the bundled CLI reads the links and makes them, and needs no daemon. Only this app's window.
	ipcMain.handle(CHANNELS.externalAgents, (event) => {
		if (!ownWindow(event)) return { ok: false, error: "not this app's window" };
		const cli = cliOf();
		if (cli.error) return { ok: false, error: cli.error };
		return runExternalAgentsCli(cli, execFile);
	});
	ipcMain.handle(CHANNELS.externalAgent, (event, action, id) => {
		if (!ownWindow(event)) return { ok: false, error: "not this app's window" };
		const cli = cliOf();
		if (cli.error) return { ok: false, error: cli.error };
		return runExternalAgentCli(cli, action, id, execFile);
	});

	// The settings screen's 연결 해제 (#1126): the daemon takes a disconnect on its socket only, so the window asks main and
	// main runs the bundled CLI (`publish disconnect ID`). Only this app's window, only a plain channel id.
	ipcMain.handle(CHANNELS.publishDisconnect, (event, id) => {
		if (!ownWindow(event)) return { ok: false, error: "not this app's window" };
		const channel = checkChannelId(id);
		if (!channel) return { ok: false, error: "bad channel id" };
		const cli = cliOf();
		if (cli.error) return { ok: false, error: cli.error };
		return runDisconnectCli(cli, channel, execFile);
	});
	ipcMain.handle(CHANNELS.businessDisconnect, (event, mode, id, localOnly) => {
		if (!ownWindow(event)) return { ok: false, error: "not this app's window" };
		const cli = cliOf();
		if (cli.error) return { ok: false, error: cli.error };
		return runBusinessDisconnectCli(cli, mode, id, localOnly, execFile);
	});

	app.on("window-all-closed", () => app.quit());

	// The app menu's "설정…" (Cmd+,, #1126) asks the focused window's page to open its settings screen; the page's
	// own Cmd+, does the same in a browser tab. Other platforms keep Electron's default menu and the page's Ctrl+,.
	const openSettings = () => {
		const win =
			BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
		if (win && workspacePage(win.webContents.getURL(), windows.originOf(win)))
			win.webContents.send(CHANNELS.openSettings);
	};

	// The File menu's Cmd+W: a window with its settings screen open closes the screen and stays (#2110); the last
	// window asks before it goes, since closing it quits the app (#2105).
	const closeWindow = (_item, focused) => {
		const win =
			focused instanceof BrowserWindow
				? focused
				: BrowserWindow.getFocusedWindow();
		void closeWindowOrSettings(
			win,
			BrowserWindow.getAllWindows(),
			(parent, options) => dialog.showMessageBox(parent, options),
			settingsOpen,
			(settingsWin) => settingsWin.webContents.send(CHANNELS.closeSettings),
		);
	};

	// The app menu's terminal command items (#2239, terminal-command.cjs): only the packed app has the launcher.
	const terminalCommand = async (op) => {
		const win =
			BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
		const show = (options) =>
			win
				? dialog.showMessageBox(win, options)
				: dialog.showMessageBox(options);
		const run =
			op === "remove" ? removeTerminalCommand : installTerminalCommand;
		const outcome = await run({
			launcher: terminalLauncher(process.resourcesPath),
			askAdmin: async ({ dir, noUserFolder }) =>
				(await show(elevationDialog(op, dir, { noUserFolder }))).response === 0,
		}).catch((error) => ({ kind: "failed", detail: String(error) }));
		const answer = outcomeDialog(op, outcome);
		if (answer) await show(answer);
	};
	const terminal = app.isPackaged
		? {
				install: () => void terminalCommand("install"),
				uninstall: () => void terminalCommand("remove"),
			}
		: undefined;

	app.whenReady().then(() => {
		const icon = checkoutDockIcon(process.platform, app.isPackaged, __dirname);
		if (icon) app.dock?.setIcon(icon);
		if (process.platform === "darwin")
			Menu.setApplicationMenu(
				Menu.buildFromTemplate(
					appMenuTemplate(app.name, openSettings, closeWindow, terminal),
				),
			);
		app.on("activate", () => {
			void windows
				.showDashboard()
				.catch((error) =>
					dialog.showErrorBox("fishcut", dashboardFailure(error)),
				);
		});
		return windows.showDashboard().catch((error) => {
			dialog.showErrorBox("fishcut", error.message);
			app.exit(1);
		});
	});
}

// Only the two fixed worker entries inside this app may replace the desktop window.
const programRoot = app.isPackaged
	? packedRoot(process.resourcesPath)
	: undefined;
const page =
	programRoot &&
	(skillRendererEntry(process.argv, programRoot) ??
		exportPageEntry(process.argv, programRoot));
if (page) require(page);
else {
	const isolationError = testAppIsolationError(process.env, homedir());
	if (isolationError) {
		console.error(`fishcut: ${isolationError}`);
		app.whenReady().then(() => app.exit(78));
	} else startWindow();
}
