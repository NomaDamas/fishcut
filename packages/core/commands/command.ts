// Base class for command handlers and the open-closed registry. Adding an edit means one class registered
// here; the runner and the history never switch on command types.
import type { VideoDocument } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import type { Params } from "./params.ts";
import type { CommandContext } from "./types.ts";

const COMMAND_TYPE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/**
 * A rule the document keeps after every batch (e.g. the frame title runs the whole video, #1012). The runner
 * applies it to the batch result before the check, so what it changes is part of the entry the batch makes:
 * no history entry of its own, undone with the edit that caused it. Pure, idempotent, and it returns the same
 * document object when nothing needs to change.
 */
export type DocumentRule = (
	doc: VideoDocument,
	ctx: CommandContext,
) => VideoDocument;

export abstract class CommandHandler {
	/** Dotted name, e.g. "segment.move". */
	abstract readonly type: string;
	abstract readonly description: string;
	/** Param name -> one-line description, for the inspector, the CLI help and the AI. */
	abstract readonly params: { readonly [name: string]: string };

	/**
	 * Return the edited document. Read params through `p` and call `p.done()` before returning. Throw with
	 * `fail()` for failed preconditions; the batch result is validated by the runner, not here.
	 */
	abstract run(
		doc: VideoDocument,
		p: Params,
		ctx: CommandContext,
	): VideoDocument;

	describe(): Json {
		return {
			type: this.type,
			description: this.description,
			params: { ...this.params },
		};
	}
}

export class CommandRegistry {
	readonly #handlers = new Map<string, CommandHandler>();
	readonly #rules: DocumentRule[] = [];

	register(handler: CommandHandler): this {
		if (!COMMAND_TYPE.test(handler.type))
			throw new Error(
				`command type "${handler.type}" must match ${COMMAND_TYPE.source}`,
			);
		if (this.#handlers.has(handler.type))
			throw new Error(`command "${handler.type}" is already registered`);
		this.#handlers.set(handler.type, handler);
		return this;
	}

	/** Add a rule that holds after every batch (see DocumentRule). Rules run in the order they were added. */
	addRule(rule: DocumentRule): this {
		this.#rules.push(rule);
		return this;
	}

	rules(): readonly DocumentRule[] {
		return this.#rules;
	}

	get(type: string): CommandHandler | undefined {
		return this.#handlers.get(type);
	}

	list(): CommandHandler[] {
		return [...this.#handlers.values()];
	}

	describe(): Json {
		return this.list().map((h) => h.describe());
	}
}
