// Wire contract between the daemon (apps/server) and its clients (apps/cli, apps/web): the error body every
// failed request carries (#683) and how the "run this next" hint is spelled. No I/O.

export type {
	PiLookedCut,
	PiTemplateProposal,
	PiTemplateStep,
} from "./agent-template.ts";
export type {
	CreateProjectAnswer,
	CreateProjectBody,
	ProjectAnalysis,
	ProjectOriginFields,
	ProjectSource,
	ProjectSourceRole,
} from "./project-source.ts";

/** At most this many cases in one `POST /api/projects/:id/draft/judge` (#1534): the daemon refuses more, the screen splits. */
export const DRAFT_JUDGE_CASES = 64;

/** The CLI as an agent runs it from the repository root. */
export const CLI_ARGV: readonly string[] = ["bun", "apps/cli/main.ts"];

export interface ErrorBody {
	readonly code: string;
	readonly message: string;
	/** Sending the same request again can succeed. */
	readonly retryable: boolean;
	/** Shell form of the next command (arguments POSIX-quoted), null when there is none. */
	readonly next_command: string | null;
	/** The same command as an argv array, for callers that spawn without a shell. */
	readonly next_argv: readonly string[] | null;
	readonly details?: unknown;
}

const SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** POSIX shell quoting: bare when only safe characters, else single quotes with ' written as '\''. */
export function shellQuote(arg: string): string {
	if (arg !== "" && SAFE.test(arg)) return arg;
	return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/** next_command and next_argv for CLI arguments (after `bun apps/cli/main.ts`). */
export function nextCommand(args: readonly string[] | null | undefined): {
	next_command: string | null;
	next_argv: readonly string[] | null;
} {
	if (!args) return { next_command: null, next_argv: null };
	const argv = [...CLI_ARGV, ...args];
	return { next_command: argv.map(shellQuote).join(" "), next_argv: argv };
}

export function errorBody(
	code: string,
	message: string,
	options: {
		readonly retryable?: boolean;
		readonly next?: readonly string[] | null;
		readonly details?: unknown;
	} = {},
): ErrorBody {
	return {
		code,
		message,
		retryable: options.retryable ?? false,
		...nextCommand(options.next),
		...(options.details !== undefined ? { details: options.details } : {}),
	};
}
