// What a person decides about the chat's agent (#2572): the permission mode of each conversation, and the answer to
// each question a turn asks. A mode is written to the data folder. A question and "this exact command in this
// conversation" live in memory only: a new daemon starts with neither. The approval of the script or the draft waits in
// a place of its own (agent-stage-approval.ts), which no mode answers.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	isPiPermissionMode,
	PI_PERMISSION_ANSWERS,
	type PiPermissionAnswer,
	type PiPermissionMode,
	type PiPermissionRequest,
} from "@fishcut/core/agent";
import type { Decision } from "./agent-permission.ts";
import { atomicWriteFile } from "./storage.ts";

/** The mode a conversation starts in until a person saves another one. */
const FIRST_MODE: PiPermissionMode = "default";
const MODES_FILE = "agent-permission.json";

/** One conversation of one project (or of the workspace). */
export interface ConversationKey {
	readonly id: string;
	readonly conversation: string;
}
const keyOf = ({ id, conversation }: ConversationKey) =>
	JSON.stringify([id, conversation]);

export class PermissionModes {
	readonly #file: string;
	#default: PiPermissionMode = FIRST_MODE;
	readonly #conversations = new Map<string, PiPermissionMode>();

	constructor(dataDir: string) {
		this.#file = join(dataDir, MODES_FILE);
		// Anything in the file that is not a known mode counts as not saved, so damage never opens more.
		let saved: { default?: unknown; conversations?: unknown } | null = null;
		try {
			saved = JSON.parse(readFileSync(this.#file, "utf8"));
		} catch {
			/* not saved yet, or damaged */
		}
		if (isPiPermissionMode(saved?.default)) this.#default = saved.default;
		const conversations = saved?.conversations;
		if (conversations && typeof conversations === "object")
			for (const [key, mode] of Object.entries(conversations))
				if (isPiPermissionMode(mode)) this.#conversations.set(key, mode);
	}

	get default(): PiPermissionMode {
		return this.#default;
	}
	setDefault(mode: PiPermissionMode): void {
		this.#save(mode, this.#conversations);
		this.#default = mode;
	}

	of(key: ConversationKey): PiPermissionMode {
		return this.#conversations.get(keyOf(key)) ?? this.#default;
	}
	set(key: ConversationKey, mode: PiPermissionMode): void {
		const next = new Map(this.#conversations).set(keyOf(key), mode);
		this.#save(this.#default, next);
		this.#conversations.set(keyOf(key), mode);
	}
	/**
	 * A conversation keeps the mode it began with, so a default saved later never changes one that is under way. `from`
	 * is the conversation whose request this one carries on.
	 */
	begin(key: ConversationKey, from?: ConversationKey): void {
		if (!this.#conversations.has(keyOf(key)))
			this.set(key, from ? this.of(from) : this.#default);
	}

	#save(
		mode: PiPermissionMode,
		conversations: ReadonlyMap<string, PiPermissionMode>,
	) {
		atomicWriteFile(
			this.#file,
			JSON.stringify({
				default: mode,
				conversations: Object.fromEntries(conversations),
			}),
			0o600,
		);
	}
}

type Question = Extract<Decision, { action: "ask" }>["request"];

interface Pending {
	readonly request: PiPermissionRequest;
	readonly settle: (answer: PiPermissionAnswer) => void;
}

/** The questions that wait, per project, in the order they were asked. A person answers the first one. */
export class PermissionRequests {
	readonly #waiting = new Map<string, Pending[]>();

	/** The person's answer. Everything that ends the wait without one is `decline`. */
	ask(
		id: string,
		question: Question,
		signal: AbortSignal | undefined,
		/** Whether the answer can still be used, looked at while the question waits. */
		usable: () => boolean = () => true,
	): Promise<PiPermissionAnswer> {
		if (signal?.aborted || !usable()) return Promise.resolve("decline");
		const request: PiPermissionRequest = {
			...question,
			id: crypto.randomUUID(),
			answers:
				question.kind === "command"
					? PI_PERMISSION_ANSWERS
					: PI_PERMISSION_ANSWERS.filter((answer) => answer !== "conversation"),
		};
		return new Promise((resolve) => {
			const decline = () => pending.settle("decline");
			const watch = setInterval(() => {
				if (!usable()) decline();
			}, 250);
			const pending: Pending = {
				request,
				settle: (answer) => {
					clearInterval(watch);
					signal?.removeEventListener("abort", decline);
					const rest = this.#of(id).filter((other) => other !== pending);
					if (rest.length) this.#waiting.set(id, rest);
					else this.#waiting.delete(id);
					resolve(answer);
				},
			};
			this.#waiting.set(id, [...this.#of(id), pending]);
			signal?.addEventListener("abort", decline, { once: true });
		});
	}

	#of(id: string): readonly Pending[] {
		return this.#waiting.get(id) ?? [];
	}
	pending(id: string): PiPermissionRequest | undefined {
		return this.#of(id)[0]?.request;
	}
	count(id: string): number {
		return this.#of(id).length;
	}

	/** The person went to YOLO while these waited: they run, each one this once. */
	release(id: string): void {
		for (const { settle } of this.#of(id)) settle("once");
	}

	/** True when this answer was taken: the request is the one shown now, and it takes this answer. */
	answer(id: string, requestId: string, answer: PiPermissionAnswer): boolean {
		const first = this.#of(id)[0];
		if (first?.request.id !== requestId) return false;
		if (!first.request.answers.includes(answer)) return false;
		first.settle(answer);
		return true;
	}
}
