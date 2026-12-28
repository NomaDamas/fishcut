// Request data for edits. A command is plain JSON ({type, params}); the human UI and the AI CLI send the same
// shape. One execution point (CommandRunner.apply) turns a command or a batch into a new document.
import type {
	ErrorCode,
	KindLookup,
	VideoDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";

/** Who asked for the edit. Human edits mark the touched segment fields as `edited`. */
export type Actor = "human" | "ai" | "system";
export const ACTORS: readonly Actor[] = ["human", "ai", "system"];

export interface Command {
	readonly type: string;
	readonly params?: { readonly [key: string]: Json };
}

/** One command or a batch. A batch is atomic: every command applies or none does. */
export type CommandInput = Command | readonly Command[];

/** How a node changed between two documents. "move" = a segment changed track. */
export type ChangeKind = "add" | "update" | "remove" | "move";

/** Node id -> change. Ids share one namespace in the document (tracks, segments, assets, slots, lines, doc id). */
export type Changes = { readonly [id: string]: ChangeKind };

export const COMMAND_ERROR_CODES = [
	"unknown_command",
	"bad_params",
	"not_found",
	"conflict",
] as const;
export type CommandErrorCode = (typeof COMMAND_ERROR_CODES)[number];

export interface CommandError {
	/** Index of the command in the batch, -1 when the error is about the batch result as a whole. */
	readonly index: number;
	/** Command type, "" for result-level errors. */
	readonly type: string;
	/** Params path for command errors ("params.at_us"), document path for validation errors. */
	readonly path: string;
	readonly code: CommandErrorCode | ErrorCode;
	readonly message: string;
}

export interface ApplyResult {
	readonly ok: boolean;
	/** New document when ok, the input document unchanged otherwise. */
	readonly doc: VideoDocument;
	readonly changes: Changes;
	readonly changed_ids: readonly string[];
	readonly errors: readonly CommandError[];
}

export interface CommandContext {
	readonly kinds: KindLookup;
	readonly actor: Actor;
}

/** Thrown by a command handler for a failed precondition; the runner turns it into a CommandError. */
export class CommandFailure extends Error {
	constructor(
		readonly code: CommandErrorCode,
		readonly path: string,
		message: string,
	) {
		super(message);
	}
}

export function fail(
	code: CommandErrorCode,
	path: string,
	message: string,
): never {
	throw new CommandFailure(code, path, message);
}

/** Refuse one param of the command, by its name: what is wrong with it, what it names and is not there, what is in its way. */
export function badParam(key: string, message: string): never {
	return fail("bad_params", `params.${key}`, message);
}
export function notFound(key: string, message: string): never {
	return fail("not_found", `params.${key}`, message);
}
export function conflict(key: string, message: string): never {
	return fail("conflict", `params.${key}`, message);
}
