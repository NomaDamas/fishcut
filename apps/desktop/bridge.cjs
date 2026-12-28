"use strict";
// The checks main.cjs runs on what the page asks of the window through preload.cjs (pure, so bun tests them):
//   fishcut:theme         light | dark | system
//   fishcut:pick-folder   optional project | model purpose; the answer is the folder the person picked in the native dialog, or null
//   fishcut:pick-export-folder  no argument; the export dialog's 저장 위치 (#1164): main shows the native dialog, then
//                         asks the daemon on its socket for a one-time grant for that folder (bundled CLI
//                         `export-folder-grant DIR`); the answer is {folder, grant} or null. The page sends only the
//                         grant to the port, which writes outside the project for nothing else
//   fishcut:show-file     a file to reveal in Finder: an absolute path to an existing regular file an export writes (.mp4,
//                         .mov, .m4a, .wav) or a project's document.json (모든 영상's "Finder에서 보기", #1733)
//   fishcut:show-asset    project and asset IDs: main asks the window's daemon for the file to reveal
//   fishcut:key-save      an API key name from api-keys.json and its value: main runs `keys set NAME` of the bundled CLI
//                         with the value on STDIN (never an argument); the daemon accepts a key change only on its socket
//   fishcut:key-remove    a key name from api-keys.json: `keys remove NAME`
//   fishcut:provider-save   a Pi provider as a plain JSON object (under 128 KiB, `id` among its fields): main first asks the
//                         person in a native dialog (never showing the key; 취소 answers {ok: false, error: "canceled"}),
//                         then runs `agent providers
//                         register ID --params -` of the bundled CLI with the rest of the object on STDIN (an `api_key` is
//                         never an argument); the daemon changes providers only on its socket (#2464). The answer is the CLI's JSON
//   fishcut:provider-remove a Pi provider id: `agent providers remove ID`; the answer is the CLI's JSON
//   fishcut:open-settings main -> page only, no data: the app menu's "설정…" (Cmd+,) opens the app's settings screen
//   fishcut:settings-open a boolean: the page reports whether its settings screen is open (#2110), so that Cmd+W, which the
//                         menu takes before the page can see it, closes the screen and not the window
//   fishcut:close-settings main -> page only, no data: Cmd+W while the page reported its settings screen open (#2110)
//   fishcut:publish-disconnect  a publishing channel id: main runs `publish disconnect ID` of the bundled CLI; the daemon
//                         takes a disconnect on its socket only (the settings screen's 연결 해제, #1126)
//   fishcut:skill-action  the skills settings page requests one named operation. Only the native picker supplies a path.
// Anything else is dropped. The page never gets an Electron or Node object, only these answers.
const { lstatSync, readFileSync, statSync } = require("node:fs");
const {
	basename,
	dirname,
	extname,
	isAbsolute,
	join,
	normalize,
} = require("node:path");

const CHANNELS = Object.freeze({
	theme: "fishcut:theme",
	openEditor: "fishcut:open-editor",
	showDashboard: "fishcut:show-dashboard",
	revealAssistant: "fishcut:reveal-assistant",
	reopenEditor: "fishcut:reopen-editor",
	pickFolder: "fishcut:pick-folder",
	pickExportFolder: "fishcut:pick-export-folder",
	showFile: "fishcut:show-file",
	showAsset: "fishcut:show-asset",
	keySave: "fishcut:key-save",
	keyRemove: "fishcut:key-remove",
	providerSave: "fishcut:provider-save",
	providerRemove: "fishcut:provider-remove",
	openSettings: "fishcut:open-settings",
	settingsOpen: "fishcut:settings-open",
	closeSettings: "fishcut:close-settings",
	skillAction: "fishcut:skill-action",
	externalAgents: "fishcut:external-agents",
	externalAgent: "fishcut:external-agent",
	publishDisconnect: "fishcut:publish-disconnect",
	businessDisconnect: "fishcut:tiktok-business-disconnect",
});

/** The app menu's terminal command items (#2239). */
const TERMINAL_MENU = Object.freeze({
	install: "터미널 명령 설치…",
	uninstall: "터미널 명령 제거…",
});

/**
 * The macOS app menu (#1126): Electron's standard menus by role, with "설정…" (Cmd+,) in the app menu where a Mac
 * app keeps its settings. `openSettings` runs when it is chosen (main sends CHANNELS.openSettings to the window).
 */
/** The question before Cmd+W closes the last window, which quits the app (#2105). 닫기 is the first button. */
const LAST_WINDOW_CLOSE_DIALOG = Object.freeze({
	type: "question",
	buttons: ["닫기", "취소"],
	defaultId: 0,
	cancelId: 1,
	message: "fishcut을 닫을까요?",
	detail: "마지막 창이라 닫으면 앱이 종료됩니다.",
});

/**
 * Cmd+W (#2105): closes the focused window, but asks first when it is the last open window, since closing it quits the
 * app (main.cjs `window-all-closed`). True when the window was closed. The red close button and Cmd+Q do not ask.
 */
async function closeWindowAsking(win, openWindows, ask) {
	if (!win || win.isDestroyed()) return false;
	const last = !openWindows.some((w) => w !== win && !w.isDestroyed());
	if (last) {
		const { response } = await ask(win, LAST_WINDOW_CLOSE_DIALOG);
		if (response !== 0 || win.isDestroyed()) return false;
	}
	win.close();
	return true;
}

/** What the page reported about its settings screen: true or false, or undefined for anything else (#2110). */
function checkSettingsOpen(value) {
	return typeof value === "boolean" ? value : undefined;
}

/**
 * Keeps the page's report of its settings screen per window: `settingsOpen` is a WeakSet of the windows whose page said
 * its screen is open. `win` is undefined for a sender that is not this app's window, and the report is dropped then.
 */
function rememberSettingsOpen(settingsOpen, win, value) {
	const open = checkSettingsOpen(value);
	if (!win || open === undefined) return;
	if (open) settingsOpen.add(win);
	else settingsOpen.delete(win);
}

/**
 * Cmd+W (#2110): a window whose page reported its settings screen open gets `closeSettings(win)` and stays open, so the
 * key never closes the window or ends the app under the screen. Any other window goes through closeWindowAsking (#2105).
 * True when the window was closed.
 */
async function closeWindowOrSettings(
	win,
	openWindows,
	ask,
	settingsOpen,
	closeSettings,
) {
	if (win && !win.isDestroyed() && settingsOpen.has(win)) {
		closeSettings(win);
		return false;
	}
	return closeWindowAsking(win, openWindows, ask);
}

/**
 * `terminal` (optional, only the packed app has the launcher): `{install, uninstall}`, the two menu items of the terminal
 * command (#2239, terminal-command.cjs), after "설정…".
 */
function appMenuTemplate(appName, openSettings, closeWindow, terminal) {
	return [
		{
			label: appName,
			submenu: [
				{ role: "about" },
				{ type: "separator" },
				{ label: "설정…", accelerator: "CmdOrCtrl+,", click: openSettings },
				...(terminal
					? [
							{ type: "separator" },
							{ label: TERMINAL_MENU.install, click: terminal.install },
							{ label: TERMINAL_MENU.uninstall, click: terminal.uninstall },
						]
					: []),
				{ type: "separator" },
				{ role: "services" },
				{ type: "separator" },
				{ role: "hide" },
				{ role: "hideOthers" },
				{ role: "unhide" },
				{ type: "separator" },
				{ role: "quit" },
			],
		},
		// the default File menu's Close Window, with closeWindow closing the settings screen first and asking before the
		// last window goes (#2105, #2110)
		{
			role: "fileMenu",
			submenu: [
				{ label: "창 닫기", accelerator: "CmdOrCtrl+W", click: closeWindow },
			],
		},
		// its Paste item is what turns Cmd+V into the page's paste event: the editor imports files from the system clipboard
		// (Finder copies, screenshots) from that event (#2399), and a keydown the page refuses never reaches it
		{ role: "editMenu" },
		{ role: "viewMenu" },
		{ role: "windowMenu" },
	];
}

const THEME_PREFERENCES = Object.freeze(["light", "dark", "system"]);

/** The theme preference, or undefined when it is not one of the three. */
function checkTheme(value) {
	return THEME_PREFERENCES.includes(value) ? value : undefined;
}

/** What an export writes (export settings: mp4 or mov video, m4a or wav sound, #1145). */
const EXPORT_EXTENSIONS = Object.freeze([".mp4", ".mov", ".m4a", ".wav"]);

/** A project's document file: revealing it shows the project folder (모든 영상's "Finder에서 보기", #1733). */
const PROJECT_DOCUMENT = "document.json";

/**
 * The file to reveal, or undefined: absolute, no NUL, an existing regular file that is what an export writes or a
 * project's `document.json` (nothing else). The document must itself be a regular file: a symlink named
 * `document.json` is refused even when it points at one (an export file may still be reached through a link, as before).
 */
function checkShowFile(value) {
	if (typeof value !== "string" || value.length === 0 || value.length > 4096)
		return undefined;
	if (value.includes("\0") || !isAbsolute(value)) return undefined;
	const path = normalize(value);
	const document = basename(path) === PROJECT_DOCUMENT;
	if (!document && !EXPORT_EXTENSIONS.includes(extname(path).toLowerCase()))
		return undefined;
	try {
		return (document ? lstatSync(path) : statSync(path)).isFile()
			? path
			: undefined;
	} catch {
		return undefined;
	}
}

/** Resolve a source using the same daemon and window session as the editor. The page supplies only IDs. */
async function projectAssetFile(session, origin, projectId, assetId) {
	const ids = [projectId, assetId];
	// Keep each value in one URL segment. The daemon checks that the project contains the requested asset.
	if (
		ids.some(
			(id) => typeof id !== "string" || !id || /[/\\?#]|^\.{1,2}$/.test(id),
		)
	)
		return undefined;
	try {
		const [project, asset] = ids.map(encodeURIComponent);
		const response = await session.fetch(
			`${origin}/api/projects/${project}/media/${asset}/path`,
			{
				credentials: "include",
				redirect: "error",
			},
		);
		if (!response.ok) return undefined;
		const { ok, path } = await response.json();
		return ok === true &&
			typeof path === "string" &&
			isAbsolute(path) &&
			statSync(path).isFile()
			? path
			: undefined;
	} catch {
		return undefined;
	}
}

/** The key names Fishcut knows: the keys of api-keys.json under a program folder (the one list, no copy here). */
function keyNames(programRoot) {
	try {
		return Object.keys(
			JSON.parse(
				readFileSync(
					join(programRoot, "packages/core/providers/api-keys.json"),
					"utf8",
				),
			),
		);
	} catch {
		return [];
	}
}

/**
 * The window buttons' place from packages/core/window-chrome.json under a program folder (#2166): the one file the page's
 * head size and the buttons' `trafficLightPosition` both come from. Undefined when it cannot be read or is not whole
 * numbers: the window then keeps macOS's own place for the buttons.
 */
function windowChrome(programRoot) {
	try {
		const { lights } = JSON.parse(
			readFileSync(
				join(programRoot, "packages/core/window-chrome.json"),
				"utf8",
			),
		);
		return Number.isInteger(lights?.x) && Number.isInteger(lights?.y)
			? { x: lights.x, y: lights.y }
			: undefined;
	} catch {
		return undefined;
	}
}

/** The key name, or undefined when it is not one of `names`. */
function checkKeyName(value, names) {
	return typeof value === "string" && names.includes(value) ? value : undefined;
}

/** The key value, or undefined: visible characters only, no quotes, backslash or space, 1..512 long. */
function checkKeyValue(value) {
	return typeof value === "string" &&
		/^[\x21-\x7e]{1,512}$/.test(value) &&
		!/["'\\]/.test(value)
		? value
		: undefined;
}

/** A Pi provider id, or undefined: the daemon's own rule (apps/server/src/pi-provider-registry.ts `PROVIDER_ID`), so a bad one never reaches the CLI. */
function checkProviderId(value) {
	return typeof value === "string" && /^[a-z][a-z0-9_-]{1,63}$/u.test(value)
		? value
		: undefined;
}

/** The most a provider body may hold: the daemon's own limit for the route (apps/server/src/routes.ts). */
const PROVIDER_BODY_LIMIT = 128 * 1024;

/**
 * A provider body as the plain JSON object the page sent, or undefined: not an array, not a class instance, and under
 * 128 KiB once written as JSON.
 */
function checkProviderBody(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return undefined;
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return undefined;
	let text;
	try {
		text = JSON.stringify(value);
	} catch {
		return undefined;
	}
	return typeof text === "string" &&
		Buffer.byteLength(text, "utf8") < PROVIDER_BODY_LIMIT
		? value
		: undefined;
}

/** A publishing channel id (`ch_...`, or a migrated id such as `c-yt`), or undefined: letters, digits, `_` and `-`, not starting with `-` (never a flag). */
function checkChannelId(value) {
	return typeof value === "string" &&
		/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value)
		? value
		: undefined;
}

/**
 * Runs the bundled CLI with `args` and `--json`; `stdin` (a key value) goes to the child's stdin and nowhere else, and is
 * scrubbed from an error. Skill results stay in main for validation before returning only the requested fields.
 */
function runCliJson(cli, args, execFile, stdin, options = {}) {
	return new Promise((resolveAnswer) => {
		const child = execFile(
			cli.bun,
			[cli.main, ...args, "--json"],
			{ cwd: cli.cwd, timeout: 30_000, env: cli.env },
			(error, stdout, stderr) => {
				let body;
				try {
					body = JSON.parse(String(stdout).trim().split("\n").pop() || "{}");
				} catch {
					body = undefined;
				}
				if (args[0] === "skills") {
					if (!error && body?.ok === true) return resolveAnswer(body);
					const message = body?.error?.message;
					return resolveAnswer({
						ok: false,
						error:
							typeof message === "string"
								? message.slice(0, 300)
								: "스킬 작업을 완료할 수 없습니다.",
					});
				}
				if (body?.ok)
					return resolveAnswer(options.passthrough ? body : { ok: true });
				if (
					args[1] === "tiktok-business" &&
					body?.error?.code === "revoked_local_cleanup_failed"
				)
					return resolveAnswer({
						ok: false,
						code: "revoked_local_cleanup_failed",
					});
				const raw =
					body?.error?.message ||
					String(stderr).trim() ||
					error?.message ||
					"failed";
				const text = [stdin, ...(options.scrub ?? [])]
					.filter((secret) => typeof secret === "string" && secret !== "")
					.reduce((out, secret) => out.split(secret).join("[key]"), raw);
				const code = options.code ? body?.error?.code : undefined;
				resolveAnswer({
					ok: false,
					error: text.slice(0, 300),
					...(typeof code === "string" ? { code: code.slice(0, 40) } : {}),
				});
			},
		);
		if (stdin !== undefined) child.stdin.end(stdin);
	});
}

/**
 * Runs the bundled CLI's `export-folder-grant DIR` (the socket hands out a one-time grant for a folder the person just
 * picked). Resolves `{folder, grant}` (the daemon's canonical folder) or null when the daemon refused it.
 */
function runFolderGrantCli(cli, folder, execFile) {
	return new Promise((resolveAnswer) => {
		execFile(
			cli.bun,
			[cli.main, "export-folder-grant", folder, "--json"],
			{ cwd: cli.cwd, timeout: 45_000, env: cli.env },
			(_error, stdout) => {
				let body;
				try {
					body = JSON.parse(String(stdout).trim().split("\n").pop() || "{}");
				} catch {
					body = undefined;
				}
				resolveAnswer(
					body?.ok &&
						typeof body.folder === "string" &&
						typeof body.token === "string"
						? { folder: body.folder, grant: body.token }
						: null,
				);
			},
		);
	});
}

// Match the normalized skill name accepted by packages/core/skill-file.ts. Never pass options or paths.
function skillName(raw) {
	if (
		typeof raw !== "string" ||
		raw.length > 256 ||
		!/^[\p{L}\p{N}-]+$/u.test(raw)
	)
		return undefined;
	const name = raw.normalize("NFKC");
	return [...name].length <= 64 &&
		name === name.toLowerCase() &&
		/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(name)
		? name
		: undefined;
}

function skillFolder(folder, name) {
	if (
		typeof folder !== "string" ||
		!isAbsolute(folder) ||
		folder !== normalize(folder) ||
		basename(dirname(folder)) !== "skills" ||
		skillName(basename(folder)) !== name
	)
		return false;
	return (
		lstatSync(dirname(folder)).isDirectory() && lstatSync(folder).isDirectory()
	);
}

/** Only the main frame in the local window that opened skill settings may act. Recheck after a picker or lookup. */
function skillActionHandler({
	ownWindow,
	cliOf,
	execFile,
	showOpenDialog,
	showMessageBox,
	openPath,
}) {
	let busy = false;
	return async (event, action, rawName) => {
		const denied = { ok: false, error: "스킬 설정에서 다시 시도해 주세요." };
		const name = skillName(rawName);
		if (
			busy ||
			(action === "install"
				? rawName !== undefined
				: !["enable", "disable", "remove", "restore", "open"].includes(
						action,
					) || !name)
		)
			return denied;
		const win = ownWindow(event);
		const current = () => {
			if (!win || win.isDestroyed() || ownWindow(event) !== win) return false;
			const url = win.webContents.getURL();
			if (event.senderFrame?.url !== url) return false;
			const hash = new URL(url).hash;
			const query = hash.indexOf("?");
			return (
				hash === "#/settings/skills" ||
				(query >= 0 &&
					new URLSearchParams(hash.slice(query + 1)).get("settings") ===
						"skills")
			);
		};
		if (!current()) return denied;
		busy = true;
		try {
			const cli = cliOf();
			if (cli.error) return { ok: false, error: cli.error };
			let target = name;
			const flags = [];
			if (action === "install") {
				const choice = await showOpenDialog(win, {
					title: "스킬 폴더 선택",
					buttonLabel: "설치",
					properties: ["openDirectory"],
				});
				if (choice.canceled) return { ok: false, canceled: true };
				target = pickedFolder(choice);
				if (!target || !current()) return denied;
				// The web page can't select the folder, set the grant flag or answer this native prompt.
				const scripts = join(target, "scripts");
				const renderer = join(scripts, "renderer.js");
				if (
					lstatSync(target, { throwIfNoEntry: false })?.isDirectory() &&
					lstatSync(scripts, { throwIfNoEntry: false })?.isDirectory() &&
					lstatSync(renderer, { throwIfNoEntry: false })?.isFile()
				) {
					const { response } = await showMessageBox(win, {
						type: "question",
						message: "이 스킬의 3D 렌더러를 허용할까요?",
						detail: `${basename(target)} 폴더에 scripts/renderer.js가 있습니다. 허용하면 이 Mac에서 3D 작업을 요청할 때 격리된 창에서 실행합니다. 파일이 바뀌면 다시 허용해야 합니다. 신뢰하는 스킬만 허용하세요.`,
						buttons: ["일반 설치", "취소", "렌더러 허용 후 설치"],
						defaultId: 0,
						cancelId: 1,
					});
					if (!current()) return denied;
					if (response === 2) flags.push("--allow-renderer");
					else if (response !== 0) return { ok: false, canceled: true };
				}
			}
			// Folder repair must work even when SKILL.md or the file list cannot be read.
			const reply = await runCliJson(
				cli,
				["skills", action === "open" ? "directory" : action, target, ...flags],
				execFile,
			);
			if (!reply.ok) return reply;
			const installed = skillName(reply.name);
			if (!installed || (name && installed !== name)) return denied;
			if (action === "open") {
				if (!current() || !skillFolder(reply.path, name)) return denied;
				if (await openPath(reply.path))
					return { ok: false, error: "스킬 폴더를 열 수 없습니다." };
			}
			if (action === "remove" && typeof reply.archived_path === "string")
				return { ok: true, name, archived_path: reply.archived_path };
			return { ok: true, name: installed };
		} catch {
			return { ok: false, error: "스킬 작업을 완료할 수 없습니다." };
		} finally {
			busy = false;
		}
	};
}

/**
 * The outside agents as this app's own CLI sees them (#2591). The window's daemon can belong to another program folder (a
 * checkout), and it would tell which agents have that Fishcut. Resolves the CLI's `{ok: true, agents}` or `{ok: false, error}`.
 */
function runExternalAgentsCli(cli, execFile) {
	return runCliJson(cli, ["external-agents", "list"], execFile, undefined, {
		passthrough: true,
	});
}

/**
 * Runs the bundled CLI's `external-agents` for one agent (#2591): the CLI makes a link in that agent's skill folder or
 * removes the agent's links; `replace` takes the place of links to another Fishcut and of nothing else. The page names an
 * agent, never a path. Resolves the CLI's answer (`removed` names the links that went) or `{ok: false, error, code}`; the
 * page says the reason in its own words by the code.
 */
function runExternalAgentCli(cli, action, id, execFile) {
	const args = {
		connect: ["connect", id],
		replace: ["connect", id, "--replace"],
		disconnect: ["disconnect", id],
	};
	if (
		!Object.hasOwn(args, action) ||
		typeof id !== "string" ||
		!/^[a-z][a-z0-9-]{0,31}$/.test(id)
	)
		return Promise.resolve({ ok: false, error: "bad external agent" });
	return runCliJson(
		cli,
		["external-agents", ...args[action]],
		execFile,
		undefined,
		{ code: true, passthrough: true },
	);
}

/** Runs the bundled CLI's `publish disconnect ID` (the daemon ends the authorization and deletes the token). */
function runDisconnectCli(cli, channelId, execFile) {
	return runCliJson(cli, ["publish", "disconnect", channelId], execFile);
}

/** Only the two explicit Business grants may be revoked through this socket-only command. */
function runBusinessDisconnectCli(cli, mode, id, localOnly, execFile) {
	if (localOnly !== undefined && typeof localOnly !== "boolean")
		return Promise.resolve({
			ok: false,
			error: "bad business disconnect mode",
		});
	const args = ["publish", "tiktok-business", "disconnect"];
	if (mode === "accounts" && checkChannelId(id)) {
		args.push("accounts", id);
	} else if (mode === "discovery" && id === undefined) {
		args.push("discovery");
	} else {
		return Promise.resolve({ ok: false, error: "bad business connection" });
	}
	if (localOnly === true) args.push("--params", '{"local_only":true}');
	return runCliJson(cli, args, execFile);
}

/**
 * Runs the bundled CLI's `keys set|remove NAME`. The value goes to the child's stdin and nowhere else: the argument
 * list holds the CLI file, the sub command and the key NAME only. Resolves `{ok: true}` or `{ok: false, error}`; the
 * error is the CLI's own short message with the value scrubbed.
 */
function runKeyCli(cli, op, name, value, execFile) {
	return runCliJson(
		cli,
		["keys", op, name],
		execFile,
		op === "set" ? value : undefined,
	);
}

/**
 * Runs the bundled CLI's `agent providers register ID --params -` (the body, without `id`, on the child's stdin) or
 * `agent providers remove ID`. Nothing but the id is on the argument list. Resolves the CLI's JSON answer
 * (`{ok: true, providers, catalog}`) or `{ok: false, error}` with the key scrubbed out of the message.
 */
function runProviderCli(cli, op, id, body, execFile) {
	if (op === "remove")
		return runCliJson(
			cli,
			["agent", "providers", "remove", id],
			execFile,
			undefined,
			{
				passthrough: true,
			},
		);
	const { id: _id, ...rest } = body ?? {};
	const keys = [rest.api_key].filter((k) => typeof k === "string");
	return runCliJson(
		cli,
		["agent", "providers", "register", id, "--params", "-"],
		execFile,
		JSON.stringify(rest),
		{ passthrough: true, scrub: keys },
	);
}

/** A page-supplied text for a dialog: one line, no control characters, at most 120 characters. */
function dialogText(value) {
	const text = String(value)
		.replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
		.trim();
	return text.length > 120 ? `${text.slice(0, 120)}...` : text;
}

/**
 * The environment variable names Pi expands in a key (`parseConfigValueTemplate` of pi-coding-agent): `$NAME` and
 * `${NAME}` with a name of `[A-Za-z_][A-Za-z0-9_]*`; `$$` and `$!` are escapes and an unclosed or malformed `${...}`
 * stays text. No length limit on a name.
 */
function envNamesOfKey(key) {
	const names = [];
	let index = 0;
	while (index < key.length) {
		const at = key.indexOf("$", index);
		if (at < 0) break;
		const next = key[at + 1];
		if (next === "$" || next === "!") {
			index = at + 2;
		} else if (next === "{") {
			const end = key.indexOf("}", at + 2);
			if (end < 0) {
				index = at + 1;
				continue;
			}
			const name = key.slice(at + 2, end);
			if (/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name) && !names.includes(name))
				names.push(name);
			index = end + 1;
		} else {
			const match = key.slice(at + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/u);
			if (match) {
				if (!names.includes(match[0])) names.push(match[0]);
				index = at + 1 + match[0].length;
			} else {
				index = at + 1;
			}
		}
	}
	return names;
}

/**
 * What a provider save will do with the API key, for the confirmation dialog. Never carries the key's value:
 * `kind` is "clear" | "keep" | "command" | "env" | "literal", `names` the environment variable names of an `env` key.
 * Pi reads a key that starts with `!` as a shell command and expands `$NAME` and `${NAME}` (#2464).
 */
function providerKeyKind(body) {
	const key = body.api_key;
	if (typeof key !== "string" || key === "")
		return { kind: body.clear_api_key === true ? "clear" : "keep", names: [] };
	if (key.trim().startsWith("!")) return { kind: "command", names: [] };
	const names = envNamesOfKey(key);
	return names.length > 0
		? { kind: "env", names }
		: { kind: "literal", names: [] };
}

/** The longest `base_url` the daemon takes (apps/server/src/pi-provider-registry.ts `MAX_URL_LENGTH`). */
const MAX_BASE_URL_LENGTH = 2048;
/** The providers the daemon signs in to (pi-provider-connect.ts, compared by the test): a key takes that sign-in's place. */
const SIGN_IN_PROVIDERS = new Set([
	"openai",
	"github-copilot",
	"xai",
	"kimi-coding",
	"meta",
]);

/**
 * The address a provider save would send requests to: `{url}` (the parsed URL) or `{error}`. Only http(s) without a
 * user name or password, at most as long as the daemon takes. `undefined` means the address is not changed.
 */
function checkProviderBaseUrl(value) {
	if (value === undefined) return {};
	if (
		typeof value !== "string" ||
		value === "" ||
		value.length > MAX_BASE_URL_LENGTH
	)
		return { error: "bad base_url" };
	let url;
	try {
		url = new URL(value);
	} catch {
		return { error: "bad base_url" };
	}
	if (
		(url.protocol !== "http:" && url.protocol !== "https:") ||
		url.username !== "" ||
		url.password !== ""
	)
		return { error: "bad base_url" };
	return { url };
}

/** An address of this computer itself: a key sent there does not leave it. */
function onThisComputer(url) {
	return (
		url.hostname === "localhost" ||
		url.hostname === "[::1]" ||
		/^127(\.\d{1,3}){3}$/.test(url.hostname)
	);
}

/** The Claude Code of this computer in the list of providers (packages/core/protocol/agent.ts `CLAUDE_CODE`, #2826). */
const CLAUDE_CODE = "claude-code";

/** The confirmation dialog of a provider save (#2464): what will be stored, never the key's value. */
function providerSaveDialog(id, body) {
	if (id === CLAUDE_CODE)
		return {
			type: "question",
			message: "이 컴퓨터의 Claude Code를 연결할까요?",
			detail:
				"AI 작업실에서 Claude를 고르면 Claude Code가 그 대화의 일을 합니다. 로그인 정보는 읽거나 저장하지 않습니다.",
			buttons: ["연결", "취소"],
			defaultId: 1,
			cancelId: 1,
		};
	const { kind, names } = providerKeyKind(body);
	const { url } = checkProviderBaseUrl(body.base_url);
	const line = (label, value) => `${label}: ${value}`;
	const shown = names.slice(0, 5).map(dialogText).join(", ");
	// A clear without an address still sends a built-in provider's environment key to the address saved now, which an
	// earlier save may have changed, so a clear always says so (#2464).
	const keyLine = {
		clear: url
			? "API 키: 저장된 키를 지웁니다. 내장 공급자는 환경 변수의 키(있으면)를 아래 보낼 곳으로 보냅니다"
			: "API 키: 저장된 키를 지웁니다. 내장 공급자는 환경 변수의 키(있으면)를 지금 저장된 주소로 보냅니다",
		keep: url
			? "API 키: 바꾸지 않습니다. 저장된 키(내장 공급자는 환경 변수의 키)가 있으면 아래 보낼 곳으로 보냅니다"
			: "API 키: 바꾸지 않습니다",
		literal: "API 키: 값 그대로 저장합니다",
		command:
			"API 키: 셸 명령입니다. Pi가 키를 읽을 때마다 이 컴퓨터에서 이 명령을 실행합니다",
		env: `API 키: 환경 변수를 가리킵니다 (${shown}${names.length > 5 ? ` 외 ${names.length - 5}개` : ""}). Pi가 키를 읽을 때 그 환경 변수의 값을 공급자로 보냅니다`,
	}[kind];
	const warn =
		kind === "command" ||
		kind === "env" ||
		kind === "clear" ||
		(kind === "keep" && url && !onThisComputer(url));
	// the warning goes in the message line too, so no page-supplied text can push it out of sight
	const headline = {
		command: " 키가 셸 명령입니다.",
		env: " 키가 환경 변수를 가리킵니다.",
		clear: " 환경 변수의 키가 다른 주소로 갈 수 있습니다.",
		keep: " 저장된 키가 새 주소로 갈 수 있습니다.",
	}[kind];
	const models =
		body.discover_models === true
			? "서버에 물어 찾습니다"
			: Array.isArray(body.models)
				? `${body.models.length}개`
				: undefined;
	// the whole address, never cut: control characters out, lines of at most 100 characters
	const full = url ? url.href.replace(/[\p{Cc}\u2028\u2029]+/gu, "") : "";
	const rows = [];
	for (let i = 0; i < full.length; i += 100)
		rows.push(`  ${full.slice(i, i + 100)}`);
	return {
		type: warn ? "warning" : "question",
		message: `"${dialogText(id)}" 연결을 저장할까요?${warn && headline ? headline : ""}`,
		// the key line and the destination first; the full address, the only long part, last
		detail: [
			keyLine,
			...(SIGN_IN_PROVIDERS.has(id) && kind !== "keep"
				? ["구독으로 로그인했다면 이 Mac에서 그 로그인을 지웁니다"]
				: []),
			url ? line("보낼 곳", url.origin) : line("Base URL", "바꾸지 않음"),
			...(body.name ? [line("이름", dialogText(body.name))] : []),
			...(body.api ? [line("API", dialogText(body.api))] : []),
			...(models !== undefined ? [line("모델", models)] : []),
			...(url ? ["주소:", ...rows] : []),
		].join("\n"),
		buttons: ["저장", "취소"],
		defaultId: 1,
		cancelId: 1,
	};
}

/**
 * Only looks for a saved server's models again (#2590). Nothing the page sent is stored, and the key goes where it went
 * before, so there is nothing to ask the person.
 */
const looksAgain = (fields) =>
	fields.discover_models === true &&
	Object.keys(fields).every((key) => key === "id" || key === "discover_models");

/**
 * The page's provider save (#2464): validates, asks the person in a native dialog (a script in the page cannot press it),
 * then runs the bundled CLI. 취소 answers `{ok: false, error: "canceled"}` and runs nothing.
 */
function providerSaveHandler({ ownWindow, cliOf, execFile, showMessageBox }) {
	let asking = false;
	return async (event, body) => {
		const win = ownWindow(event);
		if (!win) return { ok: false, error: "not this app's window" };
		const fields = checkProviderBody(body);
		if (!fields) return { ok: false, error: "bad provider body" };
		const id = checkProviderId(fields.id);
		if (!id) return { ok: false, error: "bad provider id" };
		const cli = cliOf();
		if (cli.error) return { ok: false, error: cli.error };
		// connecting it stores no address and no key, so its dialog names none
		if (id === CLAUDE_CODE && Object.keys(fields).length > 1)
			return { ok: false, error: "bad provider body" };
		const address = checkProviderBaseUrl(fields.base_url);
		if (address.error) return { ok: false, error: address.error };
		if (looksAgain(fields))
			return runProviderCli(cli, "register", id, fields, execFile);
		// another window of the app asks at this moment
		if (asking)
			return {
				ok: false,
				error: "다른 창에서 저장할지 묻고 있습니다. 그 창에 먼저 답하세요.",
			};
		asking = true;
		try {
			const { response } = await showMessageBox(
				win,
				providerSaveDialog(id, fields),
			);
			if (response !== 0) return { ok: false, error: "canceled" };
			if (win.isDestroyed?.() || ownWindow(event) !== win)
				return { ok: false, error: "not this app's window" };
		} finally {
			asking = false;
		}
		return runProviderCli(cli, "register", id, fields, execFile);
	};
}

/** Only these two dialog purposes can cross the renderer boundary; arbitrary options never do. */
function folderDialogOptions(purpose = "project") {
	if (purpose === "model")
		return {
			title: "모델 폴더 선택",
			buttonLabel: "고르기",
			properties: ["openDirectory"],
		};
	if (purpose === "project")
		return {
			title: "프로젝트 폴더",
			buttonLabel: "고르기",
			properties: ["openDirectory", "createDirectory", "promptToCreate"],
		};
	return undefined;
}

/** The dialog's answer as the page receives it: one absolute folder or null. */
function pickedFolder(result) {
	if (!result || result.canceled) return null;
	const path = Array.isArray(result.filePaths)
		? result.filePaths[0]
		: undefined;
	return typeof path === "string" && isAbsolute(path) ? path : null;
}

module.exports = {
	CHANNELS,
	TERMINAL_MENU,
	THEME_PREFERENCES,
	appMenuTemplate,
	closeWindowAsking,
	closeWindowOrSettings,
	checkSettingsOpen,
	rememberSettingsOpen,
	LAST_WINDOW_CLOSE_DIALOG,
	checkKeyName,
	checkChannelId,
	checkProviderId,
	checkProviderBody,
	PROVIDER_BODY_LIMIT,
	checkKeyValue,
	checkShowFile,
	projectAssetFile,
	checkTheme,
	keyNames,
	windowChrome,
	folderDialogOptions,
	pickedFolder,
	runFolderGrantCli,
	skillActionHandler,
	runExternalAgentCli,
	runExternalAgentsCli,
	runDisconnectCli,
	runBusinessDisconnectCli,
	runKeyCli,
	runProviderCli,
	providerSaveHandler,
	providerSaveDialog,
	MAX_BASE_URL_LENGTH,
};
