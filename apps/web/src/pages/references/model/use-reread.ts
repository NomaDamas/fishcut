// The agent, the terminal and another window change the same data, and the daemon sends no notice of it (#2660): what
// is on screen is read again now and then, and when the window is shown again. An answer of the AI dock is read for at
// once (`ui/ReferencesPage.tsx`). Only this computer's daemon is read: no service is asked.
import { useEffect } from "react";
import { LISTS_REST_MS } from "@/entities/reference";

/** `read` must settle and report its own failure. */
export function useReread(read: () => Promise<unknown>) {
	useEffect(() => {
		let reading = false;
		const again = () => {
			if (document.hidden || reading) return;
			reading = true;
			void read().finally(() => {
				reading = false;
			});
		};
		const timer = setInterval(again, LISTS_REST_MS);
		document.addEventListener("visibilitychange", again);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", again);
		};
	}, [read]);
}

/** The answer on screen when the new one says the same, so nothing draws again. */
export const unchanged = <T>(now: T, next: T): T =>
	JSON.stringify(now) === JSON.stringify(next) ? now : next;
