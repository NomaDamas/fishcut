// One turn that this computer's Claude Code answers in place of Pi (#2826): a process of its own, started for the turn
// and gone with it, which speaks the documented stream-json both ways. The person's words go to it as they were typed.
// What it says and does goes into the conversation (claude-journal.ts); how it is started is in claude-code.ts, and what
// it may do and the `fishcut` command it has are in claude-tools.ts.
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { PiAgentAction } from "@fishcut/core/agent";
import {
	type ClaudeCommand,
	type ClaudeRun,
	claudeSaid,
	type ReadyClaude,
} from "./claude-code.ts";
import {
	type ClaudeContext,
	ClaudeJournal,
	type ClaudeTokens,
	type HiddenNote,
} from "./claude-journal.ts";
import {
	type ClaudePlace,
	ClaudeTools,
	type ClaudeToolsOptions,
	claudeNote,
	shownTool,
} from "./claude-tools.ts";
import { skillAt, toolFacts } from "./tool-facts.ts";

// ---------- the process ----------

/** A part of a message. Another program wrote it, so nothing in it is certain. */
interface Block {
	readonly type?: unknown;
	readonly text?: unknown;
	readonly id?: unknown;
	readonly name?: unknown;
	readonly input?: unknown;
	readonly tool_use_id?: unknown;
	readonly is_error?: unknown;
}
/** What is read of a line that Claude Code prints. */
interface Line {
	readonly type?: unknown;
	readonly uuid?: unknown;
	readonly session_id?: unknown;
	/** Set on what a subagent says and does. */
	readonly parent_tool_use_id?: unknown;
	readonly isReplay?: unknown;
	readonly aborted?: unknown;
	readonly error?: unknown;
	readonly message?: { readonly content?: unknown };
	readonly event?: {
		readonly type?: unknown;
		readonly delta?: { readonly type?: unknown; readonly text?: unknown };
	};
	readonly is_error?: unknown;
	readonly result?: unknown;
	readonly errors?: unknown;
	readonly usage?: unknown;
}
const blocksOf = (line: Line): readonly Block[] => {
	const content = line.message?.content;
	return Array.isArray(content) ? content : [];
};

/** The person's own words. Claude Code then takes nothing in them for a command or a file to read. */
const typed = (text: string, uuid: string, priority?: "next" | "later") => ({
	type: "user",
	uuid,
	client_composed: true,
	origin: { kind: "human" },
	message: { role: "user", content: [{ type: "text", text }] },
	...(priority ? { priority } : {}),
});
/** Words of Fishcut's own, marked as such. */
const told = (text: string) => ({
	type: "user",
	isSynthetic: true,
	client_composed: true,
	message: { role: "user", content: [{ type: "text", text }] },
});

const TERMINATE_AFTER_MS = 3000;
const KILL_AFTER_MS = 6000;

/** A started `claude -p`: messages in, lines out. */
class ClaudeProcess {
	readonly #child: ChildProcessWithoutNullStreams;
	/** Settles when it has ended, with what it said beside its lines. */
	readonly ended: Promise<string>;
	#listens = true;
	#killed = false;
	#stopping: Promise<unknown> | undefined;

	constructor(command: ClaudeCommand, cwd: string, read: (line: Line) => void) {
		const child = spawn(command.program, command.args, {
			cwd,
			env: command.env,
			// a Ctrl-C in the terminal a daemon runs in must not reach it: Fishcut ends it itself
			detached: true,
			stdio: ["pipe", "pipe", "pipe"],
		});
		this.#child = child;
		// it may end before it has read everything; `ended` then says why
		child.stdin.on("error", () => {});
		let rest = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (data: string) => {
			const lines = (rest + data).split("\n");
			rest = lines.pop() ?? "";
			for (const line of lines) {
				if (this.#killed) return;
				let said: unknown;
				try {
					said = JSON.parse(line);
				} catch {
					continue;
				}
				read(Object(said));
			}
		});
		let beside = "";
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (data: string) => {
			beside = (beside + data).slice(-4096);
		});
		this.ended = new Promise((resolve) => {
			child.once("error", (error) => resolve(error.message));
			child.once("close", () => resolve(beside));
		});
	}

	/** Whether it still takes messages. */
	get listens(): boolean {
		return this.#listens;
	}
	send(message: object): void {
		this.#child.stdin.write(`${JSON.stringify(message)}\n`);
	}
	/** It ends by itself once it has answered what it was sent. */
	finish(): void {
		this.#listens = false;
		this.#child.stdin.end();
	}
	/** Ends the turn the way Claude Code keeps it as an ended one, and harder when it does not end. */
	stop(): Promise<unknown> {
		this.#stopping ??= (async () => {
			this.#listens = false;
			this.#child.kill("SIGINT");
			const harder = [
				setTimeout(() => this.#child.kill("SIGTERM"), TERMINATE_AFTER_MS),
				setTimeout(() => this.#child.kill("SIGKILL"), KILL_AFTER_MS),
			];
			await this.ended;
			for (const timer of harder) clearTimeout(timer);
		})();
		return this.#stopping;
	}
	/** Ends it at once. What it had printed by then and nobody has read is not read any more. */
	kill(): void {
		this.#killed = true;
		this.#child.kill("SIGKILL");
	}
}

/** Why Claude Code gave no answer, in its own words. Fishcut asks no other model and no other account by itself. */
const refused = (said: unknown) =>
	`Claude Code가 답하지 못했습니다. (${claudeSaid(said) || "원인 미확인"}) 다른 모델이나 계정으로 다시 보내지 않았습니다.`;
const NOT_ASKED =
	"Claude Code가 Fishcut에 묻지 않고 도구를 실행해 이 응답을 멈췄습니다. 조직이 정한 Claude Code 설정이 훅을 꺼 두었는지 확인하세요.";
const OVER = "응답이 이미 끝났습니다.";

/** What a failed run says: the error of its result, or of the program itself. */
const failureOf = (line: Line): string => {
	const { result, errors } = line;
	if (typeof result === "string" && result) return result;
	return Array.isArray(errors) ? errors.join(" ") : "";
};

// ---------- a turn ----------

export interface ClaudeTurnEvents {
	/** The answer so far, or "" once it stands in the journal. */
	partial(text: string): void;
	/** The journal row of the words that are answered from here on. */
	asked(row: string): void;
	action(call: string, action: Omit<PiAgentAction, "id">): void;
	/** A command that was Fishcut's own: what it did is told for itself. */
	forget(call: string): void;
	/** Why there is no whole answer; null once there is one. */
	failed(why: string | null): void;
}

export interface ClaudeTurnOptions {
	readonly claude: ReadyClaude;
	readonly run: Pick<ClaudeRun, "model" | "effort">;
	readonly cwd: string;
	readonly dataDir: string;
	readonly journal: SessionManager;
	readonly place: ClaudePlace;
	readonly tools: Omit<ClaudeToolsOptions, "calls">;
	/** The SKILL.md of each skill the person named with @ in the request. */
	readonly named: readonly string[];
	readonly events: ClaudeTurnEvents;
}

/** After its answer the program ends at once. This long without a word from it, something in it is stuck. */
const LINGER_MS = 15_000;

/** What `PiAgentHost` does with the session of a turn, done with Claude Code. */
export class ClaudeTurn {
	readonly #journal: ClaudeJournal;
	readonly #tools: ClaudeTools;
	readonly #tokens: ClaudeTokens = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
	};
	/** The calls of the turn, and whether a subagent made them. */
	readonly #calls = new Map<
		string,
		{ name: string; path: unknown; own: boolean }
	>();
	/** Words the person sent into the turn that Claude has not taken up yet, by the ID they go under. */
	readonly #waiting = new Map<
		string,
		{ text: string; when: "next" | "later" }
	>();
	#program: ClaudeProcess | undefined;
	#session: string | undefined;
	#request = "";
	#partial = "";
	#failure: string | undefined;
	/** Claude has the words of the turn, and what follows is about them. */
	#heard = false;
	/** They have been answered, or the person was told why not. */
	#answered = false;
	/** Why a run ended before Claude had them. */
	#unheard = "";
	#over = false;
	#linger: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly options: ClaudeTurnOptions) {
		const { journal, run, cwd, events } = options;
		this.#journal = new ClaudeJournal(journal, run.model, cwd);
		this.#tools = new ClaudeTools(options.place, {
			...options.tools,
			calls: {
				began: ({ id, shell, ...call }) => {
					if (shell) events.forget(shell);
					events.action(id, { ...call, status: "running" });
				},
				ended: ({ id, tool, operation }, failed, details) => {
					const call = { tool, ...(operation ? { operation } : {}) };
					this.#journal.used({
						id,
						...call,
						...(failed
							? { failed: true }
							: toolFacts(tool, details, operation)),
					});
					events.action(id, { ...call, status: failed ? "failed" : "done" });
				},
			},
		});
	}

	/** Keeps a hidden note for the words that come next. */
	async note(note: HiddenNote): Promise<void> {
		this.#journal.noted(note);
	}

	async prompt(text: string): Promise<void> {
		this.options.events.asked(this.#journal.asked(text));
		await this.#answer(text);
	}

	/** Carries on in a new project what was asked before it was made: `request` stands in its journal already. */
	async carryOn(notice: string, request: string): Promise<void> {
		await this.#answer(request, notice);
	}

	/** Claude reads it as soon as the tools it is running are done. */
	async steer(text: string): Promise<void> {
		this.#say(text, "next");
	}
	/** Claude reads it after this answer. */
	async followUp(text: string): Promise<void> {
		this.#say(text, "later");
	}

	async abort(): Promise<void> {
		this.#over = true;
		// what a command started outside the sandbox can be found only while the command runs
		this.#tools.ended();
		await this.#program?.stop();
	}

	dispose(): void {
		this.#over = true;
		clearTimeout(this.#linger);
		this.#program?.kill();
		void this.#tools.close();
	}

	#say(text: string, when: "next" | "later"): void {
		if (this.#over || this.#program?.listens === false) throw new Error(OVER);
		const id = crypto.randomUUID();
		this.#waiting.set(id, { text, when });
		this.#program?.send(typed(text, id, when));
	}

	async #answer(text: string, notice?: string): Promise<void> {
		try {
			const context = this.#journal.context(true);
			let why = await this.#run(text, context, notice);
			// Claude Code cannot go on with its record, which may be deleted: once more, with the words that were in it
			if (context.session && !this.#heard && !this.#over)
				why = await this.#run(text, this.#journal.context(false), notice);
			if (!this.#answered && !this.#over) this.#fail(refused(why));
		} finally {
			this.#over = true;
			clearTimeout(this.#linger);
			await this.#tools.close();
			if (this.#partial.trim()) this.#journal.answered(this.#partial, true);
			this.#flow("");
			if (this.#session && this.#heard)
				this.#journal.ended(this.#session, this.#tokens);
			// typed into the turn and never read: they stay in the conversation, and the next turn has them
			for (const unread of this.#waiting.values())
				this.#journal.asked(unread.text);
		}
	}

	/** One process, from the words to its end. Resolves with why it gave no answer, if it did not. */
	async #run(
		text: string,
		{ session, said }: ClaudeContext,
		notice: string | undefined,
	): Promise<string> {
		const { claude, run, cwd, place, named, tools } = this.options;
		const { names, pluginDir } = this.#tools;
		const command = claude.command({
			...run,
			session: {
				id: session ?? crypto.randomUUID(),
				resume: session !== undefined,
			},
			tools: names,
			hookSocket: place.hookSocket,
			...(pluginDir ? { pluginDir } : {}),
			note: claudeNote(tools.conversation),
		});
		if (this.#over) return "";
		const before = [
			said,
			named.length &&
				`The user picked these Fishcut skills for the request. Read each file first: ${named.join(", ")}`,
			notice,
		].filter(Boolean);
		this.#unheard = "";
		const program = new ClaudeProcess(command, cwd, (line) => this.#read(line));
		this.#program = program;
		if (before.length)
			program.send({ ...told(before.join("\n\n")), shouldQuery: false });
		this.#request = crypto.randomUUID();
		program.send(typed(text, this.#request));
		for (const [id, more] of this.#waiting)
			program.send(typed(more.text, id, more.when));
		const beside = await program.ended;
		return this.#unheard || beside;
	}

	#fail(why: string): void {
		this.#failure ??= why;
		this.#answered = true;
		this.options.events.failed(this.#failure);
	}
	#flow(text: string): void {
		this.#partial = text;
		this.options.events.partial(text);
	}

	// ---------- what Claude Code prints ----------

	#read(line: Line): void {
		if (typeof line.session_id === "string") this.#session = line.session_id;
		const own = !line.parent_tool_use_id;
		if (line.type === "stream_event" && own) this.#streams(line);
		if (line.type === "assistant") this.#saysOrCalls(line, own);
		if (line.type === "user" && line.isReplay) this.#hears(line);
		else if (line.type === "user") this.#gotResults(line);
		if (line.type === "result") this.#ends(line);
	}

	#streams({ event }: Line): void {
		this.#heard = true;
		const { type, delta } = event ?? {};
		if (type === "content_block_delta" && delta?.type === "text_delta")
			this.#flow(this.#partial + delta.text);
	}

	#saysOrCalls(line: Line, own: boolean): void {
		for (const { type, text, id, name, input } of blocksOf(line)) {
			if (type === "text" && typeof text === "string" && own) {
				this.#flow("");
				if (line.error) this.#fail(refused(text));
				else if (text.trim()) {
					this.#journal.answered(text, line.aborted === true);
					this.#failure = undefined;
					this.options.events.failed(null);
				}
			}
			if (
				type !== "tool_use" ||
				typeof id !== "string" ||
				typeof name !== "string"
			)
				continue;
			this.#calls.set(id, { name, path: Object(input).file_path, own });
			const tool = own && shownTool(name);
			if (tool) this.options.events.action(id, { tool, status: "running" });
		}
	}

	#gotResults(line: Line): void {
		for (const block of blocksOf(line)) {
			const id = block.tool_use_id;
			if (block.type !== "tool_result" || typeof id !== "string") continue;
			const failed = block.is_error === true;
			if (!failed && !this.#tools.allowed(id)) {
				this.#over = true;
				this.#fail(NOT_ASKED);
				this.#program?.kill();
				return;
			}
			this.#tools.ended(id);
			const call = this.#calls.get(id);
			const tool = call?.own && shownTool(call.name);
			if (!tool) continue;
			if (this.#tools.usedFishcut(id)) {
				this.options.events.forget(id);
				continue;
			}
			const skill =
				tool === "read" && !failed && typeof call.path === "string"
					? skillAt(this.options.dataDir, call.path)
					: undefined;
			this.#journal.used({
				id,
				tool,
				...(failed ? { failed: true } : {}),
				...(skill ? { skill } : {}),
			});
			this.options.events.action(id, {
				tool,
				status: failed ? "failed" : "done",
			});
		}
	}

	/** Claude has taken up words that were sent. */
	#hears({ uuid }: Line): void {
		if (uuid === this.#request) this.#heard = true;
		const more = this.#waiting.get(String(uuid));
		if (!more) return;
		clearTimeout(this.#linger);
		this.#waiting.delete(String(uuid));
		this.options.events.asked(this.#journal.asked(more.text));
	}

	/** The end of an answer. What was put before the person's words gets one too, with nothing in it. */
	#ends(line: Line): void {
		const usage = Object(line.usage) as Record<string, unknown>;
		const count = (field: string) => Number(usage[field]) || 0;
		this.#tokens.input += count("input_tokens");
		this.#tokens.output += count("output_tokens");
		this.#tokens.cacheRead += count("cache_read_input_tokens");
		this.#tokens.cacheWrite += count("cache_creation_input_tokens");
		const failed = line.is_error === true;
		if (!this.#heard) {
			if (failed) this.#unheard = failureOf(line);
			return;
		}
		if (failed && !this.#over) this.#fail(refused(failureOf(line)));
		this.#answered = true;
		// what still waits is taken up next, and more may be sent into that answer
		if (!this.#waiting.size) this.#program?.finish();
		clearTimeout(this.#linger);
		this.#linger = setTimeout(() => void this.#program?.stop(), LINGER_MS);
	}
}

// ---------- one answer without a conversation ----------

/** Asks for one answer: no tools, no record, nothing of a conversation. */
export async function claudeAnswer(
	claude: ReadyClaude,
	ask: Pick<ClaudeRun, "model" | "effort" | "note"> & {
		readonly cwd: string;
		readonly text: string;
	},
	signal?: AbortSignal,
): Promise<string> {
	const { cwd, text, ...run } = ask;
	const command = claude.command({ ...run, tools: [] });
	signal?.throwIfAborted();
	let end: Line | undefined;
	const program = new ClaudeProcess(command, cwd, (line) => {
		if (line.type !== "result") return;
		end = line;
		program.finish();
	});
	const stop = () => void program.stop();
	signal?.addEventListener("abort", stop, { once: true });
	try {
		program.send(told(text));
		const beside = await program.ended;
		signal?.throwIfAborted();
		if (!end || end.is_error === true)
			throw new Error(refused((end && failureOf(end)) || beside));
		return typeof end.result === "string" ? end.result : "";
	} finally {
		signal?.removeEventListener("abort", stop);
	}
}
