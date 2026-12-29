// The second a page asks an editor to open at (#2865): `?at=<seconds>` after the page's hash, beside `?settings=`, or the
// payload of the reopen event for an editor window that is open already. The editor takes it once and drops it.

const PARAM = "at";

/** One day, the most a second may be. This is the one place that says so: the desktop passes any second from 0 on. */
export const EDITOR_AT_MAX_SECONDS = 86_400;

/** `value` as a second to open at: a number from 0 to one day, else undefined. */
export function editorSeconds(value: unknown): number | undefined {
	return typeof value === "number" &&
		value >= 0 &&
		value <= EDITOR_AT_MAX_SECONDS
		? value
		: undefined;
}

function parts(hash: string): [string, URLSearchParams] {
	const q = hash.indexOf("?");
	return q === -1
		? [hash, new URLSearchParams()]
		: [hash.slice(0, q), new URLSearchParams(hash.slice(q + 1))];
}

/** The second an address asks for. */
export function editorSecondsOf(hash: string): number | undefined {
	// plain digits only: `Number` reads an empty text as 0, which would move the playhead to the start
	const text = parts(hash)[1].get(PARAM);
	return text && /^\d+(\.\d+)?$/.test(text)
		? editorSeconds(Number(text))
		: undefined;
}

/** `hash` asking for `seconds`, to the millisecond; `hash` as it is when there is no usable second. */
export function hashAt(hash: string, seconds: number | undefined): string {
	const at = editorSeconds(seconds);
	if (at === undefined) return hash;
	const [page, params] = parts(hash);
	params.set(PARAM, String(Math.round(at * 1000) / 1000));
	return `${page}?${params}`;
}

/** `hash` without the second it asked for; the settings parameters stay. */
export function hashWithoutAt(hash: string): string {
	const [page, params] = parts(hash);
	if (!params.has(PARAM)) return hash;
	params.delete(PARAM);
	const rest = params.toString();
	return rest ? `${page}?${rest}` : page;
}
