// What the discovery readers share about a service's answer: the body read up to a size limit, and the loose reads of
// its JSON.

export type Json = Record<string, unknown>;

/** `v` when it is a plain object, else an empty one. */
export const obj = (v: unknown): Json =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};

/** An ISO time from a date string of at most 40 characters, or null. */
export const iso = (v: unknown): string | null => {
	if (typeof v !== "string" || v.length > 40) return null;
	const ms = Date.parse(v);
	return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/** The text of `body`; when more than `limit` bytes arrive the stream is cancelled and `tooLarge()` is thrown. */
export async function readBody(
	body: ReadableStream<Uint8Array>,
	limit: number,
	tooLarge: () => Error,
): Promise<string> {
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const item = await reader.read();
		if (item.done) return Buffer.concat(chunks).toString("utf8");
		size += item.value.byteLength;
		if (size > limit) {
			await reader.cancel();
			throw tooLarge();
		}
		chunks.push(item.value);
	}
}
