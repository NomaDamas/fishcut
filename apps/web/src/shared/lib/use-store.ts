// A store's React hook (store.ts).
import { useSyncExternalStore } from "react";
import type { Store } from "./store.ts";

export function useStore<T>(store: Store<T>): T {
	return useStoreValue(store, (value) => value);
}

/** Subscribe only to the part of a store used by this component. */
export function useStoreValue<T, V>(
	store: Store<T>,
	select: (value: T) => V,
): V {
	const get = () => select(store.get());
	// the same value for a static render (tests draw a control without a DOM)
	return useSyncExternalStore(store.subscribe, get, get);
}
