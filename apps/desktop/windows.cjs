"use strict";

// Only the dashboard and project editors belong to this registry. The export
// renderer is a separate process and never constructs it.
function projectKey(id) {
	if (
		typeof id !== "string" ||
		!id.trim() ||
		id.length > 512 ||
		/[/\\?#]|^\.{1,2}$/.test(id) ||
		Array.from(id).some((c) => c.charCodeAt(0) < 32)
	)
		return undefined;
	try {
		return encodeURIComponent(id);
	} catch {
		return undefined;
	}
}

/**
 * `value` as a second to open an editor at (#2865): a finite number from 0, else undefined. How late it may be is the web
 * page's to say, which reads it from the address or the reopen (apps/web/src/shared/lib/editor-at.ts).
 */
function editorSeconds(value) {
	return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function dashboardHash(view, id) {
	if (view === undefined && id === undefined) return "";
	if ((view === "home" || view === "videos") && id === undefined)
		return view === "home" ? "#/" : "#/videos";
	const key = projectKey(id);
	return (view === "assistant" || view === "analysis") && key
		? `#/${view}/${key}`
		: undefined;
}

function workspacePage(target, origin) {
	try {
		const url = new URL(target);
		return (
			url.origin === origin &&
			url.pathname === "/" &&
			!url.search &&
			!url.username &&
			!url.password
		);
	} catch {
		return false;
	}
}

const NOT_WORKSPACE = "작업 화면이 아닌 페이지가 열렸습니다";

/** Why a page did not load: Chromium's name for it (`ERR_CONNECTION_REFUSED`). Never the message, which holds the address. */
function loadProblem(error) {
	if (error?.message === NOT_WORKSPACE) return NOT_WORKSPACE;
	return typeof error?.code === "string" && /^ERR_[A-Z0-9_]+$/.test(error.code)
		? error.code
		: "원인 미확인";
}

/** The dialog's text when the dashboard did not open; a launch address in it loses its key. */
function dashboardFailure(error) {
	const why = String(error?.message || "원인 미확인").replace(
		/(https?:\/\/[^\s?#]+)[?#]\S*/g,
		"$1",
	);
	return `대시보드 창을 열 수 없습니다: ${why}`;
}

class DesktopWindows {
	#dashboard = Symbol("dashboard");
	#entries = new Map();
	#origins = new WeakMap();
	#launch;
	constructor(launch, createWindow, revealAssistant, reopenEditor) {
		this.launch = launch;
		this.revealAssistant = revealAssistant;
		this.reopenEditor = reopenEditor;
		this.createWindow = createWindow;
	}

	originOf(window) {
		return this.#origins.get(window);
	}

	/** Every window that is open now. */
	open() {
		return [...this.#entries.values()]
			.map((entry) => entry.win)
			.filter((win) => win && !win.isDestroyed());
	}

	/**
	 * Load every open window again from a new daemon's launch address, each on the screen it was on (#2509). The windows'
	 * session ended with the old daemon, and in local mode so did its port.
	 */
	async relaunch(address) {
		await Promise.all(
			this.open().map(async (win) => {
				const url = new URL(address);
				try {
					url.hash = new URL(win.webContents.getURL()).hash;
				} catch {
					// a window that never loaded a page starts on the dashboard
				}
				this.#origins.set(win, url.origin);
				try {
					await win.loadURL(url.href);
				} catch (error) {
					console.warn(
						`fishcut: a window did not load from the new daemon (${loadProblem(error)})`,
					);
				}
			}),
		);
	}

	/** `at` opens the editor at that second (#2865); one that is out of range opens it as none would. */
	openEditor(id, at) {
		const key = projectKey(id);
		if (!key) return Promise.resolve(false);
		const seconds = editorSeconds(at);
		// a new window reads it from its address, an open one gets it with the reopen
		const query =
			seconds === undefined ? "" : `?at=${Math.round(seconds * 1000) / 1000}`;
		return this.#open(key, `#/p/${key}${query}`, undefined, seconds);
	}
	showDashboard(view, id) {
		const target = dashboardHash(view, id);
		return target === undefined
			? Promise.resolve(false)
			: this.#open(
					this.#dashboard,
					target,
					view === "assistant" ? id : undefined,
				);
	}
	async #open(key, hash, assistantId, at) {
		let entry = this.#entries.get(key);
		const existing = !!entry;
		if (!entry) {
			entry = {};
			this.#entries.set(key, entry);
			entry.ready = this.#create(key, entry, hash);
		}
		const win = await entry.ready;
		if (!win || win.isDestroyed()) return false;
		if (existing && key === this.#dashboard && hash) {
			const target = new URL(win.webContents.getURL());
			if (!workspacePage(target.href, this.originOf(win))) return false;
			if (target.hash !== hash) {
				target.hash = hash;
				await win.loadURL(target.href);
			} else if (assistantId) this.revealAssistant(win, assistantId);
		}
		if (existing && key !== this.#dashboard) this.reopenEditor(win, at);
		if (win.isDestroyed()) return false;
		if (win.isMinimized()) win.restore();
		win.show();
		win.focus();
		return true;
	}
	async #create(key, entry, hash) {
		const forget = () => {
			if (this.#entries.get(key) === entry) this.#entries.delete(key);
		};
		let win;
		try {
			// Share a CLI lookup only while it is running. A daemon restart rotates
			// the launch key even when the data folder and port remain the same.
			this.#launch ??= this.launch().finally(() => {
				this.#launch = undefined;
			});
			const url = new URL(await this.#launch);
			if (
				url.protocol !== "http:" ||
				!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
				url.username ||
				url.password ||
				url.pathname !== "/launch" ||
				!url.searchParams.get("key")
			)
				throw new Error("Invalid local daemon launch address");
			win = this.createWindow(url.origin);
			entry.win = win;
			this.#origins.set(win, url.origin);
			win.once("closed", () => {
				this.#origins.delete(win);
				forget();
			});
			// The 303 redirect from /launch to / carries this fragment forward.
			url.hash = hash;
			try {
				await win.loadURL(url.href);
				if (
					!win.isDestroyed() &&
					!workspacePage(win.webContents.getURL(), url.origin)
				)
					throw new Error(NOT_WORKSPACE);
			} catch (error) {
				// Electron includes the launch address in load failures. Keep its key out of IPC/errors.
				if (win.isDestroyed()) return undefined;
				throw new Error(
					`Fishcut 창에서 데몬에 연결할 수 없습니다 (${loadProblem(error)}).`,
				);
			}
			return win;
		} catch (error) {
			if (win && !win.isDestroyed()) win.destroy();
			forget();
			throw error;
		}
	}
}

module.exports = { DesktopWindows, dashboardFailure, workspacePage };
