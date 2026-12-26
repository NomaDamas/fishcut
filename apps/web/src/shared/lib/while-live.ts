/**
 * Hands a promise's answer to `done`, or its reason to `failed`, until the returned function is called. An effect
 * returns it as its cleanup, so a late answer never reaches a closed screen or replaces a newer question's answer.
 */
export function whileLive<T>(
	promise: Promise<T>,
	done: (value: T) => void,
	failed?: (reason: unknown) => void,
): () => void {
	let live = true;
	void promise.then(
		(value) => {
			if (live) done(value);
		},
		failed &&
			((reason) => {
				if (live) failed(reason);
			}),
	);
	return () => {
		live = false;
	};
}
