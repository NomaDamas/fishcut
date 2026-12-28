// What a conversation's journal holds of the turns Claude Code answered (#2826). The words are messages like any other
// model's, so a person reads one conversation and the next model gets what was said, with the daemon's hidden notes in
// their place. Beside them stand rows of Fishcut's own, which no model reads: one for each tool call, and one that ends a
// turn and names the record Claude Code itself keeps of the conversation. Its next turn goes on with that record.
import type {
	SessionEntry,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { CLAUDE_CODE, type PiCliActivity } from "@fishcut/core/agent";
import { visibleMessage } from "./pi-conversations.ts";
import { noUsage } from "./pi-usage.ts";
import type { ToolFacts } from "./tool-facts.ts";

const TOOL_ENTRY = "fishcut-claude-tool";
const RECORD_ENTRY = "fishcut-claude-session";

/** One tool call of a turn. */
export interface ClaudeToolUse extends ToolFacts {
	readonly id: string;
	readonly tool: string;
	readonly operation?: PiCliActivity;
	readonly failed?: true;
}
export function claudeToolUse(row: SessionEntry): ClaudeToolUse | undefined {
	if (row.type !== "custom" || row.customType !== TOOL_ENTRY) return;
	const use = Object(row.data) as ClaudeToolUse;
	if (typeof use.id === "string" && typeof use.tool === "string") return use;
}

/** Claude Code's record of the conversation. It finds one only from the folder it was made in. */
interface ClaudeRecord {
	readonly session: string;
	readonly cwd: string;
}
function claudeRecord(row: SessionEntry): ClaudeRecord | undefined {
	if (row.type !== "custom" || row.customType !== RECORD_ENTRY) return;
	const record = Object(row.data) as ClaudeRecord;
	if (typeof record.session === "string" && typeof record.cwd === "string")
		return record;
}

/** Words of the daemon's own that a person does not see: which video "this one" is (pi-agent.ts, #2793). */
export interface HiddenNote {
	readonly customType: string;
	readonly content: string;
	readonly details: unknown;
}

/** What a turn starts from: the record it goes on with, and what was said that is not in it. */
export interface ClaudeContext {
	readonly session?: string;
	readonly said: string;
}
/** The newest words are what a request is about, and a whole conversation can be longer than a model reads. */
const MAX_SAID = 200_000;
const SAID =
	"What was said in this conversation so far, oldest first. The assistant may have been another model:";

/** A row that a model reads: words of the person or of a model, or a hidden note between them. */
function inWords(row: SessionEntry): string | undefined {
	if (row.type === "custom_message")
		return typeof row.content === "string" ? row.content : undefined;
	const message = row.type === "message" && visibleMessage(row.message);
	if (message)
		return `${message.role === "user" ? "User" : "Assistant"}:\n${message.text}`;
}

function claudeContext(
	rows: readonly SessionEntry[],
	cwd: string | undefined,
): ClaudeContext {
	const at =
		cwd === undefined
			? -1
			: rows.findLastIndex((row) => claudeRecord(row)?.cwd === cwd);
	const last = rows[at];
	const session = last && claudeRecord(last)?.session;
	const said: string[] = [];
	let length = 0;
	let talk = false;
	for (const row of rows.slice(at + 1).toReversed()) {
		const words = inWords(row);
		if (!words) continue;
		length += words.length;
		if (length > MAX_SAID) {
			said.push("(What was said before this is left out.)");
			break;
		}
		said.push(words);
		talk ||= row.type === "message";
	}
	if (talk) said.push(SAID);
	return {
		...(session === undefined ? {} : { session }),
		said: said.toReversed().join("\n\n"),
	};
}

/** The tokens Claude Code reported for a turn. */
export interface ClaudeTokens {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

/** The journal as one turn of Claude Code reads and writes it. */
export class ClaudeJournal {
	/** The conversation before the turn's words: its own rows are not what it starts from. */
	#before: readonly SessionEntry[];

	constructor(
		private readonly journal: SessionManager,
		private readonly model: string,
		private readonly cwd: string,
	) {
		this.#before = journal.getBranch();
	}

	/** What the turn starts from, with Claude Code's record of the conversation or, once that is gone, without it. */
	context(withRecord: boolean): ClaudeContext {
		return claudeContext(this.#before, withRecord ? this.cwd : undefined);
	}

	/** Keeps a note that goes before the turn's words. */
	noted({ customType, content, details }: HiddenNote): void {
		this.journal.appendCustomMessageEntry(customType, content, false, details);
		this.#before = this.journal.getBranch();
	}

	/** Keeps the person's words, and says which row they are. */
	asked(text: string): string {
		return this.journal.appendMessage({
			role: "user",
			content: text,
			timestamp: Date.now(),
		});
	}

	/** Keeps an answer; `cut` when it ends where the turn was stopped. */
	answered(text: string, cut: boolean): void {
		this.journal.appendMessage({
			role: "assistant",
			content: [{ type: "text", text }],
			timestamp: Date.now(),
			model: this.model,
			provider: CLAUDE_CODE,
			api: CLAUDE_CODE,
			usage: noUsage(),
			stopReason: cut ? "aborted" : "stop",
		});
	}

	used(use: ClaudeToolUse): void {
		this.journal.appendCustomEntry(TOOL_ENTRY, use);
	}

	/** Ends a turn whose words are in Claude Code's own record. */
	ended(session: string, tokens: ClaudeTokens): void {
		const totalTokens =
			tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
		if (totalTokens)
			this.journal.appendUsage("turn", CLAUDE_CODE, this.model, {
				...noUsage(),
				...tokens,
				totalTokens,
			});
		this.journal.appendCustomEntry(RECORD_ENTRY, {
			session,
			cwd: this.cwd,
		} satisfies ClaudeRecord);
	}
}
