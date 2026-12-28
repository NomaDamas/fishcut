import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";

const {
	DesktopWindows,
	dashboardFailure,
	workspacePage,
} = require("../windows.cjs");

const origin = "http://127.0.0.1:32109";
class Window extends EventEmitter {
	url = "";
	loads: string[] = [];
	destroyed = false;
	minimized = false;
	focused = 0;
	shown = 0;
	webContents = { getURL: () => this.url };
	async loadURL(value: string) {
		this.loads.push(value);
		const url = new URL(value);
		this.url = url.pathname === "/launch" ? `${url.origin}/${url.hash}` : value;
	}
	isDestroyed() {
		return this.destroyed;
	}
	isMinimized() {
		return this.minimized;
	}
	restore() {
		this.minimized = false;
	}
	show() {
		this.shown++;
	}
	focus() {
		this.focused++;
	}
	destroy() {
		this.destroyed = true;
		this.emit("closed");
	}
}
function registry() {
	const windows: Window[] = [];
	let starts = 0;
	const revealed: string[] = [];
	const reopened: Window[] = [];
	const manager = new DesktopWindows(
		async () => {
			starts++;
			return `${origin}/launch?key=generation-${starts}`;
		},
		() => {
			const win = new Window();
			windows.push(win);
			return win;
		},
		(_win: Window, id: string) => revealed.push(id),
		(win: Window) => reopened.push(win),
	);
	return { manager, windows, revealed, reopened, starts: () => starts };
}
test("concurrent opens share one daemon and one window per project; dashboard and other projects retain their state", async () => {
	const { manager, windows, starts, revealed, reopened } = registry();
	await manager.showDashboard();
	const dash = windows[0];
	if (!dash) throw new Error("Missing dashboard");
	dash.url = `${origin}/#/videos?settings=phone`;
	await Promise.all([
		manager.openEditor("영상 A"),
		manager.openEditor("영상 A"),
		manager.openEditor("B"),
	]);
	expect(windows).toHaveLength(3);
	expect(starts()).toBe(2);
	const [, a, b] = windows;
	if (!a || !b) throw new Error("Missing project windows");
	expect(new URL(a.url).hash).toBe(`#/p/${encodeURIComponent("영상 A")}`);
	expect(new URL(b.url).hash).toBe("#/p/B");
	expect(a.loads).toHaveLength(1);
	expect(new URL(a.loads[0] ?? "").searchParams.get("key")).toBe(
		"generation-2",
	);
	expect(new URL(dash.loads[0] ?? "").searchParams.get("key")).toBe(
		"generation-1",
	);
	a.minimized = true;
	await manager.openEditor("영상 A");
	expect(a.minimized).toBe(false);
	expect(a.focused).toBe(3);
	expect(reopened.at(-1)).toBe(a);
	await manager.showDashboard();
	expect(dash.loads).toHaveLength(1);
	expect(dash.url).toBe(`${origin}/#/videos?settings=phone`);
	await manager.showDashboard("assistant", "영상 A");
	expect(dash.url).toBe(
		`${origin}/#/assistant/${encodeURIComponent("영상 A")}`,
	);
	const dashboardLoads = dash.loads.length;
	await manager.showDashboard("assistant", "영상 A");
	expect(revealed).toEqual(["영상 A"]);
	expect(dash.loads).toHaveLength(dashboardLoads);
	await manager.showDashboard("analysis", "분석 A");
	expect(dash.url).toBe(`${origin}/#/analysis/${encodeURIComponent("분석 A")}`);
	expect(a.isDestroyed()).toBe(false);
	a.destroy();
	await manager.openEditor("영상 A");
	expect(windows).toHaveLength(4);
	expect(manager.originOf(a)).toBeUndefined();
	dash.destroy();
	await manager.showDashboard("videos");
	expect(windows[4]?.url).toBe(`${origin}/#/videos`);
	expect(starts()).toBe(4);
	for (const win of windows) if (!win.isDestroyed()) win.destroy();
	await manager.showDashboard();
	expect(starts()).toBe(5);
});
test("only local top-level workspace pages and named navigation actions are accepted", async () => {
	const { manager, windows } = registry();
	for (const id of [
		"",
		"../other",
		"a/b",
		"a?settings=phone",
		"file://test",
		"x#y",
		"\u0000",
	])
		expect(await manager.openEditor(id)).toBe(false);
	for (const args of [
		["https://example.com"],
		["assistant"],
		["videos", "id"],
		["assistant", "a/b"],
		["analysis"],
		["analysis", "a/b"],
	])
		expect(await manager.showDashboard(...args)).toBe(false);
	expect(windows).toHaveLength(0);
	expect(workspacePage(`${origin}/#/p/id`, origin)).toBe(true);
	for (const url of [
		`${origin}/launch?key=test`,
		`${origin}/api/projects`,
		`${origin}/phone/`,
		`${origin}/mobile/`,
		`${origin}/?file=x`,
		"https://elsewhere.test/",
		"about:blank",
	])
		expect(workspacePage(url, origin)).toBe(false);
});
test("failed window creation leaves its slot available for a subsequent open", async () => {
	let attempts = 0;
	const manager = new DesktopWindows(
		async () => `${origin}/launch?key=test`,
		() => {
			if (++attempts === 1) throw new Error("could not create");
			return new Window();
		},
	);
	await expect(manager.showDashboard()).rejects.toThrow();
	expect(await manager.showDashboard()).toBe(true);
});

test("a stale launch returning an HTTP error page never opens as a workspace window", async () => {
	const win = new Window();
	win.loadURL = async (url) => {
		win.url = url;
	};
	const manager = new DesktopWindows(
		async () => `${origin}/launch?key=expired`,
		() => win,
	);
	await expect(manager.openEditor("one")).rejects.toThrow(
		"데몬에 연결할 수 없습니다 (작업 화면이 아닌 페이지가 열렸습니다)",
	);
	expect(win.isDestroyed()).toBe(true);
});

test("a page that does not load says Chromium's name for the cause and never the launch key", async () => {
	const win = new Window();
	win.loadURL = async (url) => {
		throw Object.assign(
			new Error(`ERR_CONNECTION_REFUSED (-102) loading '${url}'`),
			{ code: "ERR_CONNECTION_REFUSED", errno: -102 },
		);
	};
	const manager = new DesktopWindows(
		async () => `${origin}/launch?key=SECRETVALUE`,
		() => win,
	);
	const error = await manager.showDashboard().then(
		() => undefined,
		(e: Error) => e,
	);
	expect(error?.message).toBe(
		"Fishcut 창에서 데몬에 연결할 수 없습니다 (ERR_CONNECTION_REFUSED).",
	);
	expect(dashboardFailure(error)).toBe(
		`대시보드 창을 열 수 없습니다: ${error?.message}`,
	);
	expect(
		dashboardFailure(new Error(`bad ${origin}/launch?key=SECRETVALUE`)),
	).not.toContain("SECRETVALUE");
	expect(dashboardFailure(undefined)).toEndWith("원인 미확인");
});

// #2509: the session of every open window ends with the daemon that made it, and in local mode its port does too.
test("a restarted daemon: every open window loads again from its launch address on the screen it was on", async () => {
	const { manager, windows } = registry();
	await manager.showDashboard("videos");
	await manager.openEditor("A");
	await manager.openEditor("B");
	const [dash, a, b] = windows;
	if (!dash || !a || !b) throw new Error("Missing windows");
	b.destroy();
	expect(manager.open()).toEqual([dash, a]);
	const next = "http://127.0.0.1:40001";
	await manager.relaunch(`${next}/launch?key=new-daemon`);
	expect(dash.loads.at(-1)).toBe(`${next}/launch?key=new-daemon#/videos`);
	expect(a.loads.at(-1)).toBe(`${next}/launch?key=new-daemon#/p/A`);
	expect(b.loads).toHaveLength(1);
	expect(manager.originOf(dash)).toBe(next);
	expect(manager.originOf(a)).toBe(next);
	// the registry still knows them: no second window for the same project
	await manager.openEditor("A");
	expect(windows).toHaveLength(3);
});
