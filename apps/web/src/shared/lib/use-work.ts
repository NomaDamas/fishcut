import { useState } from "react";
import { errorMessage } from "./error-message.ts";

/** What one panel does for a press: `busy` while the work runs, `error` the sentence of its failure (cleared by the next). */
export function useWork() {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const run = async (work: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		try {
			await work();
		} catch (e) {
			setError(errorMessage(e));
		} finally {
			setBusy(false);
		}
	};
	return { busy, error, setError, run };
}
