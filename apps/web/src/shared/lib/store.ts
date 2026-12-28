// A small observable value. Stores hold view state (playback position, selection) and the daemon's mirror of a
// project; the document itself is only ever replaced by what the daemon sends. The React hook is use-store.ts, apart
// so that the page's early theme script (app/theme-early.ts, through theme.ts) does not carry React.

export class Store<T> {
	#value: T;
	readonly #listeners = new Set<() => void>();

	constructor(initial: T) {
		this.#value = initial;
	}

	get(): T {
		return this.#value;
	}

	set(next: T | ((prev: T) => T)): void {
		const value =
			typeof next === "function" ? (next as (prev: T) => T)(this.#value) : next;
		if (Object.is(value, this.#value)) return;
		this.#value = value;
		for (const l of this.#listeners) l();
	}

	subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	};
}
