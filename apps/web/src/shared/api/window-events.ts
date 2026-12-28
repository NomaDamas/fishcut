// On a desktop, WebSockets keep window notifications off the browser's small
// HTTP/1 fetch pool. Scoped phone listeners, and non-browser callers, keep SSE.
import { DaemonError, daemon } from "./daemon.ts";

type Events = Pick<EventTarget, "addEventListener"> & {
	close(): void;
	onerror: ((e: Event) => void) | null;
};

export function windowEvents(path: string): Events {
	if (typeof window === "undefined" || location.pathname !== "/")
		return new SteadyEventSource(path, { withCredentials: true });
	return new WindowEvents(path);
}

/** The wait before try `n` (0, 1, ...) to connect again: 1 s, 2 s, 4 s, 8 s, then every 10 s for as long as it takes. */
const retryDelay = (n: number) => Math.min(1000 * 2 ** n, 10_000);

/** A page hidden this long may hold a connection the system cut without telling it (a phone that slept). */
const DOUBT_AFTER_MS = 30_000;

/**
 * An `EventSource` that does not give up (#2509). The browser's own stops for good on any answer that is not a stream,
 * such as the 502 of the Tailscale address while the daemon restarts; this one opens another.
 */
class SteadyEventSource implements Events {
	onerror: ((e: Event) => void) | null = null;
	#listeners: [string, EventListenerOrEventListenerObject | null][] = [];
	#source: EventSource | undefined;
	#retry: ReturnType<typeof setTimeout> | undefined;
	#tries = 0;
	constructor(
		private path: string,
		private init?: EventSourceInit,
	) {
		this.#open();
	}
	#open() {
		const source = new EventSource(this.path, this.init);
		this.#source = source;
		for (const [type, listener] of this.#listeners)
			source.addEventListener(type, listener as EventListener);
		source.onopen = () => {
			this.#tries = 0;
		};
		source.onerror = (e) => {
			if (source !== this.#source) return;
			this.onerror?.(e);
			if (source.readyState !== EventSource.CLOSED) return; // the browser connects again
			clearTimeout(this.#retry);
			this.#retry = setTimeout(() => this.#open(), retryDelay(this.#tries++));
		};
	}
	addEventListener(
		type: string,
		listener: EventListenerOrEventListenerObject | null,
	) {
		this.#listeners.push([type, listener]);
		this.#source?.addEventListener(type, listener as EventListener);
	}
	close() {
		clearTimeout(this.#retry);
		this.#source?.close();
		this.#source = undefined;
	}
}

/** What the presence stream tells a window: `hello` (the daemon's build, sent at every connect) and `projects_changed`. */
export type PresenceEvent = "hello" | "projects_changed";

const presenceListeners = new Set<
	(type: PresenceEvent, data: unknown) => void
>();
let presenceStream: Events | undefined;

/**
 * Listens to the window's presence stream (#1014). The daemon counts every stream as an open window, so a window holds
 * one, shared by all that listen here, and closes it when the last one leaves. `hello` comes again after every
 * reconnect, so a listener that keeps something the stream's events change reads it again then: events sent while the
 * stream was down are gone. Returns the function that stops listening.
 */
export function onPresence(
	listener: (type: PresenceEvent, data: unknown) => void,
): () => void {
	presenceListeners.add(listener);
	if (!presenceStream) {
		const stream = windowEvents(daemon.presenceUrl);
		for (const type of ["hello", "projects_changed"] as const)
			stream.addEventListener(type, (e) => {
				let data: unknown;
				try {
					data = JSON.parse((e as MessageEvent<string>).data);
				} catch {
					data = undefined;
				}
				for (const l of [...presenceListeners]) l(type, data);
			});
		presenceStream = stream;
	}
	return () => {
		presenceListeners.delete(listener);
		if (presenceListeners.size === 0) {
			presenceStream?.close();
			presenceStream = undefined;
		}
	};
}

class WindowEvents extends EventTarget implements Events {
	onerror: ((e: Event) => void) | null = null;
	#closed = false;
	#socket?: WebSocket;
	#retry?: ReturnType<typeof setTimeout>;
	#handshake?: ReturnType<typeof setTimeout>;
	#fallback?: () => void;
	#tries = 0;
	#hiddenAt: number | undefined;
	/** A `hello` came over a WebSocket on this page: the address takes them, so a failed one means the daemon is away. */
	static #upgrades = false;
	constructor(private path: string) {
		super();
		globalThis.document?.addEventListener("visibilitychange", this.#seen);
		window.addEventListener("online", this.#wake);
		window.addEventListener("pagehide", this.#suspend);
		window.addEventListener("pageshow", this.#restore);
		this.#connect();
	}
	#send = (type: string, data: unknown) => {
		if (!this.#closed)
			this.dispatchEvent(
				new MessageEvent(type, { data: JSON.stringify(data) }),
			);
	};
	#connect() {
		if (this.#closed) return;
		try {
			const url = new URL(this.path, location.origin);
			url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
			const socket = new WebSocket(url);
			this.#socket = socket;
			let received = false;
			// An intermediary can accept TCP without ever completing an upgrade or sending hello.
			this.#handshake = setTimeout(() => {
				if (this.#socket !== socket || this.#closed) return;
				this.#socket = undefined;
				socket.close();
				this.#missed();
			}, 5000);
			socket.onmessage = (e) => {
				if (this.#closed || socket !== this.#socket) return;
				const event = JSON.parse(e.data) as { event: string; data: unknown };
				clearTimeout(this.#handshake);
				received = true;
				WindowEvents.#upgrades = true;
				this.#tries = 0;
				this.#send(event.event, event.data);
			};
			socket.onclose = () => {
				if (this.#closed || socket !== this.#socket) return;
				clearTimeout(this.#handshake);
				this.#socket = undefined;
				if (received) {
					this.onerror?.(new Event("error"));
					this.#later();
				} else this.#missed();
			};
		} catch {
			this.#legacy();
		}
	}
	#later() {
		clearTimeout(this.#retry);
		this.#retry = setTimeout(
			() => {
				this.#retry = undefined;
				this.#connect();
			},
			retryDelay(this.#tries++),
		);
	}
	/**
	 * A connection that ended before its `hello`. On an address that never took a WebSocket the older streams are the
	 * way in. On one that did, the daemon is away (it restarts after an update, #2509): try again until it is back,
	 * unless it is back and does not have this project open any more.
	 */
	#missed() {
		if (!WindowEvents.#upgrades) {
			this.#legacy();
			return;
		}
		this.onerror?.(new Event("error"));
		this.#later();
		const project = /^\/api\/projects\/([^/]+)\/events$/.exec(this.path)?.[1];
		if (!project) return;
		void daemon.getProject(decodeURIComponent(project)).catch((e) => {
			if (e instanceof DaemonError && e.code === "project_not_open")
				this.#send("closed", {});
		});
	}
	/** The page is looked at again, or the network is back: do not sit out the rest of a wait. */
	#wake = () => {
		if (this.#closed || this.#retry === undefined) return;
		clearTimeout(this.#retry);
		this.#retry = undefined;
		this.#tries = 0;
		this.#connect();
	};
	#seen = () => {
		if (document.hidden) {
			this.#hiddenAt = Date.now();
			return;
		}
		const away = Date.now() - (this.#hiddenAt ?? Date.now());
		this.#hiddenAt = undefined;
		if (this.#retry !== undefined) this.#wake();
		else if (this.#socket && away >= DOUBT_AFTER_MS) {
			const old = this.#socket;
			this.#socket = undefined;
			clearTimeout(this.#handshake);
			old.close();
			this.#connect();
		}
	};
	#legacy() {
		if (this.#closed) return;
		this.#fallback =
			this.path === daemon.presenceUrl
				? legacyPresence(this.#send)
				: legacyProject(this.path, this.#send, () =>
						this.onerror?.(new Event("error")),
					);
	}
	#suspend = () => {
		clearTimeout(this.#retry);
		this.#retry = undefined;
		clearTimeout(this.#handshake);
		const socket = this.#socket;
		this.#socket = undefined;
		socket?.close();
		this.#fallback?.();
		this.#fallback = undefined;
	};
	#restore = (event: PageTransitionEvent) => {
		if (event.persisted) this.#connect();
	};
	close() {
		this.#closed = true;
		window.removeEventListener("pagehide", this.#suspend);
		window.removeEventListener("pageshow", this.#restore);
		window.removeEventListener("online", this.#wake);
		globalThis.document?.removeEventListener("visibilitychange", this.#seen);
		this.#suspend();
	}
}

// Previous daemons and proxies that decline upgrades: keep a single presence
// SSE across windows. All windows still read the actual daemon build; `projects_changed` reaches only the window that
// owns the stream (the others keep the list current with the focus re-read). An owner
// stays present when minimized; its replacement takes over on close.
function legacyPresence(send: (type: string, data: unknown) => void) {
	const hello = (data: unknown) => send("hello", data);
	const key = "fishcut-presence-owner";
	const id = Math.random().toString(36).slice(2);
	let source: Events | undefined;
	let stopped = false;
	const abort = new AbortController();
	const open = () => {
		if (stopped || source) return;
		source = new SteadyEventSource(daemon.presenceUrl);
		const data = (e: Event) => JSON.parse((e as MessageEvent<string>).data);
		source.addEventListener("hello", (e) => hello(data(e)));
		// only the window that owns this stream hears of a change; the others read the list when they get the focus
		source.addEventListener("projects_changed", (e) =>
			send("projects_changed", data(e)),
		);
	};
	const close = () => {
		source?.close();
		source = undefined;
	};
	const build = () => {
		void fetch("/health", { signal: abort.signal })
			.then((r) => (r.ok ? r.json() : undefined))
			.then((data) => {
				if (!stopped && data) hello(data);
			})
			.catch(() => {});
	};
	build();
	window.addEventListener("focus", build);
	let stopOwner: () => void;
	if (navigator.locks) {
		let release = () => {};
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		void navigator.locks
			.request(key, { signal: abort.signal }, async () => {
				if (stopped) return;
				open();
				await released;
				close();
			})
			.catch(() => {});
		stopOwner = release;
	} else {
		// A renewable same-origin lease covers browsers without Web Locks. A
		// storage event resolves concurrent claimants including after a crash.
		const elect = () => {
			if (stopped) return;
			try {
				const [owner, until] = (localStorage.getItem(key) ?? "").split(":");
				if (owner !== id && Number(until) > Date.now()) {
					close();
					return;
				}
				localStorage.setItem(key, `${id}:${Date.now() + 120_000}`);
				open();
			} catch {
				// Storage disabled: avoid one permanent stream in every child.
				if (!window.opener || window.opener.closed) open();
			}
		};
		const changed = (e: StorageEvent) => {
			if (e.key === key) elect();
		};
		elect();
		window.addEventListener("storage", changed);
		const timer = setInterval(elect, 30_000);
		stopOwner = () => {
			clearInterval(timer);
			window.removeEventListener("storage", changed);
			try {
				if (localStorage.getItem(key)?.startsWith(`${id}:`))
					localStorage.removeItem(key);
			} catch {}
		};
	}
	const stop = () => {
		stopped = true;
		abort.abort();
		stopOwner();
		close();
		window.removeEventListener("focus", build);
	};
	return stop;
}

function legacyProject(
	path: string,
	send: (type: string, data: unknown) => void,
	error: () => void,
) {
	const id = decodeURIComponent(path.split("/")[3] ?? "");
	let stopped = false,
		busy = false,
		last: string | undefined;
	// A closed background project must disappear even when no browser grant
	// for a new event stream is available. Ordinary fetches release their slot.
	const read = async (force = false) => {
		if (stopped || busy) return;
		busy = true;
		try {
			const { project } = await daemon.getProject(id);
			if (stopped) return;
			const stamp = project.base_revision ?? String(project.revision);
			if (force || last !== stamp) {
				last = stamp;
				send("hello", { id, revision: project.revision, base_revision: last });
			}
		} catch (e) {
			if (!stopped) {
				last = undefined;
				if (e instanceof DaemonError && e.code === "project_not_open")
					send("closed", {});
				else error();
			}
		} finally {
			busy = false;
		}
	};
	let source: EventSource | undefined;
	let release: (() => void) | undefined;
	let claiming = false;
	// Only the focused editor needs fine-grained drag/draft notifications.
	// A browser that cannot arbitrate that extra legacy connection still polls.
	const focus = () => {
		if (stopped) return;
		void read(true);
		claim();
	};
	const claim = () => {
		if (!navigator.locks || claiming || !document.hasFocus()) return;
		claiming = true;
		void navigator.locks
			.request(
				"fishcut-project-events",
				{ ifAvailable: true },
				async (lock) => {
					if (!lock || stopped || !document.hasFocus()) return;
					source = new EventSource(path);
					for (const type of [
						"hello",
						"committed",
						"draft_written",
						"draft_leftover",
						"updated",
						"gesture_canceled",
						"phone_permissions",
						"video_channel",
						"job",
						"closed",
					])
						source.addEventListener(type, (e) => {
							if (!stopped) send(type, JSON.parse(e.data));
						});
					await new Promise<void>((resolve) => {
						release = resolve;
					});
					source?.close();
					source = undefined;
					release = undefined;
				},
			)
			.catch(() => {})
			.finally(() => {
				claiming = false;
			});
	};
	const blur = () => release?.();
	focus();
	window.addEventListener("focus", focus);
	window.addEventListener("blur", blur);
	const timer = setInterval(() => {
		if (source?.readyState !== EventSource.OPEN) {
			void read();
			claim();
		}
	}, 2000);
	return () => {
		stopped = true;
		clearInterval(timer);
		blur();
		window.removeEventListener("focus", focus);
		window.removeEventListener("blur", blur);
	};
}
