// The one-time server on 127.0.0.1 that a sign-in comes back to (YouTube, TikTok, and Instagram through the Fishcut auth
// relay, relay.ts). It answers one request on one path with the right state, hands the result (a code, or the relay's
// encrypted token answer) to `onCode`, and closes; it also closes after five minutes. The result goes to nothing but that
// callback.
import { PublishError } from "./types.ts";

export interface Loopback {
	readonly redirectUri: string;
	/** Settles when the person came back and `onCode` finished (or failed), or the time ran out. */
	readonly done: Promise<void>;
	close(): void;
}

export function listenOnce(options: {
	path: string;
	state: string;
	/** The query field that carries the result: `code` (default), or `tokens` (the relay's encrypted answer). */
	result?: string;
	/** Only explicitly listed, static messages can reach the browser. */
	relayFailures?: ReadonlyMap<string, string>;
	/** `params` is the whole query. */
	onCode: (
		code: string,
		redirectUri: string,
		params: URLSearchParams,
	) => Promise<void>;
	ttlMs?: number;
	hostPort?: number;
}): Loopback {
	let used = false;
	let finish: () => void = () => {};
	let fail: (e: unknown) => void = () => {};
	const done = new Promise<void>((resolve, reject) => {
		finish = resolve;
		fail = reject;
	});
	// avoid an unhandled rejection when nobody awaits `done`
	done.catch(() => {});
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: options.hostPort ?? 0,
		async fetch(req) {
			const url = new URL(req.url);
			if (url.pathname !== options.path)
				return new Response(null, { status: 404 });
			if (used || url.searchParams.get("state") !== options.state)
				return new Response("Invalid or expired connection.", { status: 400 });
			used = true;
			const code = url.searchParams.get(options.result ?? "code");
			try {
				if (!code) {
					const error = url.searchParams.get("error") ?? "";
					const known = options.relayFailures?.get(error);
					if (known && url.searchParams.getAll("error").length === 1)
						throw new PublishError(error, known);
					throw new PublishError(
						"login_failed",
						error === "access_denied"
							? "the sign-in was canceled or refused"
							: /^[a-z_]{1,40}$/.test(error)
								? `the sign-in did not finish (${error}); connect again`
								: "the sign-in came back without a code (was it refused?)",
					);
				}
				await options.onCode(code, redirectUri, url.searchParams);
				queueMicrotask(() => {
					server.stop();
					finish();
				});
				return new Response("Connected. Return to Fishcut.", {
					headers: { "Content-Type": "text/plain; charset=utf-8" },
				});
			} catch (error) {
				queueMicrotask(() => {
					server.stop();
					fail(error);
				});
				const known =
					error instanceof PublishError
						? options.relayFailures?.get(error.code)
						: undefined;
				return new Response(
					known ?? "Connection failed. Return to Fishcut and try again.",
					{
						status: 400,
						headers: {
							"Content-Type": "text/plain; charset=utf-8",
							"Cache-Control": "no-store",
							"Referrer-Policy": "no-referrer",
						},
					},
				);
			}
		},
	});
	const redirectUri = `http://127.0.0.1:${server.port}${options.path}`;
	const timer = setTimeout(
		() => {
			if (used) return;
			used = true;
			server.stop();
			fail(
				new PublishError(
					"login_timeout",
					"nobody came back from the sign-in in time; connect again",
				),
			);
		},
		options.ttlMs ?? 5 * 60 * 1000,
	);
	timer.unref();
	// the failure belongs to whoever awaits `done`; this copy only clears the timer
	void done.finally(() => clearTimeout(timer)).catch(() => {});
	return {
		redirectUri,
		done,
		close() {
			used = true;
			clearTimeout(timer);
			server.stop();
			finish();
		},
	};
}
