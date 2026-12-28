// 전체 화면 미리보기 (#1639): the state model and the keys, without a browser. A fake window stands for the page: its
// document holds the full-screen element and fires `fullscreenchange`, its timers run when the test says. The real thing
// (the Fullscreen API, the picture's fit, the controls on screen) is fullscreen.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	FULLSCREEN_IDLE_MS,
	type FullscreenElement,
	type FullscreenWindow,
	isFullscreenShortcut,
	keepsWorkingInFullscreen,
	PreviewFullscreen,
} from "../src/features/playback/model/fullscreen.ts";
import { Playback } from "../src/features/playback/model/playback.ts";
import { FullscreenBar } from "../src/widgets/preview/ui/FullscreenBar.tsx";
import { Transport } from "../src/widgets/transport/ui/Transport.tsx";

type Listener = (e: Event) => void;

class FakePage {
	fullscreenElement: unknown = null;
	activeElement: unknown = null;
	fullscreenEnabled = true;
	readonly #listeners = new Map<string, Set<Listener>>();
	readonly #timers = new Map<number, { at: number; run: () => void }>();
	#now = 0;
	#next = 1;
	/** The element the test hands in; requesting full screen makes it the page's full-screen element. */
	target = {
		dataset: {} as DOMStringMap,
		focused: 0,
		refuse: false,
		requestFullscreen: async () => {
			if (this.target.refuse) throw new TypeError("not allowed");
			this.fullscreenElement = this.target;
			this.fire("fullscreenchange");
		},
		focus() {
			this.focused++;
		},
	};
	exited = 0;

	readonly win: FullscreenWindow;

	constructor() {
		const self = this;
		this.win = {
			document: {
				get fullscreenEnabled() {
					return self.fullscreenEnabled;
				},
				get fullscreenElement() {
					return self.fullscreenElement as Element | null;
				},
				get activeElement() {
					return self.activeElement as Element | null;
				},
				exitFullscreen: async () => {
					this.exited++;
					this.fullscreenElement = null;
					this.fire("fullscreenchange");
				},
				addEventListener: (type, l) => this.#add(type, l as Listener),
				removeEventListener: (type, l) =>
					this.#listeners.get(type)?.delete(l as Listener),
			},
			addEventListener: (type, l) => this.#add(type, l),
			removeEventListener: (type, l) => this.#listeners.get(type)?.delete(l),
			setTimeout: (run, ms) => {
				const id = this.#next++;
				this.#timers.set(id, { at: this.#now + ms, run });
				return id;
			},
			clearTimeout: (id) => {
				this.#timers.delete(id);
			},
		};
	}

	#add(type: string, l: Listener) {
		const set = this.#listeners.get(type) ?? new Set();
		set.add(l);
		this.#listeners.set(type, set);
	}
	/** Fires `type` to its listeners; returns the event so a test reads whether it was stopped. */
	fire(type: string, init: Record<string, unknown> = {}) {
		const event = {
			type,
			stopped: false,
			prevented: false,
			preventDefault() {
				this.prevented = true;
			},
			stopImmediatePropagation() {
				this.stopped = true;
			},
			...init,
		};
		for (const l of [...(this.#listeners.get(type) ?? [])])
			if (!event.stopped) l(event as unknown as Event);
		return event;
	}
	/** Lets `ms` pass and runs the timers that came due. */
	advance(ms: number) {
		this.#now += ms;
		for (const [id, t] of [...this.#timers])
			if (t.at <= this.#now) {
				this.#timers.delete(id);
				t.run();
			}
	}
	get listening(): number {
		return [...this.#listeners.values()].reduce((n, s) => n + s.size, 0);
	}
}

function setup() {
	const page = new FakePage();
	const fs = new PreviewFullscreen(page.win);
	const detach = fs.attach(page.target as unknown as FullscreenElement);
	return { page, fs, detach };
}

test("both playbars show the frame containing the playhead and round the total duration as a length", () => {
	const playback = new Playback();
	const fullscreen = new PreviewFullscreen(new FakePage().win);
	const fps = { num: 30, den: 1 };
	for (const [duration, expected] of [
		[9_933_333, "00:00:09:28"],
		[34_000, "00:00:00:01"],
	] as const) {
		playback.setDuration(duration);
		for (const bar of [Transport, FullscreenBar]) {
			const text = renderToStaticMarkup(
				createElement(bar, { playback, fps, fullscreen }),
			).replace(/<[^>]*>/g, "");
			expect(text).toContain(`00:00:00:00 / ${expected}`);
		}
	}
});

test("the transport play button shows a loader while playback is preparing", () => {
	const playback = new Playback();
	const fullscreen = new PreviewFullscreen(new FakePage().win);
	playback.setDuration(1_000_000);
	playback.setPreparation(() => new Promise(() => {}));
	playback.play();
	const html = renderToStaticMarkup(
		createElement(Transport, {
			playback,
			fps: { num: 30, den: 1 },
			fullscreen,
		}),
	);
	expect(html).toContain('data-preparing="1"');
	// LoaderIcon's circular path is present while the transport is waiting for the first frame/audio.
	expect(html).toContain('d="M21 12a9 9 0 1 1-6.219-8.56"');
});

describe("the key (#1639)", () => {
	const key = (over: Partial<Parameters<typeof isFullscreenShortcut>[0]>) => ({
		code: "KeyF",
		metaKey: false,
		ctrlKey: false,
		shiftKey: true,
		altKey: false,
		...over,
	});

	test("Shift+Cmd+F and Shift+Ctrl+F; not F alone, not Ctrl+Cmd+F (the window's own full screen), not with Alt", () => {
		expect(isFullscreenShortcut(key({ metaKey: true }))).toBe(true);
		expect(isFullscreenShortcut(key({ ctrlKey: true }))).toBe(true);
		expect(isFullscreenShortcut(key({}))).toBe(false);
		expect(isFullscreenShortcut(key({ metaKey: true, ctrlKey: true }))).toBe(
			false,
		);
		expect(isFullscreenShortcut(key({ metaKey: true, shiftKey: false }))).toBe(
			false,
		);
		expect(isFullscreenShortcut(key({ metaKey: true, altKey: true }))).toBe(
			false,
		);
		expect(isFullscreenShortcut(key({ metaKey: true, code: "KeyG" }))).toBe(
			false,
		);
	});

	test("in full screen only Space and Left/Right keep working, never with a modifier", () => {
		const k = (code: string, key: string, over = {}) => ({
			code,
			key,
			metaKey: false,
			ctrlKey: false,
			altKey: false,
			...over,
		});
		expect(keepsWorkingInFullscreen(k("Space", " "))).toBe(true);
		expect(keepsWorkingInFullscreen(k("ArrowLeft", "ArrowLeft"))).toBe(true);
		expect(keepsWorkingInFullscreen(k("ArrowRight", "ArrowRight"))).toBe(true);
		for (const [code, key] of [
			["KeyS", "s"],
			["KeyQ", "q"],
			["KeyW", "w"],
			["Delete", "Delete"],
			["Backspace", "Backspace"],
			["KeyZ", "z"],
			["KeyV", "v"],
			["ArrowUp", "ArrowUp"],
		] as const)
			expect(keepsWorkingInFullscreen(k(code, key))).toBe(false);
		expect(keepsWorkingInFullscreen(k("KeyZ", "z", { metaKey: true }))).toBe(
			false,
		);
		expect(
			keepsWorkingInFullscreen(
				k("ArrowRight", "ArrowRight", { ctrlKey: true }),
			),
		).toBe(false);
	});
});

describe("PreviewFullscreen (#1639)", () => {
	test("asking goes full screen once the browser says so; the focus moves to the area and comes back", async () => {
		const { page, fs } = setup();
		const button = {
			isConnected: true,
			focused: 0,
			focus() {
				this.focused++;
			},
		};
		page.activeElement = button;
		expect(fs.available.get()).toBe(true);
		expect(fs.active.get()).toBe(false);
		await fs.enter();
		expect(fs.active.get()).toBe(true);
		expect(page.target.dataset.controls).toBe("shown");
		expect(page.target.focused).toBe(1);
		await fs.exit();
		expect(fs.active.get()).toBe(false);
		expect(page.target.dataset.controls).toBeUndefined();
		expect(button.focused).toBe(1);
	});

	test("the state is read from the browser: an exit the page did not ask for (the OS, the shell) is seen", async () => {
		const { page, fs } = setup();
		await fs.enter();
		page.fullscreenElement = null;
		page.fire("fullscreenchange");
		expect(fs.active.get()).toBe(false);
		// another element going full screen is not ours either
		page.fullscreenElement = {};
		page.fire("fullscreenchange");
		expect(fs.active.get()).toBe(false);
	});

	test("a refusal (no user gesture) changes nothing; no browser support leaves nothing to ask", async () => {
		const { page, fs } = setup();
		page.target.refuse = true;
		await fs.enter();
		expect(fs.active.get()).toBe(false);
		const none = new FakePage();
		none.fullscreenEnabled = false;
		const off = new PreviewFullscreen(none.win);
		off.attach(none.target as unknown as FullscreenElement);
		expect(off.available.get()).toBe(false);
		await off.enter();
		expect(off.active.get()).toBe(false);
	});

	test("a missing native API or a rejected request opens and releases the viewport", async () => {
		for (const native of [true, false]) {
			const page = new FakePage();
			page.fullscreenEnabled = native;
			page.target.refuse = true;
			const fs = new PreviewFullscreen(page.win);
			let opened = 0,
				closed = 0;
			const detach = fs.attach(
				page.target as unknown as FullscreenElement,
				() => {
					opened++;
					return () => {
						closed++;
					};
				},
			);
			await fs.enter();
			expect(fs.active.get()).toBe(true);
			expect(opened).toBe(1);
			expect(page.fullscreenElement).toBeNull();
			if (native) await fs.exit();
			detach();
			expect(closed).toBe(1);
			expect(fs.active.get()).toBe(false);
			expect(page.exited).toBe(0);
		}
	});

	test("an exit in the moment before the browser says that it is full screen ends it too", async () => {
		const { page, fs } = setup();
		// Chromium: the request is answered first, `fullscreenchange` comes with the next frame
		page.target.requestFullscreen = async () => {
			page.fullscreenElement = page.target;
		};
		await fs.enter();
		expect(fs.active.get()).toBe(false);
		await fs.exit();
		expect(page.fullscreenElement).toBeNull();
		expect(fs.active.get()).toBe(false);
		// with nothing of ours on the screen the browser is not asked
		await fs.exit();
		page.fullscreenElement = {};
		await fs.exit();
		expect(page.exited).toBe(1);
	});

	test("toggle goes in and out", async () => {
		const { fs } = setup();
		await fs.toggle();
		expect(fs.active.get()).toBe(true);
		await fs.toggle();
		expect(fs.active.get()).toBe(false);
	});

	test("Esc reaching the page ends it before any other handler, and only while full screen", async () => {
		const { page, fs } = setup();
		const idle = page.fire("keydown", { key: "Escape" });
		expect(idle.stopped).toBe(false);
		await fs.enter();
		const other = page.fire("keydown", { key: "a" });
		expect(other.stopped).toBe(false);
		expect(fs.active.get()).toBe(true);
		const esc = page.fire("keydown", { key: "Escape" });
		expect(esc.stopped).toBe(true);
		expect(esc.prevented).toBe(true);
		await Promise.resolve();
		expect(fs.active.get()).toBe(false);
	});

	test("the controls hide after the idle time, come back on activity, and stay while held", async () => {
		const { page, fs } = setup();
		await fs.enter();
		expect(fs.controls.get()).toBe(true);
		page.advance(FULLSCREEN_IDLE_MS - 1);
		expect(fs.controls.get()).toBe(true);
		page.advance(1);
		expect(fs.controls.get()).toBe(false);
		expect(page.target.dataset.controls).toBe("hidden");
		page.fire("pointermove");
		expect(fs.controls.get()).toBe(true);
		// each activity starts the idle time again
		page.advance(FULLSCREEN_IDLE_MS - 100);
		page.fire("keydown", { key: "Shift" });
		page.advance(FULLSCREEN_IDLE_MS - 100);
		expect(fs.controls.get()).toBe(true);
		page.advance(100);
		expect(fs.controls.get()).toBe(false);
		// a pointer on the controls holds them; leaving starts the time
		fs.hold("pointer", true);
		expect(fs.controls.get()).toBe(true);
		page.advance(FULLSCREEN_IDLE_MS * 3);
		expect(fs.controls.get()).toBe(true);
		fs.hold("focus", true);
		fs.hold("pointer", false);
		page.advance(FULLSCREEN_IDLE_MS * 3);
		expect(fs.controls.get()).toBe(true);
		fs.hold("focus", false);
		page.advance(FULLSCREEN_IDLE_MS);
		expect(fs.controls.get()).toBe(false);
	});

	test("outside full screen, activity does nothing and no timer is left running", async () => {
		const { page, fs } = setup();
		page.fire("pointermove");
		page.advance(FULLSCREEN_IDLE_MS * 2);
		expect(fs.controls.get()).toBe(true);
		await fs.enter();
		await fs.exit();
		page.advance(FULLSCREEN_IDLE_MS * 2);
		expect(page.target.dataset.controls).toBeUndefined();
	});

	test("detaching (the editor closes) takes full screen back and removes every listener", async () => {
		const { page, fs, detach } = setup();
		await fs.enter();
		expect(page.listening).toBeGreaterThan(0);
		detach();
		expect(page.exited).toBe(1);
		expect(fs.active.get()).toBe(false);
		expect(fs.available.get()).toBe(false);
		expect(page.listening).toBe(0);
	});
});
