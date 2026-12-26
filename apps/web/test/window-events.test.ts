import { expect, test } from "bun:test";
import { onPresence, windowEvents } from "../src/shared/api/window-events.ts";

test("returning to a back/forward cached workspace reattaches its activity and event listeners", () => {
	const page = new EventTarget();
	const sockets: Socket[] = [];
	class Socket {
		closed = false;
		onmessage?: (e: MessageEvent<string>) => void;
		constructor(readonly url: URL) {
			sockets.push(this);
		}
		close() {
			this.closed = true;
		}
	}
	const globals = {
		window: page,
		location: new URL("https://workspace.test/"),
		WebSocket: Socket,
	};
	const descriptors = Object.getOwnPropertyDescriptors(globalThis);
	for (const [key, value] of Object.entries(globals))
		Object.defineProperty(globalThis, key, { configurable: true, value });
	try {
		const feed = windowEvents("/api/presence");
		const builds: unknown[] = [];
		feed.addEventListener("hello", (e) =>
			builds.push(JSON.parse((e as MessageEvent<string>).data)),
		);
		const hello = (n: number, build: string) =>
			sockets[n]?.onmessage?.(
				new MessageEvent("message", {
					data: JSON.stringify({ event: "hello", data: build }),
				}),
			);
		const show = () =>
			page.dispatchEvent(
				Object.assign(new Event("pageshow"), { persisted: true }),
			);
		expect(sockets[0]?.url.href).toBe("wss://workspace.test/api/presence");
		hello(0, "first");
		page.dispatchEvent(new Event("pagehide"));
		expect(sockets[0]?.closed).toBe(true);
		hello(0, "late");
		show();
		hello(1, "current");
		expect(builds).toEqual(["first", "current"]);
		feed.close();
		show();
		expect(sockets).toHaveLength(2);
		expect(sockets[1]?.closed).toBe(true);
	} finally {
		for (const key of Object.keys(globals) as (keyof typeof globals)[]) {
			const descriptor = descriptors[key];
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});

test("a window listens to the presence stream once for everything that reads it, and projects_changed reaches each listener (#2186)", () => {
	const sockets: Socket[] = [];
	class Socket {
		closed = false;
		onmessage?: (e: MessageEvent<string>) => void;
		constructor(readonly url: URL) {
			sockets.push(this);
		}
		close() {
			this.closed = true;
		}
	}
	const globals = {
		window: new EventTarget(),
		location: new URL("https://workspace.test/"),
		WebSocket: Socket,
	};
	const descriptors = Object.getOwnPropertyDescriptors(globalThis);
	for (const [key, value] of Object.entries(globals))
		Object.defineProperty(globalThis, key, { configurable: true, value });
	try {
		const banner: string[] = [];
		const list: string[] = [];
		const stopBanner = onPresence((type) => banner.push(type));
		const stopList = onPresence((type) => list.push(type));
		expect(sockets).toHaveLength(1);
		const send = (event: string, data: unknown) =>
			sockets[0]?.onmessage?.(
				new MessageEvent("message", { data: JSON.stringify({ event, data }) }),
			);
		send("hello", { build_id: "a" });
		send("projects_changed", {});
		expect(banner).toEqual(["hello", "projects_changed"]);
		expect(list).toEqual(["hello", "projects_changed"]);
		stopList();
		send("projects_changed", {});
		expect(banner).toEqual(["hello", "projects_changed", "projects_changed"]);
		expect(list).toHaveLength(2);
		expect(sockets[0]?.closed).toBe(false);
		// the last one to leave closes the window's stream; the next one opens a new stream
		stopBanner();
		expect(sockets[0]?.closed).toBe(true);
		const stop = onPresence(() => {});
		expect(sockets).toHaveLength(2);
		stop();
	} finally {
		for (const key of Object.keys(globals) as (keyof typeof globals)[]) {
			const descriptor = descriptors[key];
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});

// #2509: the daemon is away while Fishcut is updated. The Tailscale address answers all that time, so the first new
// try fails with an answer, and the page has to go on trying.
test("a page that had a WebSocket keeps trying until the daemon is back, and closes only for a project that is not open", async () => {
	const sockets: Socket[] = [];
	const timers: { run: () => void; ms: number }[] = [];
	class Socket {
		onmessage?: (e: MessageEvent<string>) => void;
		onclose?: () => void;
		constructor(readonly url: URL) {
			sockets.push(this);
		}
		close() {}
	}
	let answer: () => Response = () => new Response(null, { status: 502 });
	const globals = {
		window: new EventTarget(),
		location: new URL("https://workspace.test/"),
		WebSocket: Socket,
		EventSource: class {
			constructor() {
				throw new Error("the page fell back to an event stream");
			}
		},
		fetch: async () => answer(),
		setTimeout: (run: () => void, ms: number) => timers.push({ run, ms }),
		clearTimeout: () => {},
	};
	const descriptors = Object.getOwnPropertyDescriptors(globalThis);
	for (const [key, value] of Object.entries(globals))
		Object.defineProperty(globalThis, key, { configurable: true, value });
	const last = () => sockets.at(-1) as Socket;
	/** The wait set by the last failure, then its end. The 5 s handshake limits are not waits. */
	const waitOver = () => {
		const wait = timers.filter((t) => t.ms !== 5000).at(-1);
		wait?.run();
		return wait?.ms;
	};
	const hello = () =>
		last().onmessage?.(
			new MessageEvent("message", {
				data: JSON.stringify({ event: "hello", data: {} }),
			}),
		);
	const settled = async () => {
		for (let i = 0; i < 10; i++) await Promise.resolve();
	};
	try {
		const feed = windowEvents("/api/projects/p1/events");
		const seen: string[] = [];
		feed.addEventListener("hello", () => seen.push("hello"));
		feed.addEventListener("closed", () => seen.push("closed"));
		feed.onerror = () => seen.push("away");
		hello();
		last().onclose?.();
		const waits = [waitOver()];
		for (let i = 0; i < 5; i++) {
			last().onclose?.();
			await settled();
			waits.push(waitOver());
		}
		expect(waits).toEqual([1000, 2000, 4000, 8000, 10_000, 10_000]);
		expect(seen).not.toContain("closed");
		hello();
		expect(seen.at(-1)).toBe("hello");
		// back, but without this project: that is a close
		answer = () =>
			Response.json(
				{
					ok: false,
					error: {
						code: "project_not_open",
						message: "not open",
						retryable: false,
						next_command: null,
						next_argv: null,
					},
				},
				{ status: 404 },
			);
		last().onclose?.();
		expect(waitOver()).toBe(1000);
		last().onclose?.();
		await settled();
		await new Promise((resolve) => setImmediate(resolve));
		expect(seen.at(-1)).toBe("closed");
		feed.close();
	} finally {
		for (const key of Object.keys(globals) as (keyof typeof globals)[]) {
			const descriptor = descriptors[key];
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});
