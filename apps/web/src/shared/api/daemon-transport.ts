import type { Json } from "@fishcut/core/kernel";
import type { ErrorBody } from "@fishcut/core/protocol";
import { onThisMac } from "../lib/settings-nav.ts";

/** A daemon response failure with its HTTP status and machine-readable error contract. */
export class DaemonError extends Error {
	constructor(
		readonly status: number,
		readonly body: ErrorBody,
		cause?: unknown,
	) {
		super(body.message);
		this.name = "DaemonError";
		if (cause !== undefined) this.cause = cause;
	}

	get code(): string {
		return this.body.code;
	}

	get retryable(): boolean {
		return this.body.retryable;
	}
}

/**
 * The daemon did not answer: the request may have reached it all the same. A 5xx without the daemon's own words comes from
 * what stands before it (Tailscale Serve, while Fishcut is not running).
 */
export const unanswered = (error: unknown): boolean =>
	error instanceof DaemonError &&
	(error.code === "daemon_unavailable" ||
		(error.code === "bad_response" && error.status >= 500));

/** What a page on another device says then: nobody starts the daemon again from there. */
const fromAfar = (): string | undefined =>
	typeof location === "undefined" || onThisMac(location)
		? undefined
		: "Mac에 연결할 수 없습니다.";

/** Send a same-origin daemon request and decode its `{ok: true}` or structured error envelope. */
export async function call<T>(path: string, init?: RequestInit): Promise<T> {
	let res: Response;
	try {
		res = await fetch(path, {
			...init,
			credentials: "same-origin",
			headers: {
				...(init?.body && !(init.body instanceof FormData)
					? { "content-type": "application/json" }
					: {}),
				...init?.headers,
			},
		});
	} catch (error) {
		const aborted =
			error instanceof DOMException && error.name === "AbortError";
		throw new DaemonError(
			0,
			{
				code: aborted ? "request_aborted" : "daemon_unavailable",
				message: aborted
					? "요청이 취소되었습니다."
					: (fromAfar() ??
						"데몬에 연결할 수 없습니다. 데몬을 다시 시작한 뒤 다시 시도하세요."),
				retryable: !aborted,
				next_command: null,
				next_argv: null,
			},
			error,
		);
	}
	let text: string;
	try {
		text = await res.text();
	} catch (error) {
		throw new DaemonError(
			res.status,
			{
				code: "bad_response",
				message: `데몬이 ${res.status} 응답을 읽지 못했습니다. 다시 시도하세요.`,
				retryable: true,
				next_command: null,
				next_argv: null,
			},
			error,
		);
	}
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch (error) {
		throw new DaemonError(
			res.status,
			{
				code: "bad_response",
				message:
					(res.status >= 500 && fromAfar()) ||
					`데몬의 ${res.status} 응답을 해석하지 못했습니다. 다시 시도하세요.`,
				retryable: true,
				next_command: null,
				next_argv: null,
			},
			error,
		);
	}
	const parsed = body as { ok?: boolean; error?: ErrorBody };
	if (!res.ok || parsed.ok === false)
		throw new DaemonError(
			res.status,
			parsed.error ?? {
				code: "bad_response",
				message: `데몬이 ${res.status} 응답을 보냈습니다. 다시 시도하세요.`,
				retryable: true,
				next_command: null,
				next_argv: null,
			},
		);
	return body as T;
}

export const post = <T>(path: string, body: Json): Promise<T> => {
	try {
		return call<T>(path, { method: "POST", body: JSON.stringify(body) });
	} catch (error) {
		return Promise.reject(
			new DaemonError(
				0,
				{
					code: "invalid_request",
					message: "요청을 만들 수 없습니다. 입력을 확인하세요.",
					retryable: false,
					next_command: null,
					next_argv: null,
				},
				error,
			),
		);
	}
};
