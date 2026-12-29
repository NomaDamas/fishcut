// One list of the daemon's (#2660): read when the screen opens, again on `reload` (a change made here) and as
// `useReread` says. Only the newest read is taken, and `reload` settles when that one is on screen.
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/shared/lib";
import { unchanged, useReread } from "./use-reread.ts";

export function useRead<T>(read: () => Promise<T>) {
	const [data, setData] = useState<T | null>(null);
	const [error, setError] = useState<string | null>(null);
	const turn = useRef(0);
	const reader = useRef(read);
	reader.current = read;
	const newest = useRef<Promise<void> | undefined>(undefined);
	const reload = useCallback((): Promise<void> => {
		const mine = ++turn.current;
		const read = async () => {
			try {
				const next = await reader.current();
				if (mine !== turn.current) return;
				setData((now) => unchanged(now, next));
				setError(null);
			} catch (e) {
				if (mine === turn.current) setError(errorMessage(e));
			}
		};
		// one that was overtaken waits for the one that overtook it: whoever waits for it wants what is on screen
		const done: Promise<void> = read().then(() =>
			newest.current === done ? undefined : newest.current,
		);
		newest.current = done;
		return done;
	}, []);
	useEffect(() => {
		void reload();
		return () => {
			turn.current++;
		};
	}, [reload]);
	useReread(reload);
	return { data, error, reload };
}
