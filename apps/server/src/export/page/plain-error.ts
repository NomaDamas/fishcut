// WebCodecs fails with DOMExceptions, and Electron's executeJavaScript hands a rejected DOMException to the main
// process as an empty object: its name and message are lost and the job error read "[object Object]" (#1145).
// Every failure leaves the renderer page as a plain Error carrying the exception's name and message.
export function plainError(e: unknown): Error {
	const name = (e as { name?: unknown } | null)?.name;
	const message = (e as { message?: unknown } | null)?.message;
	const isDomException =
		typeof DOMException !== "undefined" && e instanceof DOMException;
	if (e instanceof Error && !isDomException) return e;
	if (typeof message === "string" && message)
		return new Error(
			typeof name === "string" && name && name !== "Error"
				? `${name}: ${message}`
				: message,
		);
	if (typeof name === "string" && name) return new Error(name);
	if (typeof e === "string" && e) return new Error(e);
	let text: string | undefined;
	try {
		text = JSON.stringify(e);
	} catch {
		// a cycle: fall through to String
	}
	return new Error(
		text && text !== "{}" && text !== "null"
			? text
			: "the renderer page failed without a message",
	);
}
