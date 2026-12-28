// How a failure keeps its cause on the way to a person or a calling script (#2222). One place turns a thrown value into
// the `ErrorBody` a job record and the CLI carry, and one place takes secrets out of text that came from a program, a
// service or a wrapped error. No I/O, so the renderer page, the daemon and the CLI share it.
import { type ErrorBody, errorBody } from "./index.ts";

/** The code of a failed job whose error names none. */
export const JOB_FAILED = "job_failed";

/**
 * The end of a secret's name. Anything may stand before it (`botToken`, `dbPassword`, `AWS_SECRET_ACCESS_KEY`), nothing
 * after it: `tokens: 1200` and `token_count` are counts.
 */
const SECRET_NAME =
	"(?:authorization|cookie|token|secret|password|passwd|passphrase|pwd|credentials?|signature|(?:api|access|secret|private|signing|encryption)[-_ ]?key)";
/** A whole name that ends in a secret's name. The lookbehind lets a name be tried once, from its start. */
const NAME = `(?<![\\w-])([\\w-]*${SECRET_NAME})`;
/** What stands between a name and its value: `=`, `: `, `":"`, `\":\"` (JSON inside a string), `=>`, `":["`, `%3D` (an address inside an address). */
const BETWEEN = `(\\\\*["']?\\s*(?:=>|[:=]+|%3[ad])\\s*\\[?\\s*)`;
/** A quoted value goes to its closing quote, or to the end of text that was cut off. */
const QUOTED = `\\\\+"[\\s\\S]*?(?:\\\\+"|$)|"(?:\\\\[\\s\\S]|[^"\\\\])*(?:"|$)|'(?:\\\\[\\s\\S]|[^'\\\\])*(?:'|$)`;
/** A bare value goes to a space, a quote, a comma or a semicolon: `&`, `|`, `<` and `>` can be part of a password. */
const BARE = `[^\\s"',;]+`;
/** `Cookie: a=b; c=d` holds more than one value: the whole line goes. */
const COOKIE_LINE = /\b((?:set-)?cookie)(["']?\s*[:=]\s*)[^\r\n]+/gi;
/** `Authorization: <scheme> <value>`, whatever the scheme is called. */
const AUTHORIZATION = new RegExp(
	`(?<![\\w-])([\\w-]*authorization)${BETWEEN}(${QUOTED}|(?:[A-Za-z][\\w-]*[ \\t]+)?${BARE})`,
	"gi",
);
const NAMED_SECRET = new RegExp(
	`${NAME}${BETWEEN}(${QUOTED}|(?:(?:bearer|basic|token|key)[ \\t]+)?${BARE})`,
	"gi",
);
const SCHEME_SECRET = /\b(bearer|basic)\s+(?!<redacted>)[^\s"',;]{6,}/gi;
/** Keys and tokens that are recognizable without a name: OpenAI and Anthropic, Google, GitHub, Slack, Meta, JWT. */
const BARE_SECRET =
	/\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[a-z]-[A-Za-z0-9-]{10,}|EAA[A-Za-z0-9]{24,}|IGQ[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?)/g;
/** An address keeps its scheme, host and path. A name and password, a query and a fragment may sign it. */
const URL_USER = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/?#"']+@/gi;
/** Everything after `?` or `#` goes, the harmless parameters too: which of them signs the address is not known. */
const hideQuery = (text: string): string =>
	text.replace(/[^\s"']+/g, (run) => {
		const scheme = run.indexOf("://");
		if (scheme < 1) return run;
		const at = run.slice(scheme).search(/[?#]/);
		return at < 0 ? run : `${run.slice(0, scheme + at)}?<redacted>`;
	});
/** A private key as a file holds it, to its end line or to the end of text that was cut off. */
const KEY_BLOCK =
	/-----BEGIN [A-Z0-9 ]{0,40}KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}KEY-----|$)/g;

/** `name=<redacted>`, in the quotes the value had, so that JSON around it stays readable. */
const hide = (
	_match: string,
	name: string,
	between: string,
	value: string,
): string => {
	const quote = /^\\*["']/.exec(value)?.[0] ?? "";
	return `${name}${between}${quote}<redacted>${quote}`;
};

/** Takes credentials, signed addresses and the account's name in a home folder path out of text. Keeps everything else. */
export function redactSecrets(text: string): string {
	return hideQuery(
		text.replace(KEY_BLOCK, "<redacted>").replace(URL_USER, "$1<redacted>@"),
	)
		.replace(COOKIE_LINE, "$1$2<redacted>")
		.replace(AUTHORIZATION, hide)
		.replace(NAMED_SECRET, hide)
		.replace(SCHEME_SECRET, "$1 <redacted>")
		.replace(BARE_SECRET, "<redacted>")
		.replace(/\/Users\/[^/\s"']+(?=\/|$|\s)/g, "~");
}

const cut = (text: string, limit: number) =>
	text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 1))}…`;

/** The longest message and the longest string inside `details`. */
const MESSAGE_LIMIT = 4000;
const DETAIL_LIMIT = 600;

/** `details` as plain JSON with every string redacted and bounded; what JSON cannot hold is left out. */
export function safeDetails(value: unknown, depth = 0): unknown {
	if (typeof value === "string") return cut(redactSecrets(value), DETAIL_LIMIT);
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (value === null || typeof value === "boolean") return value;
	if (typeof value !== "object" || depth > 5) return undefined;
	if (Array.isArray(value))
		return value
			.slice(0, 100)
			.map((item) => safeDetails(item, depth + 1) ?? null);
	const out: { [key: string]: unknown } = {};
	for (const [key, item] of Object.entries(value).slice(0, 100)) {
		const safe = isSecret(key, item)
			? "<redacted>"
			: safeDetails(item, depth + 1);
		if (safe !== undefined) out[key] = safe;
	}
	return out;
}

const SECRET_KEY = new RegExp(`(?:^|[\\w-])${SECRET_NAME}$`, "i");
const SECRET_KEYS = new RegExp(`(?:^|[\\w-])${SECRET_NAME}s$`, "i");
/**
 * Whether the value of a field says a secret: any value under a secret's name, and one under its plural unless it is a
 * count (`max_tokens: 4096`). `has_token: true` and an absent value say nothing.
 */
const isSecret = (key: string, value: unknown): boolean =>
	value !== null &&
	value !== undefined &&
	typeof value !== "boolean" &&
	(SECRET_KEY.test(key) ||
		(SECRET_KEYS.test(key) && !/^[\d.,]+$/.test(String(value))));

const isRecord = (value: unknown): value is { [key: string]: unknown } =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** A code of this program (`render_failed`), not an errno (`ENOENT`) or a runtime's own (`ConnectionRefused`). */
const OWN_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

interface Coded {
	readonly code: string;
	readonly message: string;
	readonly retryable: boolean;
	readonly next?: readonly string[] | null;
	readonly details?: unknown;
}

/** The code an error carries itself: an `ErrorBody` in `body` or `error`, or its own `code` (ProviderError and the like). */
function codedOf(error: unknown): Coded | undefined {
	if (!isRecord(error)) return undefined;
	for (const body of [error.body, error.error])
		if (
			isRecord(body) &&
			typeof body.code === "string" &&
			typeof body.message === "string"
		)
			return {
				code: body.code,
				message: body.message,
				retryable: body.retryable === true,
				...(Array.isArray(body.next_argv)
					? { next: body.next_argv.slice(2).map(String) }
					: {}),
				...(body.details !== undefined ? { details: body.details } : {}),
			};
	if (typeof error.code !== "string" || !OWN_CODE.test(error.code))
		return undefined;
	const after =
		typeof error.retryAfter === "string" ? error.retryAfter : undefined;
	return {
		code: error.code,
		message: typeof error.message === "string" ? error.message : "",
		retryable: error.retryable === true,
		...(isRecord(error.details) || after !== undefined
			? {
					details: {
						...(isRecord(error.details) ? error.details : {}),
						...(after !== undefined ? { retry_after: after } : {}),
					},
				}
			: {}),
	};
}

/**
 * Why a system call, a program start or a connection failed, as the runtime names it (`ENOSPC`, `ConnectionRefused`,
 * `TimeoutError`). Only the name: the message of such an error can carry an address or a path. Undefined when the
 * error names nothing.
 */
export function systemCause(error: unknown): string | undefined {
	for (let at = error, n = 0; isRecord(at) && n < 5; at = at.cause, n++) {
		if (
			typeof at.code === "string" &&
			/^[A-Za-z][A-Za-z0-9_]{1,59}$/.test(at.code) &&
			!OWN_CODE.test(at.code)
		)
			return at.code;
		if (
			typeof at.name === "string" &&
			/^(?:Timeout|Abort|Syntax|NotSupported|Encoding|Data|InvalidState|Quota|NotReadable)\w*Error$/.test(
				at.name,
			)
		)
			return at.name;
	}
	return undefined;
}

/** `text (ENOSPC)`: a sentence with the cause the runtime named, or with the plain statement that it named none. */
export function withCause(
	text: string,
	error: unknown,
	unknown = "cause not reported",
): string {
	return `${text} (${systemCause(error) ?? unknown})`;
}

const messageOf = (error: unknown): string =>
	(isRecord(error) && typeof error.message === "string"
		? error.message
		: typeof error === "string"
			? error
			: ""
	).trim();

/**
 * A thrown value as an `ErrorBody`, secrets taken out. The code, `retryable`, the next command and `details` come from
 * the error, or from the first error under it (`cause`) that has them, so wrapping an error does not lose them.
 * `details.cause` lists what the wrapped errors said, and `details.system_code` names the system's own error.
 */
export function failureOf(error: unknown, fallback = JOB_FAILED): ErrorBody {
	const said = messageOf(error);
	let coded = codedOf(error);
	const causes: string[] = [];
	for (
		let at = isRecord(error) ? error.cause : undefined, n = 0;
		at !== undefined && at !== null && n < 5;
		at = isRecord(at) ? at.cause : undefined, n++
	) {
		const inner = codedOf(at);
		const text = messageOf(at);
		if (!coded && inner) {
			coded = inner;
			// `<code>: <message>` is how a worker writes a coded error into the job's `error` string
			if (said === `${inner.code}: ${inner.message}`) continue;
			coded = { ...inner, message: said || inner.message };
		}
		if (text && !said.includes(text) && !causes.includes(text))
			causes.push(text);
	}
	const system = systemCause(error);
	const message =
		(coded?.message || said).trim() ||
		"the step failed without a message; the cause is not known";
	const given = coded?.details;
	const extra = {
		...(causes.length > 0 ? { cause: causes } : {}),
		...(system !== undefined ? { system_code: system } : {}),
	};
	const details =
		given === undefined || isRecord(given)
			? { ...extra, ...(given ?? {}) }
			: given;
	const safe = safeDetails(details);
	return errorBody(
		coded?.code ?? fallback,
		cut(redactSecrets(message), MESSAGE_LIMIT),
		{
			retryable: coded?.retryable ?? false,
			...(coded?.next ? { next: coded.next } : {}),
			...(isRecord(safe) && Object.keys(safe).length === 0
				? {}
				: { details: safe }),
		},
	);
}

/** The `error` string of a job record: `<code>: <message>` for a coded error, else the message. Secrets taken out. */
export function failureText(error: unknown): string {
	const said = messageOf(error) || (isRecord(error) ? "" : String(error));
	return cut(
		redactSecrets(
			said || "the step failed without a message; the cause is not known",
		),
		MESSAGE_LIMIT,
	);
}

/** A value that crossed a process boundary, when it is an `ErrorBody`; redacted again, since its sender is not trusted. */
export function asFailure(value: unknown): ErrorBody | undefined {
	if (
		!isRecord(value) ||
		typeof value.code !== "string" ||
		typeof value.message !== "string"
	)
		return undefined;
	return failureOf({ body: value });
}

const scalar = (value: unknown): string | undefined =>
	typeof value === "string" || typeof value === "number" || value === true
		? String(value)
		: undefined;

/**
 * `details` as lines for a person: one `name: value` per fact, nested objects as `name.inner`. Lists of objects are
 * left out (they have their own lines where a command shows them).
 */
export function detailLines(details: unknown, prefix = ""): string[] {
	if (!isRecord(details)) return [];
	const lines: string[] = [];
	for (const [key, value] of Object.entries(details)) {
		const name = `${prefix}${key}`;
		const text = Array.isArray(value)
			? value.every((v) => scalar(v) !== undefined)
				? value.map(scalar).join("; ")
				: undefined
			: scalar(value);
		if (text) lines.push(`${name}: ${text.replace(/\s+/g, " ")}`);
		else if (isRecord(value)) lines.push(...detailLines(value, `${name}.`));
	}
	return lines;
}
