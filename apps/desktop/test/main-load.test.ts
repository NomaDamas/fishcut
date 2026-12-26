// The desktop main script (apps/desktop/main.cjs) loads without touching an Electron API that only works once the app is
// ready (#2369). A `protocol.handle` call at load once read the default session, Electron threw "Session can only be
// received when app is ready", and the window-opening `app.whenReady()` handler was never registered: the app ran with no
// window. The Electron smoke (desktop.e2e.test.ts) catches this too, but it skips where no Electron binary is installed;
// this test needs none. A fake `electron` throws for the ready-only APIs, and its app never becomes ready, so only the
// load runs.
import { expect, mock, test } from "bun:test";

let readyWaits = 0;

const readyOnly = (what: string): never => {
	throw new Error(`${what} before the app is ready`);
};

// Any other Electron object: callable and constructible, and every property is another such object.
// biome-ignore lint/suspicious/noExplicitAny: a stand-in for every Electron API main.cjs may touch at load
const anything = (path: string): any =>
	new Proxy(() => {}, {
		get: (_target, key) =>
			key === "then" ? undefined : anything(`${path}.${String(key)}`),
		apply: () => anything(`${path}()`),
		construct: () => anything(`new ${path}`),
	});

const app = new Proxy(
	{
		isPackaged: false,
		name: "fishcut",
		// main waits here to open its window; the promise never settles, so nothing after ready runs in this test
		whenReady: () => {
			readyWaits += 1;
			return new Promise<never>(() => {});
		},
		on: () => {},
	},
	{
		get: (target, key) =>
			key in target
				? target[key as keyof typeof target]
				: anything(`app.${String(key)}`),
	},
);

const protocol = new Proxy(
	{
		// the one protocol call Electron requires before ready
		registerSchemesAsPrivileged: () => {},
	},
	{
		get: (target, key) =>
			key in target
				? target[key as keyof typeof target]
				: (..._args: unknown[]) => readyOnly(`protocol.${String(key)}`),
	},
);

mock.module("electron", () => ({
	app,
	protocol,
	// the session module itself can be taken at load; its sessions (defaultSession, fromPartition) only once ready
	session: new Proxy(
		{},
		{
			get: (_target, key) => {
				readyOnly(`session.${String(key)}`);
				return anything(`session.${String(key)}`);
			},
		},
	),
	BrowserWindow: new Proxy(class {}, {
		construct: () => {
			readyOnly("new BrowserWindow");
			return anything("window");
		},
	}),
	clipboard: anything("clipboard"),
	dialog: anything("dialog"),
	ipcMain: anything("ipcMain"),
	Menu: anything("Menu"),
	nativeTheme: anything("nativeTheme"),
	shell: anything("shell"),
}));

test("main.cjs touches no ready-only Electron API at load and opens its window on ready (#2369)", () => {
	expect(() => require("../main.cjs")).not.toThrow();
	// main reached the wait for ready that opens its window (a throw at load stops before it)
	expect(readyWaits).toBe(1);
});
