// Shared by the service clients: one way to read an answer and one way to turn a failure into a PublishError that
// carries no token and no secret. A service may echo what it was sent, so its own words are kept in two places only:
// `rejectionWords` (#1591), a rejection's type and status text that pass a strict shape check, and the `said` of
// `serviceFacts` (#2223), Meta's sentence. The shared `redactSecrets` (#2222) finds secrets by name and shape. It cannot know
// a token without either, so the values this request sent are taken out here as well.

import { defined } from "../kernel/index.ts";
import { redactSecrets } from "../protocol/failure.ts";
import type { SyncError } from "./analysis.ts";
import {
	type FailureReason,
	factsText,
	type Meaning,
	type RetryAdvice,
	type ServiceFacts,
	saidText,
} from "./failure.ts";
import { PublishError } from "./types.ts";

/**
 * An answer's JSON object and whether it could not be read as one. A caller that must tell "refused" from "answered with
 * something else" (a proxy's HTML page, a body that broke off) uses this; `readJson` is for the ones that do not.
 */
export async function readAnswer(
	response: Response,
): Promise<{ body: Record<string, unknown>; unreadable: boolean }> {
	try {
		const body = await response.json();
		return body && typeof body === "object"
			? { body: body as Record<string, unknown>, unreadable: false }
			: { body: {}, unreadable: true };
	} catch {
		// the cause (not JSON, or the body broke off) is the `unreadable` the caller reports next to the HTTP status
		return { body: {}, unreadable: true };
	}
}

/** A request's answer. When none came, the error is what `silent` makes of it; an error of ours goes on as it is. */
export async function answered(
	request: () => Promise<Response>,
	silent: (error: unknown) => PublishError,
): Promise<Response> {
	try {
		return await request();
	} catch (error) {
		throw error instanceof PublishError ? error : silent(error);
	}
}

/** `address` with a query. */
export function withQuery(address: string, query: Record<string, string>): URL {
	const url = new URL(address);
	for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
	return url;
}

// What one field of an answer holds, when it holds what is asked for.
export const listOf = (v: unknown) => (Array.isArray(v) ? v : []);
export const textOf = (v: unknown) => (typeof v === "string" ? v : "");
export const wordOf = (v: unknown, shape: RegExp) =>
	typeof v === "string" && shape.test(v) ? v : undefined;
export const httpsOf = (v: unknown) => wordOf(v, /^https:\/\//);
export const numberOf = (v: unknown) =>
	v !== undefined && Number.isFinite(Number(v)) ? Number(v) : undefined;
/** A number that is not negative. */
export const totalOf = (v: unknown) =>
	v !== null && Number(v) >= 0 ? numberOf(v) : undefined;
/** The same, only from a number or its digits. */
export const countOf = (v: unknown) =>
	typeof v === "number" || typeof v === "string" ? totalOf(v) : undefined;

/** An answer's JSON object, `{}` when there is none to read. */
export async function readJson(
	response: Response,
): Promise<Record<string, unknown>> {
	return (await readAnswer(response)).body;
}

/**
 * The values a request carried that an answer must not bring back into an error: the Authorization credential, the query's
 * and a form body's values.
 */
export function sentValues(
	url: string | URL,
	init: RequestInit = {},
): string[] {
	const auth = new Headers(init.headers).get("authorization") ?? "";
	const values = [auth, auth.split(/\s+/).at(-1) ?? ""];
	const address = new URL(String(url));
	values.push(...address.searchParams.values());
	if (init.body instanceof URLSearchParams) values.push(...init.body.values());
	return values.filter((v) => v.length >= 6);
}

const FACT_WORD = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const TRACE_ID = /^[A-Za-z0-9_-]{6,64}$/;

/** A fixed word or trace id of an answer when its shape is right and it holds nothing the request sent. */
function factWord(
	value: unknown,
	shape: RegExp,
	secrets: readonly string[],
): string | undefined {
	if (typeof value !== "string" || !shape.test(value)) return undefined;
	// a caption is sent too: a word that only stands inside a sentence of it is no credential
	return secrets.some(
		(s) => value.includes(s) || (!/\s/.test(s) && s.includes(value)),
	)
		? undefined
		: value;
}

/** Takes the values a request sent out of a sentence, as they are and as an address writes them, the longest first. */
function withoutSent(value: unknown, secrets: readonly string[]): unknown {
	if (typeof value !== "string") return undefined;
	let text = value;
	for (const s of [...secrets].sort((a, b) => b.length - a.length))
		for (const form of [s, encodeURIComponent(s)])
			if (form) text = text.replaceAll(form, "<redacted>");
	return text;
}

/** The facts worth keeping of one answer (failure.ts): numbers as they are, words only when `factWord` passes them. */
export function serviceFacts(
	name: string,
	response: Pick<Response, "status" | "headers"> | undefined,
	said: {
		code?: unknown;
		subcode?: unknown;
		reason?: unknown;
		traceId?: unknown;
		transient?: unknown;
		sentence?: unknown;
	} = {},
	secrets: readonly string[] = [],
): ServiceFacts {
	const int = (v: unknown) =>
		typeof v === "number" && Number.isSafeInteger(v) ? v : undefined;
	const wait = Number(response?.headers.get("retry-after") ?? Number.NaN);
	const facts = {
		name,
		httpStatus: response?.status,
		code: int(said.code),
		subcode: int(said.subcode),
		reason: factWord(said.reason, FACT_WORD, secrets),
		traceId: factWord(said.traceId, TRACE_ID, secrets),
		transient: said.transient === true ? true : undefined,
		said: saidText(withoutSent(said.sentence, secrets)),
		retryAfterSeconds:
			Number.isSafeInteger(wait) && wait > 0 && wait <= 7 * 86_400
				? wait
				: undefined,
	};
	return defined(facts) as unknown as ServiceFacts;
}

/** What the network said about a request that got no answer: a fixed word, never the error's text (it may hold the address). */
export function networkWord(error: unknown): string {
	const e = error as { name?: unknown; code?: unknown } | undefined;
	if (e?.name === "TimeoutError") return "timeout";
	if (typeof e?.code === "string" && FACT_WORD.test(e.code)) return e.code;
	return typeof e?.name === "string" && FACT_WORD.test(e.name)
		? e.name
		: "unknown";
}

/** Whether an error says that there is no such file. */
export const isMissing = (error: unknown) =>
	(error as { code?: unknown } | null | undefined)?.code === "ENOENT";

/** One thing a sync could not read: our code and the service's numbers, or the kind of an error of this computer. */
export function syncError(scope: string, error: unknown): SyncError {
	const service =
		error instanceof PublishError
			? error.failure?.service
			: { reason: networkWord(error) };
	return {
		scope,
		reason: error instanceof PublishError ? error.code : "failed",
		...(service ? { service } : {}),
	};
}

/**
 * A request whose `fetch` threw. Nearly always nothing answered; a redirect that Fishcut does not follow is an answer, so it
 * is said as one. `tail` is what the caller knows on top (for example that nothing was sent).
 */
export function unanswered(
	code: string,
	doing: string,
	name: string,
	error: unknown,
	tail = "",
): PublishError {
	const network = networkWord(error);
	const redirected = network === "UnexpectedRedirect";
	return new PublishError(
		code,
		`${doing}: ${redirected ? "the service answered with a redirect, which Fishcut does not follow" : `the service did not answer (${network})`}${tail}`,
		false,
		{
			why: redirected ? "unreadable" : "no_answer",
			...(redirected ? { retry: "after_fix" as const } : { retry: "now" }),
			service: { name, network },
		},
	);
}

/**
 * A refusal by its documented meaning, or as a word or number that has none: the one sentence of every service's refusal.
 * `tail` is what the caller knows on top (for example that nothing was sent).
 */
export function refusal(
	code: string,
	doing: string,
	facts: ServiceFacts,
	meaning: Meaning | undefined,
	tail = "",
): PublishError {
	const numbers = factsText(facts);
	const failed = !meaning && (facts.httpStatus ?? 0) >= 500;
	return new PublishError(
		code,
		`${doing}: ${
			meaning
				? `${meaning.text} (${numbers})`
				: failed
					? `the service failed (${numbers})`
					: `the service refused with an answer that has no documented meaning in Fishcut (${numbers})`
		}${tail}`,
		false,
		{
			why: meaning ? "refused" : failed ? "service_failed" : "unmapped",
			retry: meaning?.retry ?? (failed ? "later" : "cause_unknown"),
			service: facts,
		},
	);
}

/** A fixed, safe sentence for an HTTP status of a request that sends nothing the person would lose. */
export function statusError(
	status: number,
	doing: string,
	facts: ServiceFacts = { httpStatus: status },
): PublishError {
	const service = { ...facts, httpStatus: status };
	const failed = (
		code: string,
		did: string,
		why: FailureReason,
		retry: RetryAdvice,
		advice = "",
	) =>
		new PublishError(
			code,
			`${doing}: the service ${did} (${factsText(service)})${advice}`,
			false,
			{ why, retry, service },
		);
	if (status === 401 || status === 403)
		return failed(
			"token_rejected",
			"refused the connection",
			"refused",
			"after_fix",
			"; connect the channel again",
		);
	if (status === 429)
		return failed(
			"rate_limited",
			"asked to wait",
			"refused",
			"later",
			"; try later",
		);
	if (status >= 500)
		return failed("service_error", "failed", "service_failed", "later");
	return failed(
		"bad_request",
		"refused the request",
		"unmapped",
		"cause_unknown",
	);
}

const TYPE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** A status sentence: letters, digits and plain punctuation only (no slash, so no address; no quote), short enough to read. */
const STATUS_TEXT = /^[A-Za-z0-9 .,:;()_-]{1,160}$/;

/**
 * Words a service gave about why it refused, or undefined when they cannot be shown safely: `kind` must be a bare
 * identifier (`ProcessingFailedError`), `text` a short plain sentence (no address, no quotes, no control characters), and
 * neither may contain any of `secrets` (the token sent in the request, which a service may echo).
 */
export function rejectionWords(
	value: unknown,
	shape: "kind" | "text",
	secrets: readonly string[],
): string | undefined {
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	if (!(shape === "kind" ? TYPE_NAME : STATUS_TEXT).test(text))
		return undefined;
	if (redactSecrets(text) !== text) return undefined;
	for (const s of secrets)
		if (s.length >= 6 && text.includes(s)) return undefined;
	return text;
}

export const sleep = (ms: number): Promise<void> =>
	new Promise((r) => setTimeout(r, ms));
