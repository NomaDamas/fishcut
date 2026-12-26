// What a provider says when something outside failed: a program that did not start, a connection, an answer that could
// not be read (#2222). Only the runtime's name for the cause goes into the sentence (`systemCause`): the words of such an
// error can hold an address with a key in it. Also how a provider reads what a program writes while it runs, line by line.
import { systemCause, withCause } from "../protocol/failure.ts";
import { ProviderError } from "./provider.ts";

/** `text (ConnectionRefused)`; says that the cause is not known when the runtime named none. */
export const connectionText = (text: string, error: unknown): string =>
	withCause(text, error, "원인 미확인");

/**
 * A program that did not start. Only a program that is not there is `tool_missing`, with the caller's words on how to
 * install it; one that is there and may not run, or a system out of processes or files, is `tool_not_started`.
 */
export function startFailure(
	error: unknown,
	program: string,
	missing = `${program} is not on PATH`,
): ProviderError {
	return systemCause(error) === "ENOENT"
		? new ProviderError("tool_missing", missing)
		: new ProviderError(
				"tool_not_started",
				withCause(`${program} could not be started`, error),
			);
}

/** Calls `onLine` with each complete line of a program's output as it arrives; returns what followed the last newline. */
export async function eachLine(
	stream: AsyncIterable<Uint8Array>,
	onLine: (line: string) => void,
): Promise<string> {
	const decoder = new TextDecoder();
	let buffer = "";
	for await (const chunk of stream) {
		buffer += decoder.decode(chunk, { stream: true });
		let nl = buffer.indexOf("\n");
		while (nl >= 0) {
			const line = buffer.slice(0, nl);
			buffer = buffer.slice(nl + 1);
			nl = buffer.indexOf("\n");
			onLine(line);
		}
	}
	return buffer;
}

/**
 * A service's answer as JSON. A connection that ended half way (`lost`) and an answer that is not JSON (`bad`, with the
 * status, the type and the size) are different failures with the caller's one code; the body itself is never shown.
 */
export async function answerJson(
	response: Response,
	code: string,
	say: { readonly bad: string; readonly lost: string },
): Promise<unknown> {
	let body: string;
	try {
		body = await response.text();
	} catch (error) {
		throw new ProviderError(code, connectionText(say.lost, error));
	}
	try {
		return JSON.parse(body) as unknown;
	} catch {
		throw new ProviderError(
			code,
			`${say.bad} (${answerShape(response, body)})`,
		);
	}
}

/**
 * A service's answer as bytes, read in pieces. Past `limit` bytes the read is cancelled and fails with `say.code` and
 * `say.large`. A connection that ended half way is `timeout` when `signal` ran out and `unreachable` otherwise, in the
 * words of `say.lost`.
 */
export async function answerBytes(
	response: Response,
	signal: AbortSignal,
	limit: number,
	say: {
		readonly code: string;
		readonly large: string;
		readonly lost: (error: unknown) => string;
	},
): Promise<Buffer> {
	const reader = response.body?.getReader();
	if (!reader) return Buffer.alloc(0);
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const item = await reader.read();
			if (item.done) break;
			size += item.value.length;
			if (size > limit) {
				await reader.cancel();
				throw new ProviderError(say.code, say.large);
			}
			chunks.push(item.value);
		}
	} catch (error) {
		if (error instanceof ProviderError) throw error;
		throw new ProviderError(
			signal.aborted ? "timeout" : "unreachable",
			say.lost(error),
		);
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks);
}

/** What can be told about an answer without its content. */
export function answerShape(response: Response, body: string): string {
	const type = response.headers.get("content-type")?.split(";")[0]?.trim();
	return [
		`HTTP ${response.status}`,
		type && /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "no content type",
		`${Buffer.byteLength(body)} bytes`,
	].join(", ");
}
