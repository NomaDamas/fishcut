import { redactSecrets, systemCause } from "../protocol/failure.ts";

/**
 * Keep output from a local tool or a remote service useful for diagnosis without
 * copying paths, credentials, or a multi-line stack trace into a user-facing
 * provider error.
 */
const ANSI_ESCAPE = new RegExp(
	`${String.fromCharCode(0x1b)}\\[[0-?]*[ -/]*[@-~]`,
	"g",
);

/**
 * Who the account belongs to: an email address (`logo@2x.png` is a file, not one), and the ids a service prints for an
 * organization, a project, a user or an account.
 */
const EMAIL = /\b[\w.+-]{1,64}@(?!\d+x\.)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b/g;
const ACCOUNT_ID =
	/(?<![\w-])(?:org|organization|proj|project|user|acct|account)[-_](?=[A-Za-z0-9]*\d)[A-Za-z0-9]{12,}\b/g;

export function safeExternalText(value: unknown, limit = 240): string {
	const text = value instanceof Error ? value.message : String(value);
	// secrets first: a path that is cut out must not take the start of a secret and leave its end
	const scrubbed = redactSecrets(text.replace(ANSI_ESCAPE, ""))
		.replace(/(?:\/(?:Users|private|tmp|var\/folders)|~)\/[^\s|]+/g, "<path>")
		.replace(EMAIL, "<account>")
		.replace(ACCOUNT_ID, "<account>")
		.replace(/\s+/g, " ")
		.trim();
	if (scrubbed.length <= limit) return scrubbed;
	return `${scrubbed.slice(0, Math.max(0, limit - 1))}…`;
}

/**
 * Why something failed, for the end of a sentence: the system's name for the cause (`EACCES`), else what the error
 * said, secrets and paths taken out, else `unknown`.
 */
export const causeText = (
	error: unknown,
	unknown = "cause not reported",
): string =>
	systemCause(error) ??
	((error instanceof Error || typeof error === "string"
		? safeExternalText(error)
		: "") ||
		unknown);

/** Keep only the last few non-empty diagnostic lines before applying redaction. */
export function safeExternalTail(
	value: unknown,
	lines = 3,
	limit = 500,
): string {
	const text = value instanceof Error ? value.message : String(value);
	return safeExternalText(
		// before the cut: a secret that began above the last lines has lost its name there
		redactSecrets(text)
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean)
			.slice(-lines)
			.join(" | "),
		limit,
	);
}
