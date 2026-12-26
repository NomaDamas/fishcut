import { useEffect, useState } from "react";

/** How often the window got the focus back: an effect that depends on it reads again then. */
export function useFocusRevision(): number {
	const [revision, setRevision] = useState(0);
	useEffect(() => {
		const onFocus = () => setRevision((n) => n + 1);
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, []);
	return revision;
}
