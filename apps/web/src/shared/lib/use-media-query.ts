// A media query as a React value (the window's width as the stylesheet sees it).
import { useCallback, useMemo, useSyncExternalStore } from "react";

export function useMediaQuery(query: string): boolean {
	const media = useMemo(() => matchMedia(query), [query]);
	const subscribe = useCallback(
		(listen: () => void) => {
			media.addEventListener("change", listen);
			return () => media.removeEventListener("change", listen);
		},
		[media],
	);
	return useSyncExternalStore(
		subscribe,
		() => media.matches,
		() => false,
	);
}
