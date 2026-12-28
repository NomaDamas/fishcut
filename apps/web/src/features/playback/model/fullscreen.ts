// 전체 화면 미리보기 (glossary, CapCut식 full-screen preview, #1639): the preview's picture on the whole screen. Pure view
// state like Playback: the document, the history and the playhead never see it. The browser's Fullscreen API puts the
// preview area (the element `attach` was given) on the screen, so the canvas, its compositor and the sound are the very
// ones that were drawing a moment ago: nothing is re-created going in or out, and playback runs on across both.
// - When native fullscreen is unavailable or refused, the attached preview may supply an accessible viewport overlay.
// - Native `active` is read back from the browser's `fullscreenchange`, never set by asking: the browser, the OS and the
//   desktop shell (the window's own full screen, a lost display) can end it without us.
// - Esc: a real browser takes Esc itself and the page never hears it; where it does arrive (a test's key press, a shell
//   that passes it on) the capture listener here ends it first, so the selection is not cleared by the same key.
// - `controls` (the play button, the time bar, the exit button) show on any activity (pointer, key, touch) and hide
//   FULLSCREEN_IDLE_MS after the last, unless a pointer rests on them or a keyboard focus is in them (`hold`).
// - Test hook the model writes on the attached element: data-controls ("shown" or "hidden"; data-fullscreen is Preview's).
import { Store } from "@/shared/lib";

/** How long the controls stay after the last activity. */
export const FULLSCREEN_IDLE_MS = 2500;

/** What counts as activity that brings the controls back (capture phase, so a handler that stops it still counts). */
const ACTIVITY = [
	"pointermove",
	"pointerdown",
	"keydown",
	"wheel",
	"touchstart",
];

/** The key of 전체 화면 미리보기: Ctrl+Shift+F (CapCut for Windows), ⇧⌘F on a Mac. Exactly one of ⌘ and Ctrl: ⌃⌘F is the
 * system's own window full screen (the desktop app's View menu), which is a different thing and keeps working. `code`,
 * not `key`: Shift and a Korean layout both change `key`. */
export function isFullscreenShortcut(e: {
	readonly code: string;
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
	readonly shiftKey: boolean;
	readonly altKey: boolean;
}): boolean {
	return (
		e.code === "KeyF" && e.shiftKey && !e.altKey && e.metaKey !== e.ctrlKey
	);
}

/** The keys the editor still takes while the preview is full screen (play, step); every edit key waits. */
export function keepsWorkingInFullscreen(e: {
	readonly code: string;
	readonly key: string;
	readonly metaKey: boolean;
	readonly ctrlKey: boolean;
	readonly altKey: boolean;
}): boolean {
	if (e.metaKey || e.ctrlKey || e.altKey) return false;
	return e.code === "Space" || e.key === "ArrowLeft" || e.key === "ArrowRight";
}

/** The part of an element that goes full screen. */
export type FullscreenElement = Pick<
	HTMLElement,
	"requestFullscreen" | "focus" | "dataset"
>;

/** The part of the page's window this uses (a test hands in a fake one). */
export interface FullscreenWindow {
	readonly document: {
		readonly fullscreenEnabled: boolean;
		readonly fullscreenElement: Element | null;
		readonly activeElement: Element | null;
		exitFullscreen(): Promise<void>;
		addEventListener(type: "fullscreenchange", listener: () => void): void;
		removeEventListener(type: "fullscreenchange", listener: () => void): void;
	};
	addEventListener(
		type: string,
		listener: (e: Event) => void,
		capture: boolean,
	): void;
	removeEventListener(
		type: string,
		listener: (e: Event) => void,
		capture: boolean,
	): void;
	setTimeout(callback: () => void, ms: number): number;
	clearTimeout(handle: number): void;
}

export type ControlsHold = "pointer" | "focus";

export class PreviewFullscreen {
	/** True while the browser's full-screen element is the attached one. */
	readonly active = new Store(false);
	/** True when the page can go full screen (a preview is attached and the browser allows it). */
	readonly available = new Store(false);
	/** The controls show. */
	readonly controls = new Store(true);
	#target: FullscreenElement | null = null;
	#timer: number | undefined;
	#openViewport: (() => () => void) | undefined;
	#closeViewport: (() => void) | undefined;
	#request = 0;
	readonly #holds = new Set<ControlsHold>();
	#returnTo: Element | null = null;

	constructor(private readonly win: FullscreenWindow = window) {}

	/** Registers the element that goes full screen and starts listening; the returned function undoes it. */
	attach(
		target: FullscreenElement,
		openViewport?: () => () => void,
	): () => void {
		const doc = this.win.document;
		this.#target = target;
		this.#openViewport = openViewport;
		const onChange = () => this.#sync();
		const onKey = (e: Event) => {
			const key = e as KeyboardEvent;
			if (key.key !== "Escape" || !this.active.get()) return;
			key.preventDefault();
			key.stopImmediatePropagation();
			void this.exit();
		};
		const onActivity = () => this.poke();
		doc.addEventListener("fullscreenchange", onChange);
		this.win.addEventListener("keydown", onKey, true);
		for (const type of ACTIVITY)
			this.win.addEventListener(type, onActivity, true);
		this.available.set(
			Boolean(
				openViewport ||
					(doc.fullscreenEnabled &&
						typeof target.requestFullscreen === "function"),
			),
		);
		this.#sync();
		return () => {
			doc.removeEventListener("fullscreenchange", onChange);
			this.win.removeEventListener("keydown", onKey, true);
			for (const type of ACTIVITY)
				this.win.removeEventListener(type, onActivity, true);
			// the element leaves the page with the editor: the browser ends full screen itself, this just makes sure
			this.#request++;
			this.#closeViewport?.();
			this.#closeViewport = undefined;
			this.#openViewport = undefined;
			if (doc.fullscreenElement === (target as unknown))
				void doc.exitFullscreen().catch(() => {});
			this.#clearTimer();
			this.#holds.clear();
			this.#target = null;
			this.available.set(false);
			this.active.set(false);
		};
	}

	/** Prefer native fullscreen on a gesture, then use the attached viewport if the browser refused. */
	async enter(): Promise<void> {
		const target = this.#target;
		if (!target || !this.available.get() || this.active.get()) return;
		// where the focus was when it was asked for: by the time the browser says "full screen" it has left the page
		this.#returnTo = this.win.document.activeElement;
		const request = ++this.#request;
		if (
			this.win.document.fullscreenEnabled &&
			typeof target.requestFullscreen === "function"
		) {
			try {
				await target.requestFullscreen({ navigationUI: "hide" });
				if (
					request !== this.#request &&
					this.win.document.fullscreenElement === (target as unknown)
				)
					await this.win.document.exitFullscreen();
				return;
			} catch {
				// A browser can expose the API and still refuse fullscreen for this element.
				if (request !== this.#request) return;
			}
		}
		if (this.#openViewport) {
			this.#closeViewport = this.#openViewport();
			this.#sync();
		} else this.#returnTo = null;
	}

	async exit(): Promise<void> {
		this.#request++;
		if (this.#closeViewport) {
			this.#closeViewport();
			this.#closeViewport = undefined;
			this.#sync();
			return;
		}
		// the document, not `active`: the element is on the screen a moment before `fullscreenchange` says so
		if (
			!this.#target ||
			this.win.document.fullscreenElement !== (this.#target as unknown)
		)
			return;
		try {
			await this.win.document.exitFullscreen();
		} catch {
			// already out
		}
	}

	toggle(): Promise<void> {
		return this.active.get() ? this.exit() : this.enter();
	}

	/** Activity: show the controls and start the idle time again. */
	poke(): void {
		if (!this.active.get()) return;
		this.#showControls(true);
		this.#arm();
	}

	/** A pointer rests on the controls or a keyboard focus is in them: they stay until it ends. */
	hold(kind: ControlsHold, on: boolean): void {
		if (on) this.#holds.add(kind);
		else this.#holds.delete(kind);
		if (!this.active.get()) return;
		if (on) {
			this.#clearTimer();
			this.#showControls(true);
		} else this.poke();
	}

	#sync(): void {
		const doc = this.win.document;
		const target = this.#target;
		const on =
			target !== null &&
			(this.#closeViewport !== undefined ||
				doc.fullscreenElement === (target as unknown));
		if (on === this.active.get()) return;
		if (on) {
			this.#returnTo ??= doc.activeElement;
			this.active.set(true);
			this.poke();
			// the keys of this window go to the preview, not to a button that is out of sight under it
			target.focus({ preventScroll: true });
		} else {
			this.active.set(false);
			this.#clearTimer();
			this.#holds.clear();
			if (target) {
				delete target.dataset.controls;
			}
			const back = this.#returnTo;
			this.#returnTo = null;
			if (back?.isConnected && "focus" in back)
				(back as HTMLElement).focus({ preventScroll: true });
		}
	}

	#showControls(shown: boolean): void {
		this.controls.set(shown);
		if (this.#target)
			this.#target.dataset.controls = shown ? "shown" : "hidden";
	}

	#arm(): void {
		this.#clearTimer();
		if (this.#holds.size > 0) return;
		this.#timer = this.win.setTimeout(() => {
			this.#timer = undefined;
			if (this.active.get() && this.#holds.size === 0)
				this.#showControls(false);
		}, FULLSCREEN_IDLE_MS);
	}

	#clearTimer(): void {
		if (this.#timer !== undefined) this.win.clearTimeout(this.#timer);
		this.#timer = undefined;
	}
}
