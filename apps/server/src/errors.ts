// Machine-readable errors (#683). Every failed request answers `{ok: false, error}` where error carries a stable
// `code`, a human `message`, whether sending the same request again can succeed (`retryable`), and the command
// an agent should run next: `next_command` (shell form, arguments quoted) and `next_argv` (argv array), both
// null when there is nothing better than reading the message. The shape lives in @fishcut/core/protocol.
import type { Json } from "@fishcut/core/kernel";
import { type ErrorBody, errorBody } from "@fishcut/core/protocol";
import { redactSecrets } from "@fishcut/core/protocol/failure";

export type { ErrorBody };

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly body: ErrorBody,
	) {
		super(body.message);
	}
}

export function apiError(
	status: number,
	code: string,
	message: string,
	options: {
		retryable?: boolean;
		/** CLI arguments of the next command, e.g. ["open", dir]; quoted for next_command. */
		next?: readonly string[];
		details?: Json;
	} = {},
): ApiError {
	return new ApiError(status, errorBody(code, message, options));
}

/** The request's own fields are wrong: 400 `bad_params`. */
export function badParams(message: string): ApiError {
	return apiError(400, "bad_params", message);
}

/** What the request names is not there: 404 `not_found`. */
export function notFound(message: string): ApiError {
	return apiError(404, "not_found", message);
}

/** The request itself cannot be read: 400 `bad_request`. */
export function badRequest(message: string): ApiError {
	return apiError(400, "bad_request", message);
}

export function errorResponse(error: ApiError): Response {
	return Response.json(
		{ ok: false, error: error.body },
		{ status: error.status },
	);
}

/** Keep daemon diagnostics useful without copying credentials, paths, or stack text into daemon.log. */
export function safeDiagnostic(error: unknown, limit = 1000): string {
	const text = error instanceof Error ? error.message : String(error);
	const scrubbed = redactSecrets(text)
		.replace(/(?:\/(?:Users|private|tmp|var\/folders)|~)\/[^\s|]+/g, "<path>")
		.replace(/\s+/g, " ")
		.trim();
	return scrubbed.length <= limit
		? scrubbed
		: `${scrubbed.slice(0, limit - 1)}…`;
}
