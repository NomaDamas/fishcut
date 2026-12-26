// Runs one hook over time without a page. React's `useState`, `useReducer`, `useRef`, `useMemo`, `useCallback` and
// `useEffect` ask the dispatcher of the render that is going on (`H`); this is one for a single hook, there only while that
// hook is called.
// It is for the models a page is drawn from (`use-discovery.ts`): what comes of an answer that is late, lost or out of
// order. What a person sees of it is the browser tests' to say.
import * as React from "react";

interface Cell {
	value?: unknown;
	deps?: readonly unknown[] | undefined;
	clean?: (() => void) | undefined;
}
const internals = (
	React as unknown as {
		__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: {
			H: unknown;
		};
	}
).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

const same = (a: Cell["deps"], b: Cell["deps"]) =>
	!!a &&
	!!b &&
	a.length === b.length &&
	a.every((value, i) => Object.is(value, b[i]));

/**
 * React draws what a press changes at once, and what an answer changes in a later task, so another answer may come
 * between the two: `setTimeout` as `draw` is for a test of that.
 */
export function runHook<T>(
	hook: () => T,
	draw: (render: () => void) => void = queueMicrotask,
) {
	const cells: Cell[] = [];
	let at = 0;
	let effects: (() => void)[] = [];
	let due = false;
	let over = false;
	let current: T;
	const next = (make: () => unknown): Cell => {
		const cell = cells[at] ?? { value: make() };
		cells[at++] = cell;
		return cell;
	};
	const render = () => {
		due = false;
		if (over) return;
		at = 0;
		const outer = internals.H;
		internals.H = dispatcher;
		try {
			current = hook();
		} finally {
			internals.H = outer;
		}
		const run = effects;
		effects = [];
		for (const effect of run) effect();
	};
	const useMemo = (make: () => unknown, deps?: readonly unknown[]) => {
		const cell = next(() => undefined);
		if (!same(cell.deps, deps)) Object.assign(cell, { value: make(), deps });
		return cell.value;
	};
	const useState = (first: unknown) => {
		const cell = next(() => {
			const state = {
				now: typeof first === "function" ? first() : first,
				set(to: unknown) {
					const now = typeof to === "function" ? to(state.now) : to;
					if (Object.is(now, state.now)) return;
					state.now = now;
					if (due) return;
					due = true;
					draw(render);
				},
			};
			return state;
		});
		const state = cell.value as { now: unknown; set(to: unknown): void };
		return [state.now, state.set] as const;
	};
	const dispatcher = {
		useState,
		useReducer(
			step: (now: unknown, event: unknown) => unknown,
			first: unknown,
		) {
			const [now, set] = useState(first);
			const send = (event: unknown) => set((was: unknown) => step(was, event));
			return [now, useMemo(() => send, [])];
		},
		useRef: (first: unknown) => next(() => ({ current: first })).value,
		useMemo,
		useCallback: (call: unknown, deps?: readonly unknown[]) =>
			useMemo(() => call, deps),
		useEffect(
			// biome-ignore lint/suspicious/noConfusingVoidType: what an effect may give back
			effect: () => void | (() => void),
			deps?: readonly unknown[],
		) {
			const cell = next(() => undefined);
			if (same(cell.deps, deps)) return;
			cell.deps = deps;
			effects.push(() => {
				cell.clean?.();
				cell.clean = effect() ?? undefined;
			});
		},
	};
	render();
	return {
		/** What the hook gave back when it last ran. */
		now: (): T => current,
		/** The page is gone. */
		end() {
			over = true;
			for (const cell of cells) cell.clean?.();
		},
	};
}

/** Waits until it is so, and says what was waited for when it never is. */
export async function until(check: () => boolean, what: string) {
	const end = Date.now() + 4000;
	while (!check()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await Bun.sleep(2);
	}
}
