// The checks main.cjs runs on the page's requests (bridge.cjs) and that preload.cjs asks on the same channels.
import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import addons from "../../../packages/core/addons/addons.json" with {
	type: "json",
};
import { CLAUDE_CODE } from "../../../packages/core/protocol/agent.ts";
import { SIGN_IN_PROVIDERS } from "../../server/src/pi-provider-connect.ts";

const bridge = require("../bridge.cjs") as {
	CHANNELS: Record<string, string>;
	checkShowFile(value: unknown): string | undefined;
	projectAssetFile(
		session: { fetch(url: string, options: RequestInit): Promise<Response> },
		origin: string,
		projectId: string,
		assetId: string,
	): Promise<string | undefined>;
	checkTheme(value: unknown): string | undefined;
	pickedFolder(result: unknown): string | null;
	runFolderGrantCli(
		cli: { bun: string; main: string; cwd: string; env: object },
		folder: string,
		execFile: unknown,
	): Promise<{ folder: string; grant: string } | null>;
	folderDialogOptions(
		purpose?: unknown,
	): { title: string; buttonLabel: string; properties: string[] } | undefined;
	checkKeyName(value: unknown, names: string[]): string | undefined;
	checkKeyValue(value: unknown): string | undefined;
	keyNames(root: string): string[];
	windowChrome(root: string): { x: number; y: number } | undefined;
	appMenuTemplate(
		appName: string,
		openSettings: () => void,
		closeWindow?: () => void,
		terminal?: { install: () => void; uninstall: () => void },
	): { label?: string; role?: string; submenu?: Record<string, unknown>[] }[];
	TERMINAL_MENU: { install: string; uninstall: string };
	closeWindowAsking(
		win: FakeWindow | null,
		openWindows: FakeWindow[],
		ask: (
			parent: FakeWindow,
			options: Record<string, unknown>,
		) => Promise<{ response: number }>,
	): Promise<boolean>;
	checkSettingsOpen(value: unknown): boolean | undefined;
	rememberSettingsOpen(
		settingsOpen: WeakSet<object>,
		win: object | undefined,
		value: unknown,
	): void;
	closeWindowOrSettings(
		win: FakeWindow | null,
		openWindows: FakeWindow[],
		ask: (
			parent: FakeWindow,
			options: Record<string, unknown>,
		) => Promise<{ response: number }>,
		settingsOpen: WeakSet<object>,
		closeSettings: (win: FakeWindow) => void,
	): Promise<boolean>;
	LAST_WINDOW_CLOSE_DIALOG: {
		buttons: string[];
		defaultId: number;
		cancelId: number;
		message: string;
	};
	checkChannelId(value: unknown): string | undefined;
	runBusinessDisconnectCli(
		cli: { bun: string; main: string; cwd: string; env: object },
		mode: unknown,
		channelId: unknown,
		localOnly: unknown,
		execFile: unknown,
	): Promise<{
		ok: boolean;
		error?: string;
		code?: "revoked_local_cleanup_failed";
	}>;
	runDisconnectCli(
		cli: { bun: string; main: string; cwd: string; env: object },
		id: string,
		execFile: unknown,
	): Promise<{ ok: boolean; error?: string }>;
	runExternalAgentCli(
		cli: { bun: string; main: string; cwd: string; env: object },
		action: unknown,
		id: unknown,
		execFile: unknown,
	): Promise<{ ok: boolean; error?: string; code?: string }>;
	runExternalAgentsCli(
		cli: { bun: string; main: string; cwd: string; env: object },
		execFile: unknown,
	): Promise<{ ok: boolean; agents?: unknown; error?: string }>;
	checkProviderId(value: unknown): string | undefined;
	checkProviderBody(value: unknown): Record<string, unknown> | undefined;
	PROVIDER_BODY_LIMIT: number;
	MAX_BASE_URL_LENGTH: number;
	providerSaveDialog(
		id: string,
		body: Record<string, unknown>,
	): {
		type: string;
		message: string;
		detail: string;
		buttons: string[];
		defaultId: number;
		cancelId: number;
	};
	providerSaveHandler(deps: {
		ownWindow: (event: unknown) => object | undefined;
		cliOf: () => object;
		execFile: unknown;
		showMessageBox: (
			win: object,
			options: Record<string, unknown>,
		) => Promise<{ response: number }>;
	}): (event: unknown, body: unknown) => Promise<Record<string, unknown>>;
	runProviderCli(
		cli: { bun: string; main: string; cwd: string; env: object },
		op: "register" | "remove",
		id: string,
		body: Record<string, unknown> | undefined,
		execFile: unknown,
	): Promise<Record<string, unknown>>;
	runKeyCli(
		cli: { bun: string; main: string; cwd: string; env: object },
		op: "set" | "remove",
		name: string,
		value: string,
		execFile: unknown,
	): Promise<{ ok: boolean; error?: string }>;
};

type FakeWindow = {
	closed: boolean;
	isDestroyed(): boolean;
	close(): void;
};
function fakeWindow(): FakeWindow {
	const win = {
		closed: false,
		isDestroyed: () => win.closed,
		close: () => {
			win.closed = true;
		},
	};
	return win;
}

const dir = mkdtempSync(join(tmpdir(), "fishcutbridge."));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The page a preload runs in: its <html> style and the window's listeners, enough to see the zoom mark (#2166). */
function pageGlobals() {
	const style = new Map<string, string>();
	const listeners = new Map<string, () => void>();
	return {
		style,
		listeners,
		globals: {
			document: {
				documentElement: {
					style: {
						setProperty: (name: string, value: string) =>
							style.set(name, value),
					},
				},
			},
			window: {
				addEventListener: (type: string, listener: () => void) =>
					listeners.set(type, listener),
			},
		},
	};
}

describe("desktop bridge checks", () => {
	test("pick-export-folder asks the socket (bundled CLI) for a one-time grant for the picked folder (#1164)", async () => {
		const cli = { bun: "/bun", main: "/cli.ts", cwd: "/repo", env: {} };
		const calls: string[][] = [];
		const answering =
			(stdout: string) =>
			(
				_file: string,
				args: string[],
				_o: unknown,
				done: (e: unknown, out: string, err: string) => void,
			) => {
				calls.push(args);
				done(null, stdout, "");
			};
		expect(
			await bridge.runFolderGrantCli(
				cli,
				"/home/me/Movies",
				answering('{"ok":true,"folder":"/home/me/Movies","token":"ab12"}'),
			),
		).toEqual({ folder: "/home/me/Movies", grant: "ab12" });
		expect(calls[0]).toEqual([
			"/cli.ts",
			"export-folder-grant",
			"/home/me/Movies",
			"--json",
		]);
		for (const refused of [
			'{"ok":false,"error":{"code":"folder_unusable"}}',
			"not json",
			'{"ok":true,"folder":"/x"}',
		])
			expect(
				await bridge.runFolderGrantCli(cli, "/x", answering(refused)),
			).toBeNull();
	});

	test("Finder resolves registered media through the window session and accepts its source format", async () => {
		const origin = "http://127.0.0.1:8000";
		const paths = new Map<string, string>();
		const requests: string[] = [];
		const session = {
			async fetch(url: string, options: RequestInit) {
				expect(options.credentials).toBe("include");
				expect(options.redirect).toBe("error");
				requests.push(url);
				const path = paths.get(url);
				return path
					? Response.json({ ok: true, path })
					: new Response(null, { status: 404 });
			},
		};
		for (const ext of ["mp3", "webm", "flac"]) {
			const path = join(dir, `source.${ext}`);
			const asset = `asset:${ext}`;
			const url = `${origin}/api/projects/project/media/asset%3A${ext}/path`;
			paths.set(url, path);
			writeFileSync(path, "source");
			expect(
				await bridge.projectAssetFile(session, origin, "project", asset),
			).toBe(path);
			expect(requests.at(-1)).toBe(url);
			expect(bridge.checkShowFile(path)).toBeUndefined();
		}
		expect(
			await bridge.projectAssetFile(session, origin, "project", "missing"),
		).toBeUndefined();
		paths.set(`${origin}/api/projects/project/media/folder/path`, dir);
		expect(
			await bridge.projectAssetFile(session, origin, "project", "folder"),
		).toBeUndefined();
		const previous = requests.length;
		for (const id of ["", "../other", dir, "x?y", "."]) {
			expect(
				await bridge.projectAssetFile(session, origin, id, "asset"),
			).toBeUndefined();
			expect(
				await bridge.projectAssetFile(session, origin, "project", id),
			).toBeUndefined();
		}
		expect(requests).toHaveLength(previous);
	});

	test("show-file takes a project's document.json and nothing else beside what an export writes (#1733)", () => {
		const project = join(dir, "project");
		mkdirSync(project);
		const doc = join(project, "document.json");
		writeFileSync(doc, "{}");
		// an existing regular file named exactly document.json: accepted
		expect(bridge.checkShowFile(doc)).toBe(doc);
		expect(bridge.checkShowFile(join(project, ".", "document.json"))).toBe(doc);
		// another .json, the project folder itself, a missing path, a different case and a relative name are refused
		writeFileSync(join(project, "notes.json"), "{}");
		writeFileSync(join(project, "Document.json"), "{}");
		// a directory named document.json
		mkdirSync(join(dir, "other"));
		mkdirSync(join(dir, "other", "document.json"));
		// a symlink named document.json, to a real document and to nothing
		mkdirSync(join(dir, "linked"));
		symlinkSync(doc, join(dir, "linked", "document.json"));
		mkdirSync(join(dir, "dangling"));
		symlinkSync(join(dir, "gone.json"), join(dir, "dangling", "document.json"));
		// a document.json that is only a part of another name
		writeFileSync(join(project, "document.json.bak"), "{}");
		for (const bad of [
			join(project, "notes.json"),
			join(project, "Document.json"),
			join(project, "document.json.bak"),
			project,
			join(dir, "gone", "document.json"),
			join(dir, "other", "document.json"),
			join(dir, "linked", "document.json"),
			join(dir, "dangling", "document.json"),
			"document.json",
			`${doc}\0`,
		])
			expect(bridge.checkShowFile(bad)).toBeUndefined();
	});

	// 7a2c0a3df, 5af2f84bf: the desktop bridge returns the exact regular document or
	// exported media a person picked, for project paths with spaces and non-ASCII names.
	test("generated picker and reveal paths preserve the same authorized files", () => {
		for (const name of ["작업 1", "second cut", "nested/cut"]) {
			const project = join(dir, name);
			mkdirSync(project, { recursive: true });
			expect(
				bridge.pickedFolder({ canceled: false, filePaths: [project] }),
			).toBe(project);
			for (const file of [
				"document.json",
				"take.mp4",
				"take.mov",
				"music.wav",
				"mix.m4a",
			]) {
				const path = join(project, file);
				writeFileSync(path, "synthetic");
				expect(bridge.checkShowFile(path)).toBe(path);
			}
		}
	});
	test("show-file takes only an existing absolute file an export writes (.mp4, .mov, .m4a, .wav)", () => {
		const mp4 = join(dir, "out.mp4");
		writeFileSync(mp4, "x");
		for (const ext of [".mov", ".m4a", ".wav"]) {
			const file = join(dir, `out${ext}`);
			writeFileSync(file, "x");
			expect(bridge.checkShowFile(file)).toBe(file);
		}
		mkdirSync(join(dir, "folder.mp4"));
		writeFileSync(join(dir, "run.sh"), "x");
		expect(bridge.checkShowFile(mp4)).toBe(mp4);
		expect(bridge.checkShowFile(join(dir, "a", "..", "out.mp4"))).toBe(mp4);
		for (const bad of [
			"out.mp4",
			join(dir, "missing.mp4"),
			join(dir, "folder.mp4"),
			join(dir, "run.sh"),
			`${mp4}\0`,
			"",
			42,
			undefined,
		])
			expect(bridge.checkShowFile(bad)).toBeUndefined();
	});

	test("pick-folder answers one absolute folder or null", () => {
		expect(bridge.pickedFolder({ canceled: false, filePaths: [dir] })).toBe(
			dir,
		);
		expect(bridge.pickedFolder({ canceled: true, filePaths: [dir] })).toBe(
			null,
		);
		expect(bridge.pickedFolder({ canceled: false, filePaths: [] })).toBe(null);
		expect(bridge.pickedFolder({ canceled: false, filePaths: ["rel/x"] })).toBe(
			null,
		);
		expect(bridge.pickedFolder(undefined)).toBe(null);
	});

	test("folder purpose defaults to project; model only opens existing directories", () => {
		expect(bridge.folderDialogOptions()).toEqual(
			bridge.folderDialogOptions("project"),
		);
		expect(bridge.folderDialogOptions()?.properties).toEqual([
			"openDirectory",
			"createDirectory",
			"promptToCreate",
		]);
		expect(bridge.folderDialogOptions("model")).toEqual({
			title: "모델 폴더 선택",
			buttonLabel: "고르기",
			properties: ["openDirectory"],
		});
		for (const invalid of [null, "file", {}, ["openFile"], true])
			expect(bridge.folderDialogOptions(invalid)).toBeUndefined();
	});
	test("the preload marks the page's zoom as --win-zoom and again when the zoom changes (#2166)", () => {
		const page = pageGlobals();
		let zoom = 0.9;
		runInNewContext(
			readFileSync(join(import.meta.dir, "../preload.cjs"), "utf8"),
			{
				process: { platform: "darwin" },
				...page.globals,
				require: () => ({
					contextBridge: { exposeInMainWorld: () => {} },
					webFrame: { getZoomFactor: () => zoom },
					ipcRenderer: {},
				}),
			},
		);
		expect(page.style.get("--win-zoom")).toBe("0.9");
		zoom = 1.5;
		page.listeners.get("resize")?.();
		expect(page.style.get("--win-zoom")).toBe("1.5");
	});

	test("preload forwards allowlisted folder purpose and preserves cancellation", async () => {
		let api:
			| {
					pickFolder(purpose?: unknown): Promise<string | null>;
					skillAction(action: unknown, name?: unknown): Promise<unknown>;
			  }
			| undefined;
		const calls: unknown[][] = [];
		runInNewContext(
			readFileSync(join(import.meta.dir, "../preload.cjs"), "utf8"),
			{
				process: { platform: "darwin" },
				...pageGlobals().globals,
				require: (name: string) => {
					if (name !== "electron") throw new Error("unexpected import");
					return {
						contextBridge: {
							exposeInMainWorld: (_name: string, value: typeof api) => {
								api = value;
							},
						},
						webFrame: { getZoomFactor: () => 1 },
						ipcRenderer: {
							invoke: async (...args: unknown[]) => {
								calls.push(args);
								return null;
							},
						},
					};
				},
			},
		);
		if (!api) throw new Error("preload did not expose bridge");
		expect(await api.pickFolder()).toBeNull();
		expect(await api.pickFolder("model")).toBeNull();
		expect(await api.pickFolder({ properties: ["openFile"] })).toBeNull();
		expect(await api.skillAction("install", "/renderer/path")).toMatchObject({
			ok: false,
		});
		expect(await api.skillAction("run", "demo")).toMatchObject({ ok: false });
		await api.skillAction("install");
		await api.skillAction("open", "demo");
		await api.skillAction("restore", "letterbox");
		expect(calls).toEqual([
			["fishcut:pick-folder", "project"],
			["fishcut:pick-folder", "model"],
			["fishcut:skill-action", "install", undefined],
			["fishcut:skill-action", "open", "demo"],
			["fishcut:skill-action", "restore", "letterbox"],
		]);
	});

	test("preload passes the second an editor opens at, and the one a reopen brings (#2865)", async () => {
		type Api = {
			openEditor(id: unknown, atSeconds?: unknown): Promise<unknown>;
			onReopenEditor(listener: (atSeconds?: unknown) => void): () => void;
		};
		let api: Api | undefined;
		const calls: unknown[][] = [];
		let reopen: ((event: object, atSeconds?: unknown) => void) | undefined;
		runInNewContext(
			readFileSync(join(import.meta.dir, "../preload.cjs"), "utf8"),
			{
				process: { platform: "darwin" },
				...pageGlobals().globals,
				require: (name: string) => {
					if (name !== "electron") throw new Error("unexpected import");
					return {
						contextBridge: {
							exposeInMainWorld: (_name: string, value: Api) => {
								api = value;
							},
						},
						webFrame: { getZoomFactor: () => 1 },
						ipcRenderer: {
							invoke: async (...args: unknown[]) => {
								calls.push(args);
								return true;
							},
							on: (_channel: string, handler: typeof reopen) => {
								reopen = handler;
							},
							removeListener: () => {},
						},
					};
				},
			},
		);
		if (!api) throw new Error("preload did not expose bridge");
		await api.openEditor("A", 49.5);
		await api.openEditor("A", 0);
		// without a time, and with one that is no number, the message is what it was before
		await api.openEditor("A");
		await api.openEditor("A", "5");
		expect(calls).toEqual([
			["fishcut:open-editor", "A", 49.5],
			["fishcut:open-editor", "A", 0],
			["fishcut:open-editor", "A"],
			["fishcut:open-editor", "A"],
		]);
		const heard: unknown[] = [];
		api.onReopenEditor((atSeconds) => heard.push(atSeconds));
		reopen?.({}, 12);
		reopen?.({});
		reopen?.({}, "12");
		expect(heard).toEqual([12, undefined, undefined]);
	});

	test("theme takes the three preferences only", () => {
		expect(bridge.checkTheme("dark")).toBe("dark");
		expect(bridge.checkTheme("blue")).toBeUndefined();
	});

	test("the preload asks on the channels main listens to", () => {
		const preload = readFileSync(
			join(import.meta.dir, "../preload.cjs"),
			"utf8",
		);
		const main = readFileSync(join(import.meta.dir, "../main.cjs"), "utf8");
		for (const channel of Object.values(bridge.CHANNELS))
			expect(preload).toContain(`"${channel}"`);
		for (const key of Object.keys(bridge.CHANNELS))
			expect(main).toContain(`CHANNELS.${key}`);
		// the page gets functions, never Electron or Node objects
		expect(preload).not.toMatch(/exposeInMainWorld\([^)]*ipcRenderer\s*[,)]/);
	});

	test("the app menu has 설정… (Cmd+,) in the app menu and keeps the standard Edit menu (#1126)", () => {
		let opened = 0;
		const menu = bridge.appMenuTemplate("fishcut", () => {
			opened += 1;
		});
		const appMenu = menu[0]?.submenu ?? [];
		const item = appMenu.find((m) => m.label === "설정…");
		expect(item?.accelerator).toBe("CmdOrCtrl+,");
		(item?.click as (() => void) | undefined)?.();
		expect(opened).toBe(1);
		// copy and paste in the page's fields need the Edit menu's roles on macOS
		expect(menu.map((m) => m.role)).toContain("editMenu");
		expect(appMenu.map((m) => m.role)).toContain("quit");
		// the page listens for the menu on the channel main sends
		const preload = readFileSync(
			join(import.meta.dir, "../preload.cjs"),
			"utf8",
		);
		expect(preload).toContain("onOpenSettings");
	});

	test("the app menu offers the terminal command's install and removal only when main passes them (#2239)", () => {
		const labels = (menu: ReturnType<typeof bridge.appMenuTemplate>) =>
			(menu[0]?.submenu ?? []).map((m) => m.label);
		// the unpacked run has no launcher: no items, the menu is as before
		const without = bridge.appMenuTemplate("fishcut", () => {});
		expect(labels(without)).not.toContain(bridge.TERMINAL_MENU.install);
		expect(labels(without)).not.toContain(bridge.TERMINAL_MENU.uninstall);
		const calls: string[] = [];
		const menu = bridge.appMenuTemplate(
			"fishcut",
			() => {},
			() => {},
			{
				install: () => calls.push("install"),
				uninstall: () => calls.push("uninstall"),
			},
		);
		const items = menu[0]?.submenu ?? [];
		const names = labels(menu);
		// right after 설정…, and its own group: separators on both sides
		const at = names.indexOf("설정…");
		expect(names.slice(at + 2, at + 4)).toEqual([
			bridge.TERMINAL_MENU.install,
			bridge.TERMINAL_MENU.uninstall,
		]);
		// the daemon's install hints name this menu item (packages/core/addons/addons.json, #2278)
		expect(addons.terminal_menu_install).toBe(bridge.TERMINAL_MENU.install);
		expect(items[at + 1]?.type).toBe("separator");
		expect(items[at + 4]?.type).toBe("separator");
		(items[at + 2]?.click as (() => void) | undefined)?.();
		(items[at + 3]?.click as (() => void) | undefined)?.();
		expect(calls).toEqual(["install", "uninstall"]);
		// the existing items and Cmd+, are untouched
		expect(items.find((m) => m.label === "설정…")?.accelerator).toBe(
			"CmdOrCtrl+,",
		);
		expect(items.map((m) => m.role)).toContain("quit");
	});

	test("Cmd+W in the File menu goes through the app's close, not the Close Window role (#2105)", () => {
		let closes = 0;
		const menu = bridge.appMenuTemplate(
			"fishcut",
			() => {},
			() => {
				closes += 1;
			},
		);
		const file = menu.find((m) => m.role === "fileMenu");
		const item = file?.submenu?.find((m) => m.accelerator === "CmdOrCtrl+W");
		expect(item?.role).toBeUndefined();
		(item?.click as (() => void) | undefined)?.();
		expect(closes).toBe(1);
		const accelerators = menu.flatMap((m) =>
			(m.submenu ?? []).map((i) => i.accelerator),
		);
		expect(accelerators.filter((a) => a === "CmdOrCtrl+W")).toHaveLength(1);
	});

	test("Cmd+W on the last window asks and closes only on 닫기; with other windows open it closes at once (#2105)", async () => {
		const asked: FakeWindow[] = [];
		const answer =
			(response: number) =>
			async (parent: FakeWindow, options: Record<string, unknown>) => {
				asked.push(parent);
				expect(options).toBe(bridge.LAST_WINDOW_CLOSE_DIALOG);
				return { response };
			};
		const { buttons, defaultId, cancelId } = bridge.LAST_WINDOW_CLOSE_DIALOG;
		expect(buttons[defaultId]).toBe("닫기");
		expect(buttons[cancelId]).toBe("취소");

		const dashboard = fakeWindow();
		expect(
			await bridge.closeWindowAsking(dashboard, [dashboard], answer(cancelId)),
		).toBe(false);
		expect(dashboard.closed).toBe(false);
		expect(asked).toEqual([dashboard]);

		expect(
			await bridge.closeWindowAsking(dashboard, [dashboard], answer(defaultId)),
		).toBe(true);
		expect(dashboard.closed).toBe(true);

		// an editor window stays open: closing the dashboard does not quit, so nothing is asked
		asked.length = 0;
		const home = fakeWindow();
		const editor = fakeWindow();
		expect(
			await bridge.closeWindowAsking(home, [home, editor], answer(cancelId)),
		).toBe(true);
		expect(home.closed).toBe(true);
		expect(asked).toEqual([]);
		// a window destroyed elsewhere does not count as open
		expect(
			await bridge.closeWindowAsking(editor, [home, editor], answer(cancelId)),
		).toBe(false);
		expect(editor.closed).toBe(false);
		expect(asked).toEqual([editor]);
		// no focused window: nothing to close
		expect(await bridge.closeWindowAsking(null, [], answer(defaultId))).toBe(
			false,
		);
	});

	test("the page reports its settings screen as a boolean and nothing else counts (#2110)", () => {
		expect(bridge.checkSettingsOpen(true)).toBe(true);
		expect(bridge.checkSettingsOpen(false)).toBe(false);
		for (const bad of ["true", 1, 0, null, undefined, {}, []])
			expect(bridge.checkSettingsOpen(bad)).toBeUndefined();

		const open = new WeakSet<object>();
		const win = fakeWindow();
		bridge.rememberSettingsOpen(open, win, true);
		expect(open.has(win)).toBe(true);
		// a report that is not a boolean changes nothing, and a message from a window that is not this app's (no window) is dropped
		bridge.rememberSettingsOpen(open, win, "false");
		expect(open.has(win)).toBe(true);
		const stranger = fakeWindow();
		bridge.rememberSettingsOpen(open, undefined, true);
		bridge.rememberSettingsOpen(open, stranger, 1);
		expect(open.has(stranger)).toBe(false);
		bridge.rememberSettingsOpen(open, win, false);
		expect(open.has(win)).toBe(false);
	});

	test("Cmd+W with the settings screen open closes the screen and leaves the window, never asking to quit (#2110)", async () => {
		const asked: FakeWindow[] = [];
		const ask = async (parent: FakeWindow) => {
			asked.push(parent);
			return { response: 0 };
		};
		const closedScreens: FakeWindow[] = [];
		const closeSettings = (win: FakeWindow) => closedScreens.push(win);
		const open = new WeakSet<object>();

		// the last window with its settings screen open: the screen closes, no question, no close
		const only = fakeWindow();
		bridge.rememberSettingsOpen(open, only, true);
		expect(
			await bridge.closeWindowOrSettings(
				only,
				[only],
				ask,
				open,
				closeSettings,
			),
		).toBe(false);
		expect(only.closed).toBe(false);
		expect(closedScreens).toEqual([only]);
		expect(asked).toEqual([]);

		// the page reported the screen closed: back to #2105's behavior (the last window asks, 닫기 closes it)
		bridge.rememberSettingsOpen(open, only, false);
		expect(
			await bridge.closeWindowOrSettings(
				only,
				[only],
				ask,
				open,
				closeSettings,
			),
		).toBe(true);
		expect(only.closed).toBe(true);
		expect(asked).toEqual([only]);
		expect(closedScreens).toEqual([only]);

		// the flag belongs to one window: another window without the screen still closes
		const editor = fakeWindow();
		const home = fakeWindow();
		bridge.rememberSettingsOpen(open, home, true);
		expect(
			await bridge.closeWindowOrSettings(
				editor,
				[editor, home],
				ask,
				open,
				closeSettings,
			),
		).toBe(true);
		expect(editor.closed).toBe(true);
		expect(home.closed).toBe(false);
		expect(closedScreens).toEqual([only]);
		// no focused window: nothing to do
		expect(
			await bridge.closeWindowOrSettings(null, [], ask, open, closeSettings),
		).toBe(false);
	});

	test("the preload reports the settings screen as a boolean and hands the close request to the page (#2110)", () => {
		type Api = {
			setSettingsOpen(open: unknown): void;
			onCloseSettings(listener: unknown): () => void;
		};
		let api: Api | undefined;
		const sent: unknown[][] = [];
		const listeners = new Map<string, () => void>();
		const removed: string[] = [];
		const closeChannel = String(bridge.CHANNELS.closeSettings);
		runInNewContext(
			readFileSync(join(import.meta.dir, "../preload.cjs"), "utf8"),
			{
				process: { platform: "darwin" },
				...pageGlobals().globals,
				require: (name: string) => {
					if (name !== "electron") throw new Error("unexpected import");
					return {
						contextBridge: {
							exposeInMainWorld: (_name: string, value: Api) => {
								api = value;
							},
						},
						webFrame: { getZoomFactor: () => 1 },
						ipcRenderer: {
							send: (...args: unknown[]) => sent.push(args),
							on: (channel: string, handler: () => void) =>
								listeners.set(channel, handler),
							removeListener: (channel: string) => removed.push(channel),
						},
					};
				},
			},
		);
		if (!api) throw new Error("preload did not expose bridge");
		api.setSettingsOpen(true);
		api.setSettingsOpen(false);
		for (const bad of ["true", 1, null, undefined, {}])
			api.setSettingsOpen(bad);
		expect(sent).toEqual([
			[bridge.CHANNELS.settingsOpen, true],
			[bridge.CHANNELS.settingsOpen, false],
		]);
		let closes = 0;
		const stop = api.onCloseSettings(() => {
			closes += 1;
		});
		listeners.get(closeChannel)?.();
		expect(closes).toBe(1);
		stop();
		expect(removed).toEqual([closeChannel]);
		// a listener that is not a function registers nothing
		expect(typeof api.onCloseSettings("nope")).toBe("function");
		expect(listeners.size).toBe(1);
	});

	test("key names come from api-keys.json and nothing else is taken", () => {
		const names = bridge.keyNames(join(import.meta.dir, "../../.."));
		expect(names).toContain("OPENROUTER_API_KEY");
		expect(bridge.checkKeyName("GIPHY_API_KEY", names)).toBe("GIPHY_API_KEY");
		for (const bad of ["NOT_A_KEY", "", "giphy_api_key", "../x", 42, undefined])
			expect(bridge.checkKeyName(bad, names)).toBeUndefined();
		expect(bridge.keyNames(join(dir, "nowhere"))).toEqual([]);
	});

	test("the window buttons' place is read from packages/core/window-chrome.json under a program folder (#2166)", () => {
		const root = join(import.meta.dir, "../../..");
		const chrome = JSON.parse(
			readFileSync(join(root, "packages/core/window-chrome.json"), "utf8"),
		);
		// the file's own numbers, the same ones the page's head size comes from
		expect(bridge.windowChrome(root)).toEqual({
			x: chrome.lights.x,
			y: chrome.lights.y,
		});
		// a folder without the file, or a file that is not whole numbers: macOS keeps its own place for the buttons
		expect(bridge.windowChrome(join(dir, "nowhere"))).toBeUndefined();
		expect(bridge.windowChrome(undefined as unknown as string)).toBeUndefined();
		mkdirSync(join(dir, "chrome/packages/core"), { recursive: true });
		writeFileSync(
			join(dir, "chrome/packages/core/window-chrome.json"),
			JSON.stringify({ lights: { x: 20.5, y: "19" } }),
		);
		expect(bridge.windowChrome(join(dir, "chrome"))).toBeUndefined();
	});

	test("a key value is plain visible text", () => {
		expect(bridge.checkKeyValue("sk-abc_123.XYZ")).toBe("sk-abc_123.XYZ");
		for (const bad of [
			"",
			"a b",
			'a"b',
			"a'b",
			"a\\b",
			"é",
			"x".repeat(513),
			5,
		])
			expect(bridge.checkKeyValue(bad)).toBeUndefined();
	});

	test("the CLI runs with the value on stdin only, never in the argument list", async () => {
		const secret = "sk-FAKE-bridge-0001";
		const seen: { file: string; args: string[]; stdin: string[] }[] = [];
		const execFile = (
			file: string,
			args: string[],
			_options: object,
			done: (e: Error | null, out: string, err: string) => void,
		) => {
			const record = { file, args, stdin: [] as string[] };
			seen.push(record);
			setTimeout(() => done(null, '{"ok":true}', ""), 0);
			return { stdin: { end: (v: string) => record.stdin.push(v) } };
		};
		const cli = {
			bun: "/bin/bun",
			main: "/p/apps/cli/main.ts",
			cwd: "/p",
			env: {},
		};
		expect(
			await bridge.runKeyCli(cli, "set", "GIPHY_API_KEY", secret, execFile),
		).toEqual({ ok: true });
		expect(
			await bridge.runKeyCli(cli, "remove", "GIPHY_API_KEY", "", execFile),
		).toEqual({ ok: true });
		expect(seen[0]?.args).toEqual([
			"/p/apps/cli/main.ts",
			"keys",
			"set",
			"GIPHY_API_KEY",
			"--json",
		]);
		expect(seen[0]?.stdin).toEqual([secret]);
		expect(seen[1]?.args).toContain("remove");
		for (const call of seen)
			expect([call.file, ...call.args].join(" ")).not.toContain(secret);
	});

	test("a CLI failure comes back as a short message with the value scrubbed", async () => {
		const secret = "sk-FAKE-bridge-0002";
		const execFile = (
			_f: string,
			_a: string[],
			_o: object,
			done: (e: Error | null, out: string, err: string) => void,
		) => {
			setTimeout(() => done(new Error("x"), "", `bad ${secret} here`), 0);
			return { stdin: { end: () => {} } };
		};
		const cli = { bun: "b", main: "m", cwd: "/", env: {} };
		const answer = await bridge.runKeyCli(
			cli,
			"set",
			"GIPHY_API_KEY",
			secret,
			execFile,
		);
		expect(answer.ok).toBe(false);
		expect(answer.error).not.toContain(secret);
		expect(answer.error).toContain("[key]");
	});

	test("a provider id follows the daemon's rule and a provider body is a plain JSON object under 128 KiB (#2464)", () => {
		for (const good of ["gateway", "openrouter-local", "a1", "my_provider-2"])
			expect(bridge.checkProviderId(good)).toBe(good);
		for (const bad of [
			"",
			"a",
			"Gateway",
			"-flag",
			"--params",
			"1abc",
			"a b",
			"../x",
			"x".repeat(65),
			42,
			undefined,
			null,
		])
			expect(bridge.checkProviderId(bad)).toBeUndefined();
		const body = { id: "gateway", base_url: "http://127.0.0.1:9/a" };
		expect(bridge.checkProviderBody(body)).toEqual(body);
		for (const bad of [
			"text",
			42,
			null,
			undefined,
			[],
			[{ id: "gateway" }],
			new Date(),
			new Map(),
			// a body that cannot be written as JSON
			{ id: "gateway", n: 1n },
			{ id: "gateway", pad: "x".repeat(bridge.PROVIDER_BODY_LIMIT) },
		])
			expect(bridge.checkProviderBody(bad)).toBeUndefined();
		const circular: Record<string, unknown> = { id: "gateway" };
		circular.self = circular;
		expect(bridge.checkProviderBody(circular)).toBeUndefined();
		expect(
			bridge.checkProviderBody({
				id: "gateway",
				pad: "x".repeat(bridge.PROVIDER_BODY_LIMIT - 100),
			}),
		).toBeDefined();
	});

	test("a provider change runs the CLI's own commands: the body on stdin, only the id on the argument list, the CLI's JSON back", async () => {
		const secret = "sk-provider-CANARY-0001";
		const answer = {
			ok: true,
			providers: [{ id: "gateway", configured: true, models: [] }],
			catalog: { default_model: null, models: [] },
		};
		const seen: { file: string; args: string[]; stdin: string[] }[] = [];
		const execFile = (
			file: string,
			args: string[],
			_options: object,
			done: (e: Error | null, out: string, err: string) => void,
		) => {
			const record = { file, args, stdin: [] as string[] };
			seen.push(record);
			setTimeout(() => done(null, `${JSON.stringify(answer)}\n`, ""), 0);
			return { stdin: { end: (v: string) => record.stdin.push(v) } };
		};
		const cli = {
			bun: "/bin/bun",
			main: "/p/apps/cli/main.ts",
			cwd: "/p",
			env: {},
		};
		const body = {
			id: "gateway",
			base_url: "http://127.0.0.1:9/a",
			api_key: secret,
		};
		expect(
			await bridge.runProviderCli(cli, "register", "gateway", body, execFile),
		).toEqual(answer);
		expect(
			await bridge.runProviderCli(
				cli,
				"remove",
				"gateway",
				undefined,
				execFile,
			),
		).toEqual(answer);
		expect(seen[0]?.args).toEqual([
			"/p/apps/cli/main.ts",
			"agent",
			"providers",
			"register",
			"gateway",
			"--params",
			"-",
			"--json",
		]);
		// the id is the CLI's argument, the rest of the object is the value on stdin
		expect(JSON.parse(seen[0]?.stdin[0] ?? "{}")).toEqual({
			base_url: "http://127.0.0.1:9/a",
			api_key: secret,
		});
		expect(seen[1]?.args).toEqual([
			"/p/apps/cli/main.ts",
			"agent",
			"providers",
			"remove",
			"gateway",
			"--json",
		]);
		expect(seen[1]?.stdin).toEqual([]);
		for (const call of seen)
			expect([call.file, ...call.args].join(" ")).not.toContain(secret);
	});

	test("the provider save dialog names what is stored, labels the key's kind and never holds the key value", () => {
		const base = { id: "gateway", base_url: "http://127.0.0.1:9/a" };
		const secrets = [
			"sk-dialog-literal-CANARY-0001",
			"!op read op://vault/item",
			"   !touch /tmp/fake-marker-0003",
			"pre-$FAKE_DIALOG_VAR-post",
			["$", "{FAKE_BRACED} and $OTHER_ONE"].join(""),
			"my secret with spaces 0006",
		];
		for (const api_key of secrets) {
			const d = bridge.providerSaveDialog("gateway", { ...base, api_key });
			const text = `${d.message}\n${d.detail}`;
			expect(text).not.toContain(api_key);
			expect(text).not.toContain(api_key.trim());
			expect(text).toContain("gateway");
			expect(text).toContain("http://127.0.0.1:9/a");
			expect(d.buttons).toEqual(["저장", "취소"]);
			expect(d.cancelId).toBe(1);
		}
		const dialog = (api_key: unknown, extra = {}) =>
			bridge.providerSaveDialog("gateway", { ...base, api_key, ...extra });
		const literal = dialog(secrets[0]);
		expect(literal.type).toBe("question");
		// every save from the page defaults to 취소
		expect(literal.defaultId).toBe(1);
		expect(literal.detail).toContain("값 그대로");
		for (const command of [secrets[1], secrets[2]]) {
			const d = dialog(command);
			expect(d.type).toBe("warning");
			expect(d.defaultId).toBe(1);
			expect(d.detail).toContain("셸 명령");
			expect(d.detail).toContain("이 컴퓨터에서");
		}
		const env = dialog(secrets[4]);
		expect(env.type).toBe("warning");
		expect(env.defaultId).toBe(1);
		expect(env.detail).toContain("환경 변수");
		expect(env.detail).toContain("(FAKE_BRACED, OTHER_ONE)");
		// Pi's rules: $$ and $! are escapes, a malformed ${...} is text, more than five names are counted
		const many = dialog(["$A1 $B2 $C3 $D4 $E5 $F6 $G7 $", "{H8}"].join(""));
		expect(many.detail).toContain("(A1, B2, C3, D4, E5 외 3개)");
		for (const text of [
			"cost$$X",
			"a$!b",
			["$", "{not a name}"].join(""),
			["$", "{OPEN"].join(""),
			"a$ b",
			"$1",
		]) {
			expect(dialog(text).detail).toContain("값 그대로");
			expect(dialog(text).type).toBe("question");
		}
		const long = dialog(`$${"N".repeat(300)}`);
		expect(long.detail.length).toBeLessThan(600);
		expect(dialog(secrets[3]).detail).toContain("FAKE_DIALOG_VAR");
		// no key given: kept (and still sent to the shown address), or cleared
		const elsewhere = { id: "gateway", base_url: "http://192.168.0.9:9/a" };
		const kept = bridge.providerSaveDialog("gateway", elsewhere);
		expect(kept.detail).toContain("바꾸지 않습니다");
		expect(kept.type).toBe("warning");
		expect(kept.detail).toContain("아래 보낼 곳으로 보냅니다");
		expect(kept.message).toContain("저장된 키가 새 주소로 갈 수 있습니다");
		expect(kept.detail).toContain("보낼 곳: http://192.168.0.9:9");
		expect(kept.defaultId).toBe(1);
		// an address of this computer: the same words without the alarm, because the key does not leave it (#2590)
		for (const host of [
			"127.0.0.1:9",
			"127.8.0.1",
			"localhost:1234",
			"[::1]:9",
		]) {
			const near = bridge.providerSaveDialog("gateway", {
				id: "gateway",
				base_url: `http://${host}/a`,
			});
			expect(near.type).toBe("question");
			expect(near.message).toBe('"gateway" 연결을 저장할까요?');
			expect(near.detail).toContain("아래 보낼 곳으로 보냅니다");
			expect(near.detail).toContain(`보낼 곳: http://${host}`);
			expect(near.defaultId).toBe(1);
		}
		for (const host of ["127.0.0.1.example.test", "localhost.example.test"])
			expect(
				bridge.providerSaveDialog("gateway", {
					id: "gateway",
					base_url: `http://${host}/a`,
				}).type,
			).toBe("warning");
		// a key kept and no new address: nothing is sent anywhere new
		const keptSame = bridge.providerSaveDialog("gateway", { id: "gateway" });
		expect(keptSame.type).toBe("question");
		expect(keptSame.defaultId).toBe(1);
		expect(
			bridge.providerSaveDialog("gateway", { ...base, clear_api_key: true })
				.detail,
		).toContain("지웁니다");
		// the other fields, and the unchanged address; page text is one short line
		const named = bridge.providerSaveDialog("gateway", {
			id: "gateway",
			name: "Line one\nFAKE second line",
			api: "openai-completions",
			models: [{}, {}],
		});
		expect(named.detail).toContain("Base URL: 바꾸지 않음");
		expect(named.detail).toContain("API: openai-completions");
		expect(named.detail).toContain("모델: 2개");
		expect(
			bridge.providerSaveDialog("gateway", { ...base, discover_models: true })
				.detail,
		).toContain("모델: 서버에 물어 찾습니다");
		expect(named.detail).toContain("이름: Line one FAKE second line");
		const longName = bridge.providerSaveDialog("gateway", {
			...base,
			name: "x".repeat(500),
		});
		expect(longName.detail.length).toBeLessThan(500);
		// the destination: the whole origin on its own line, the full address only when it fits
		const origin = "https://gateway.example.test:8443";
		const shortUrl = bridge.providerSaveDialog("gateway", {
			id: "gateway",
			base_url: `${origin}/v1`,
		});
		expect(shortUrl.detail).toContain(`보낼 곳: ${origin}\n`);
		expect(shortUrl.detail).toContain(`주소:\n  ${origin}/v1`);
		// a long path: every character is in the text, in lines of at most 100 characters
		const path = `${Array.from({ length: 12 }, (_, i) => `segment-${i}-account`).join("/")}/${"p".repeat(300)}/ACCOUNT-ID-0042`;
		const longUrl = bridge.providerSaveDialog("gateway", {
			id: "gateway",
			base_url: `${origin}/${path}`,
		});
		expect(longUrl.detail).toContain(`보낼 곳: ${origin}\n`);
		const rows = (longUrl.detail.split("주소:\n")[1] ?? "")
			.split("\n")
			.filter((row) => row.startsWith("  "));
		expect(rows.length).toBeGreaterThan(3);
		for (const row of rows) expect(row.trim().length).toBeLessThanOrEqual(100);
		expect(rows.map((r) => r.trim()).join("")).toBe(`${origin}/${path}`);
		// clear + a new address: the environment key of a built-in provider would go there
		const cleared = bridge.providerSaveDialog("anthropic", {
			id: "anthropic",
			base_url: "https://gateway.example.test/v1",
			clear_api_key: true,
		});
		expect(cleared.type).toBe("warning");
		expect(cleared.defaultId).toBe(1);
		expect(cleared.detail).toContain(
			"환경 변수의 키(있으면)를 아래 보낼 곳으로 보냅니다",
		);
		const clearedOnly = bridge.providerSaveDialog("anthropic", {
			id: "anthropic",
			clear_api_key: true,
		});
		// a clear without an address still warns: an earlier save may have changed the address saved now
		expect(clearedOnly.type).toBe("warning");
		expect(clearedOnly.defaultId).toBe(1);
		expect(clearedOnly.detail).toContain("지금 저장된 주소로 보냅니다");
		expect(clearedOnly.message).toContain("다른 주소로 갈 수 있습니다");
		// the key line and the destination come before the long address, so the address cannot push them out of sight
		const lines = longUrl.detail.split("\n");
		expect(lines[0]).toStartWith("API 키:");
		expect(lines[1]).toBe(`보낼 곳: ${origin}`);
		expect(lines.indexOf("주소:")).toBeGreaterThan(1);
		const command = bridge.providerSaveDialog("gateway", {
			id: "gateway",
			base_url: `${origin}/${path}`,
			api_key: "!echo FAKE-headline",
		});
		expect(command.message).toContain("키가 셸 명령입니다");
		expect(command.detail.split("\n")[0]).toContain("셸 명령");
	});

	test("the provider save dialog says that a key takes the place of an account sign-in (#2590, #2794)", () => {
		const ends = "구독으로 로그인했다면 이 Mac에서 그 로그인을 지웁니다";
		const lines = (id: string, body: object) =>
			bridge.providerSaveDialog(id, { id, ...body }).detail.split("\n");
		// the providers the daemon signs in to
		for (const id of SIGN_IN_PROVIDERS) {
			for (const key of [
				{ api_key: "sk-FAKE" },
				{ api_key: "$FAKE_KEY" },
				{ api_key: "!echo FAKE" },
				{ clear_api_key: true },
			])
				expect(lines(id, key)[1]).toBe(ends);
			expect(lines(id, { name: "OpenAI" })).not.toContain(ends);
		}
		for (const id of ["anthropic", "openai-codex", "gateway"])
			expect(lines(id, { api_key: "sk-FAKE" })).not.toContain(ends);
	});

	test("connecting this computer's Claude Code asks in its own words, and takes nothing but its name (#2826)", async () => {
		const dialog = bridge.providerSaveDialog(CLAUDE_CODE, { id: CLAUDE_CODE });
		expect(dialog.message).toBe("이 컴퓨터의 Claude Code를 연결할까요?");
		expect(dialog.detail).toContain("로그인 정보는 읽거나 저장하지 않습니다");
		expect(dialog).toMatchObject({
			buttons: ["연결", "취소"],
			defaultId: 1,
			cancelId: 1,
		});
		const asked: object[] = [];
		const runs: string[][] = [];
		const win = { isDestroyed: () => false };
		const handler = bridge.providerSaveHandler({
			ownWindow: () => win,
			cliOf: () => ({ bun: "b", main: "m", cwd: "/", env: {} }),
			execFile: (
				_file: string,
				args: string[],
				_options: object,
				done: (e: Error | null, out: string, err: string) => void,
			) => {
				const stdin: string[] = [];
				setTimeout(() => {
					runs.push([...args, ...stdin]);
					done(null, '{"ok":true,"providers":[]}', "");
				}, 0);
				return { stdin: { end: (v: string) => stdin.push(v) } };
			},
			showMessageBox: async (_win, options) => {
				asked.push(options);
				return { response: 0 };
			},
		});
		// a dialog that names neither must not cover for one
		for (const more of [
			{ api_key: "sk-FAKE" },
			{ base_url: "http://127.0.0.1:9/a" },
			{ discover_models: true },
		])
			expect(await handler({}, { id: CLAUDE_CODE, ...more })).toEqual({
				ok: false,
				error: "bad provider body",
			});
		expect(asked).toEqual([]);
		expect((await handler({}, { id: CLAUDE_CODE })).ok).toBe(true);
		expect(asked).toEqual([dialog]);
		expect(runs).toEqual([
			[
				"m",
				"agent",
				"providers",
				"register",
				CLAUDE_CODE,
				"--params",
				"-",
				"--json",
				"{}",
			],
		]);
	});

	test("a provider save asks first: 취소 runs nothing, 저장 runs the CLI with the body on stdin, a stranger gets no dialog", async () => {
		const secret = "!echo FAKE-handler-secret-0007";
		const win = { isDestroyed: () => false };
		const runs: { args: string[]; stdin: string[] }[] = [];
		const execFile = (
			_file: string,
			args: string[],
			_options: object,
			done: (e: Error | null, out: string, err: string) => void,
		) => {
			const record = { args, stdin: [] as string[] };
			runs.push(record);
			setTimeout(() => done(null, '{"ok":true,"providers":[]}', ""), 0);
			return { stdin: { end: (v: string) => record.stdin.push(v) } };
		};
		const asked: Record<string, unknown>[] = [];
		let response = 1;
		const handler = bridge.providerSaveHandler({
			ownWindow: (event) =>
				(event as { own?: boolean }).own ? win : undefined,
			cliOf: () => ({ bun: "b", main: "m", cwd: "/", env: {} }),
			execFile,
			showMessageBox: async (_win, options) => {
				asked.push(options);
				return { response };
			},
		});
		const body = {
			id: "gateway",
			base_url: "http://127.0.0.1:9/a",
			api_key: secret,
		};
		// not this app's window: refused before any dialog
		expect(await handler({ own: false }, body)).toEqual({
			ok: false,
			error: "not this app's window",
		});
		// a bad body or id: refused before any dialog
		expect((await handler({ own: true }, [1])).ok).toBe(false);
		expect((await handler({ own: true }, { id: "--x" })).ok).toBe(false);
		// a base_url that is not a plain http(s) address, or too long: refused before any dialog
		for (const base_url of [
			"https://api.openai.com@evil.example/v1",
			"https://user:pw@host.test/v1",
			"ftp://x",
			"file:///etc/passwd",
			"javascript:alert(1)",
			"not a url",
			"",
			42,
			`https://host.test/${"p".repeat(bridge.MAX_BASE_URL_LENGTH)}`,
		])
			expect(await handler({ own: true }, { ...body, base_url })).toEqual({
				ok: false,
				error: "bad base_url",
			});
		expect(asked).toEqual([]);
		// 취소: nothing runs
		expect(await handler({ own: true }, body)).toEqual({
			ok: false,
			error: "canceled",
		});
		expect(asked).toHaveLength(1);
		expect(JSON.stringify(asked[0])).not.toContain("FAKE-handler-secret");
		expect(runs).toEqual([]);
		// 저장: the CLI runs with the body on stdin only
		response = 0;
		expect(await handler({ own: true }, body)).toEqual({
			ok: true,
			providers: [],
		});
		expect(asked).toHaveLength(2);
		expect(runs).toHaveLength(1);
		expect(runs[0]?.args).toContain("register");
		expect(runs[0]?.args.join(" ")).not.toContain("FAKE-handler-secret");
		expect(JSON.parse(runs[0]?.stdin[0] ?? "{}").api_key).toBe(secret);
		// looking for a saved server's models again stores nothing of the page's, so nobody is asked (#2590)
		expect(
			await handler({ own: true }, { id: "gateway", discover_models: true }),
		).toEqual({ ok: true, providers: [] });
		expect(asked).toHaveLength(2);
		expect(JSON.parse(runs[1]?.stdin[0] ?? "{}")).toEqual({
			discover_models: true,
		});
		// with anything else in the body the person is asked
		response = 1;
		for (const more of [
			{ base_url: "http://127.0.0.1:9/b" },
			{ api_key: "typed" },
			{ headers: { "x-key": "$HOME" } },
			{ clear_api_key: true },
		])
			expect(
				await handler(
					{ own: true },
					{ id: "gateway", discover_models: true, ...more },
				),
			).toEqual({ ok: false, error: "canceled" });
		expect(asked).toHaveLength(6);
		expect(runs).toHaveLength(2);
	});

	test("a second provider save while a dialog is open is refused", async () => {
		let release: (value: { response: number }) => void = () => {};
		let dialogs = 0;
		const handler = bridge.providerSaveHandler({
			ownWindow: () => ({ isDestroyed: () => false }),
			cliOf: () => ({ bun: "b", main: "m", cwd: "/", env: {} }),
			execFile: () => ({ stdin: { end: () => {} } }),
			showMessageBox: () => {
				dialogs += 1;
				return new Promise((resolve) => {
					release = resolve;
				});
			},
		});
		const first = handler({}, { id: "gateway" });
		const second = await handler({}, { id: "gateway" });
		expect(second).toEqual({
			ok: false,
			error: "다른 창에서 저장할지 묻고 있습니다. 그 창에 먼저 답하세요.",
		});
		expect(dialogs).toBe(1);
		release({ response: 1 });
		expect(await first).toEqual({ ok: false, error: "canceled" });
	});

	test("a provider change that failed comes back as a short message with the key scrubbed", async () => {
		const secret = "sk-provider-CANARY-0002";
		const run = (stdout: string, stderr: string, error: Error | null) =>
			bridge.runProviderCli(
				{ bun: "b", main: "m", cwd: "/", env: {} },
				"register",
				"gateway",
				{ id: "gateway", api_key: secret },
				(
					_f: string,
					_a: string[],
					_o: object,
					done: (e: Error | null, out: string, err: string) => void,
				) => {
					setTimeout(() => done(error, stdout, stderr), 0);
					return { stdin: { end: () => {} } };
				},
			);
		const viaBody = await run(
			JSON.stringify({
				ok: false,
				error: { code: "agent_provider_invalid", message: `bad ${secret}` },
			}),
			"",
			new Error("exit 1"),
		);
		expect(viaBody).toEqual({ ok: false, error: "bad [key]" });
		const viaStderr = await run("", `no ${secret} here`, new Error("x"));
		expect(viaStderr.ok).toBe(false);
		expect(String(viaStderr.error)).not.toContain(secret);
		expect(String(viaStderr.error)).toContain("[key]");
	});

	test("Business disconnect: explicit channel or Discovery, with no arbitrary CLI parameters", async () => {
		const seen: string[][] = [];
		const run = (mode: unknown, id?: unknown, localOnly?: unknown) =>
			bridge.runBusinessDisconnectCli(
				{ bun: "b", main: "m", cwd: "/", env: {} },
				mode,
				id,
				localOnly,
				(
					_bin: string,
					args: string[],
					_opts: unknown,
					done: (e: null, stdout: string, stderr: string) => void,
				) => {
					seen.push(args);
					done(null, '{"ok":true,"unrelated":"value"}', "");
				},
			);
		for (const [mode, id] of [
			["accounts", undefined],
			["accounts", "--help"],
			["accounts", "../x"],
			["discovery", "ch_1"],
			["accounts", 5],
			["--json", undefined],
		])
			expect((await run(mode, id)).ok).toBe(false);
		expect(await run("accounts", "ch_1")).toEqual({ ok: true });
		expect(await run("discovery")).toEqual({ ok: true });
		expect((await run("discovery", undefined, "true")).ok).toBe(false);
		expect(await run("accounts", "ch_1", true)).toEqual({ ok: true });
		const base = ["m", "publish", "tiktok-business", "disconnect"];
		expect(seen).toEqual([
			[...base, "accounts", "ch_1", "--json"],
			[...base, "discovery", "--json"],
			[
				...base,
				"accounts",
				"ch_1",
				"--params",
				'{"local_only":true}',
				"--json",
			],
		]);
	});

	test("a confirmed remote revoke is distinct from a local cleanup failure", async () => {
		const result = await bridge.runBusinessDisconnectCli(
			{ bun: "b", main: "m", cwd: "/", env: {} },
			"discovery",
			undefined,
			false,
			(
				_bin: string,
				_args: string[],
				_opts: unknown,
				done: (err: Error, stdout: string, stderr: string) => void,
			) => {
				done(
					new Error("exit 1"),
					JSON.stringify({
						ok: false,
						error: {
							code: "revoked_local_cleanup_failed",
							message: "private diagnostic",
						},
					}),
					"",
				);
			},
		);
		expect(result).toEqual({ ok: false, code: "revoked_local_cleanup_failed" });
	});

	test("연결 해제 (#1126): a plain channel id only, run as the CLI's publish disconnect", async () => {
		for (const ok of ["ch_0123456789ab", "c-yt"])
			expect(bridge.checkChannelId(ok)).toBe(ok);
		for (const bad of ["", "a b", "../x", "--json", "x".repeat(65), 5, null])
			expect(bridge.checkChannelId(bad)).toBeUndefined();
		const seen: string[][] = [];
		const execFile = (
			_file: string,
			args: string[],
			_options: object,
			done: (e: Error | null, out: string, err: string) => void,
		) => {
			seen.push(args);
			setTimeout(
				() =>
					done(
						new Error("exit 1"),
						'{"ok":false,"error":{"code":"no_channel","message":"no channel \\"c-zz\\""}}',
						"",
					),
				0,
			);
			return { stdin: { end: () => {} } };
		};
		const cli = { bun: "b", main: "m", cwd: "/", env: {} };
		const answer = await bridge.runDisconnectCli(cli, "c-zz", execFile);
		expect(seen[0]).toEqual(["m", "publish", "disconnect", "c-zz", "--json"]);
		expect(answer).toEqual({ ok: false, error: 'no channel "c-zz"' });
	});

	test("외부 에이전트 연결 (#2591): an action and an agent name only, and a refusal keeps its code", async () => {
		const seen: string[][] = [];
		let out = '{"ok":true}';
		const execFile = (
			_file: string,
			args: string[],
			_options: object,
			done: (e: Error | null, out: string, err: string) => void,
		) => {
			seen.push(args);
			setTimeout(() => done(null, out, ""), 0);
		};
		const cli = { bun: "b", main: "m", cwd: "/", env: {} };
		const run = (action: unknown, id: unknown) =>
			bridge.runExternalAgentCli(cli, action, id, execFile);
		for (const [action, args] of [
			["connect", ["connect", "codex"]],
			["replace", ["connect", "codex", "--replace"]],
			["disconnect", ["disconnect", "codex"]],
		] as const) {
			expect(await run(action, "codex")).toEqual({ ok: true });
			expect(seen.pop()).toEqual(["m", "external-agents", ...args, "--json"]);
		}
		out = '{"ok":true,"removed":["~/.codex/skills/fishcut"]}';
		expect(await run("disconnect", "codex")).toEqual(JSON.parse(out));
		out = '{"ok":true,"agents":[{"id":"codex"}]}';
		expect(await bridge.runExternalAgentsCli(cli, execFile)).toEqual(
			JSON.parse(out),
		);
		expect(seen.pop()).toEqual(["m", "external-agents", "list", "--json"]);
		seen.length = 0;
		for (const [action, id] of [
			["prompt", "codex"],
			["toString", "codex"],
			["connect", "--replace"],
			["connect", "../x"],
			["connect", ""],
			["connect", 5],
			[undefined, "codex"],
		])
			expect((await run(action, id)).ok).toBe(false);
		expect(seen).toEqual([]);
		out =
			'{"ok":false,"error":{"code":"skill_conflict","message":"~/x is already something else"}}';
		expect(await run("connect", "codex")).toEqual({
			ok: false,
			error: "~/x is already something else",
			code: "skill_conflict",
		});
	});
});

describe("desktop skill settings", () => {
	const origin = "http://127.0.0.1:45000";
	const { workspacePage } = require("../windows.cjs");
	const { skillActionHandler } = require("../bridge.cjs");
	function fixture() {
		const state = {
			url: `${origin}/#/?settings=skills`,
			top: true,
			picker: async () => ({
				canceled: false,
				filePaths: ["/picked folder/예시"],
			}),
			result: { ok: true, name: "예시" } as Record<string, unknown>,
			permission: async () => 1,
			commands: [] as string[][],
			opened: [] as string[],
		};
		const win = {
			isDestroyed: () => false,
			webContents: { getURL: () => state.url },
		};
		const handler = skillActionHandler({
			ownWindow: () =>
				state.top && workspacePage(state.url, origin) ? win : undefined,
			cliOf: () => ({
				bun: "/app/bun",
				main: "/app/cli.ts",
				cwd: "/app",
				env: {},
			}),
			execFile: (
				bin: string,
				args: string[],
				opts: { cwd: string; shell?: boolean },
				done: (err: null, out: string, stderr: string) => void,
			) => {
				expect(bin).toBe("/app/bun");
				expect(opts.cwd).toBe("/app");
				expect(opts.shell).toBeUndefined();
				state.commands.push(args);
				done(null, JSON.stringify(state.result), "");
			},
			showOpenDialog: (_: unknown, opts: unknown) => {
				expect(opts).toMatchObject({ properties: ["openDirectory"] });
				return state.picker();
			},
			showMessageBox: async (_: unknown, opts: unknown) => {
				expect(opts).toMatchObject({ defaultId: 0, cancelId: 1 });
				return { response: await state.permission() };
			},
			openPath: async (folder: string) => {
				state.opened.push(folder);
				return "";
			},
		});
		const run = (action: unknown, name?: unknown) =>
			handler({ senderFrame: { url: state.url } }, action, name);
		return { state, run };
	}

	test("rejects subframes, other origins, non-settings pages and arbitrary CLI inputs", async () => {
		const { state, run } = fixture();
		for (const [action, name] of [
			["run", "demo"],
			["install", "/tmp"],
			["install", "https://example.com"],
			["open", "../demo"],
			["remove", "--json"],
			["restore", "../letterbox"],
			["restore", undefined],
			["enable", "A"],
			["disable", "x".repeat(65)],
			["open", { name: "ok" }],
			["remove", "two--words"],
		])
			expect((await run(action, name)).ok).toBe(false);
		state.top = false;
		expect((await run("remove", "예시")).ok).toBe(false);
		state.top = true;
		for (const url of [
			"https://elsewhere.test/#/?settings=skills",
			`${origin}/mobile/#/?settings=skills`,
			`${origin}/#/?settings=keys`,
			`${origin}/#/p/project`,
		]) {
			state.url = url;
			expect((await run("enable", "예시")).ok).toBe(false);
		}
		expect(state.commands).toEqual([]);
	});

	test("only an explicit native answer enables a renderer for the selected local folder", async () => {
		const folder = mkdtempSync(join(tmpdir(), "fc-approved-"));
		try {
			mkdirSync(join(folder, "scripts"));
			writeFileSync(
				join(folder, "scripts/renderer.js"),
				"throw Error('must not run');",
			);
			const { state, run } = fixture();
			state.picker = async () => ({ canceled: false, filePaths: [folder] });
			expect(await run("install")).toEqual({ ok: false, canceled: true });
			expect(state.commands).toHaveLength(0);
			state.permission = async () => 0;
			expect((await run("install")).ok).toBe(true);
			expect(state.commands[0]).not.toContain("--allow-renderer");
			state.permission = async () => 2;
			expect((await run("install")).ok).toBe(true);
			expect(state.commands[1]).toContain("--allow-renderer");
			state.permission = async () => {
				state.url = origin + "/#/";
				return 2;
			};
			expect((await run("install")).ok).toBe(false);
			expect(state.commands).toHaveLength(2);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	});

	test("install only uses the native choice, rejects overlapping actions and rechecks navigation", async () => {
		const { state, run } = fixture();
		const pending = run("install");
		expect((await run("remove", "예시")).ok).toBe(false);
		expect(await pending).toEqual({ ok: true, name: "예시" });
		state.picker = async () => ({ canceled: true, filePaths: [] });
		expect(await run("install")).toEqual({ ok: false, canceled: true });
		state.picker = async () => {
			state.url = `${origin}/#/`;
			return { canceled: false, filePaths: ["/other"] };
		};
		expect((await run("install")).ok).toBe(false);
		expect(state.commands).toEqual([
			["/app/cli.ts", "skills", "install", "/picked folder/예시", "--json"],
		]);
	});

	test("editor settings pass only a normalized name and return only the requested fields", async () => {
		const { state, run } = fixture();
		state.url = `${origin}/#/p/project?settings=skills&skill=example`;
		const archived_path = "/data/removed-skills/unique/예시";
		state.result = {
			ok: true,
			name: "예시",
			content: "private",
			archived_path,
		};
		for (const action of ["enable", "disable", "remove"]) {
			expect(await run(action, "예시".normalize("NFD"))).toEqual({
				ok: true,
				name: "예시",
				...(action === "remove" ? { archived_path } : {}),
			});
			expect(state.commands.at(-1)).toEqual([
				"/app/cli.ts",
				"skills",
				action,
				"예시",
				"--json",
			]);
		}
		state.result = {
			ok: false,
			error: { message: "failed" },
			content: "private",
		};
		expect(await run("remove", "예시")).toEqual({ ok: false, error: "failed" });
	});

	test("restore passes only a default skill name and keeps the description in main", async () => {
		const { state, run } = fixture();
		state.result = { ok: true, name: "letterbox", description: "unneeded" };
		expect(await run("restore", "letterbox")).toEqual({
			ok: true,
			name: "letterbox",
		});
		expect(state.commands).toEqual([
			["/app/cli.ts", "skills", "restore", "letterbox", "--json"],
		]);
		state.result = { ok: false, error: { message: "already installed" } };
		expect(await run("restore", "letterbox")).toEqual({
			ok: false,
			error: "already installed",
		});
	});

	test("opening uses only the installed directory, even if SKILL.md is absent or unreadable", async () => {
		const { state, run } = fixture();
		const folder = join(dir, "skills", "예시");
		mkdirSync(folder, { recursive: true });
		state.url = `${origin}/#/p/project?settings=skills&skill=${encodeURIComponent("예시")}`;
		state.result = { ok: true, name: "예시", path: folder };
		expect(await run("open", "예시")).toEqual({ ok: true, name: "예시" });
		expect(state.commands[0]).toEqual([
			"/app/cli.ts",
			"skills",
			"directory",
			"예시",
			"--json",
		]);
		writeFileSync(join(folder, "SKILL.md"), Buffer.from([0xff]));
		expect(await run("open", "예시")).toEqual({ ok: true, name: "예시" });
		expect(state.opened).toEqual([folder, folder]);
	});

	test("folder lookup rejects mismatched names, obsolete replies, non-directories and links", async () => {
		const { state, run } = fixture();
		const folder = join(dir, "other/skills/예시");
		mkdirSync(folder, { recursive: true });
		state.result = { ok: true, name: "another", path: folder };
		expect((await run("open", "예시")).ok).toBe(false);
		state.result = { ok: true, name: "예시", folder };
		expect((await run("open", "예시")).ok).toBe(false);
		const linkedRoot = join(dir, "linked-skill-root");
		mkdirSync(linkedRoot);
		symlinkSync(join(dir, "other/skills"), join(linkedRoot, "skills"));
		const regular = join(dir, "regular/skills");
		mkdirSync(regular, { recursive: true });
		writeFileSync(join(regular, "예시"), "regular file");
		for (const bad of [
			join(linkedRoot, "skills", "예시"),
			join(regular, "예시"),
			"skills/예시",
			dir,
			`${folder}/../예시`,
			join(dir, "missing/skills/예시"),
		]) {
			state.result.path = bad;
			expect((await run("open", "예시")).ok).toBe(false);
		}
		const link = join(dir, "other/skills", "link");
		symlinkSync(folder, link);
		state.result = { ok: true, name: "link", path: link };
		expect((await run("open", "link")).ok).toBe(false);
		expect(state.opened).toEqual([]);
	});
});
