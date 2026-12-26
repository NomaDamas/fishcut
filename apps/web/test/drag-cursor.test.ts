// The drag cursor (#1633, shared/lib/drag-cursor.ts): the newest hold shows, holds end in any order, a hold ends by
// itself on a pointer up, a pointer cancel or the window's own blur, and an element's blur (it does not reach the
// window) does not end it. The page is a fake root and a plain event target.
import { describe, expect, test } from "bun:test";
import { dragCursors } from "../src/shared/lib/drag-cursor.ts";

function page() {
	const root = { dataset: {} as Record<string, string | undefined> };
	const win = new EventTarget();
	return { root, win, hold: dragCursors(() => ({ root, window: win })) };
}

describe("holding a cursor over the page", () => {
	test("sets the root's data attribute until released, and releasing twice changes nothing", () => {
		const { root, hold } = page();
		const release = hold("grabbing");
		expect(root.dataset.dragCursor).toBe("grabbing");
		release();
		expect(root.dataset.dragCursor).toBeUndefined();
		release();
		expect(root.dataset.dragCursor).toBeUndefined();
	});

	test("the newest hold shows and the one before comes back, in whatever order they end", () => {
		const { root, hold } = page();
		const a = hold("grabbing");
		const b = hold("ew-resize");
		const c = hold("grabbing");
		expect(root.dataset.dragCursor).toBe("grabbing");
		a();
		// the oldest ending must not bring the middle one up over the newest
		expect(root.dataset.dragCursor).toBe("grabbing");
		c();
		expect(root.dataset.dragCursor).toBe("ew-resize");
		b();
		expect(root.dataset.dragCursor).toBeUndefined();
	});

	test("a pointer up, a pointer cancel or the window's blur ends the hold by itself", () => {
		for (const type of ["pointerup", "pointercancel", "blur"]) {
			const { root, win, hold } = page();
			hold("col-resize");
			expect(root.dataset.dragCursor).toBe("col-resize");
			win.dispatchEvent(new Event(type));
			expect(root.dataset.dragCursor).toBeUndefined();
			hold("ns-resize");
			expect(root.dataset.dragCursor).toBe("ns-resize");
			win.dispatchEvent(new Event(type));
			expect(root.dataset.dragCursor).toBeUndefined();
		}
	});

	test("listens for the pointer ending in the capture phase and for blur only uncaptured, so an element's blur does not end it", () => {
		const { root, win, hold } = page();
		// an element's blur reaches the window only in the capture phase; the fake window has no tree to dispatch
		// through, so the check is how the hold registers its listeners
		const seen: { type: string; capture: boolean }[] = [];
		const add = win.addEventListener.bind(win);
		win.addEventListener = ((type: string, fn: unknown, capture?: unknown) => {
			seen.push({ type, capture: capture === true });
			return add(type, fn as EventListener, capture as boolean);
		}) as typeof win.addEventListener;
		hold("grabbing");
		expect(seen.find((s) => s.type === "blur")?.capture).toBe(false);
		expect(seen.find((s) => s.type === "pointerup")?.capture).toBe(true);
		expect(root.dataset.dragCursor).toBe("grabbing");
	});

	test("an ended hold leaves no listener behind", () => {
		const { win, hold } = page();
		const added: string[] = [];
		const removed: string[] = [];
		const add = win.addEventListener.bind(win);
		const remove = win.removeEventListener.bind(win);
		win.addEventListener = ((type: string, fn: unknown, capture?: unknown) => {
			added.push(type);
			return add(type, fn as EventListener, capture as boolean);
		}) as typeof win.addEventListener;
		win.removeEventListener = ((
			type: string,
			fn: unknown,
			capture?: unknown,
		) => {
			removed.push(type);
			return remove(type, fn as EventListener, capture as boolean);
		}) as typeof win.removeEventListener;
		hold("grabbing")();
		expect(added.sort()).toEqual(removed.sort());
	});
});
