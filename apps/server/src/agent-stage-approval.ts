// 승인 카드 (glossary, #2791): the chat's agent asks for the approval of the script or the draft with `fishcut_cli stage
// approve`, and waits here until the person answers. It asks in every permission mode, so it waits apart from the
// permission requests, which YOLO answers. What the card shows is read, and an approval is written, by the CLI alone
// (`stage card` and `stage approve --card`, apps/cli/src/stage.ts): the daemon has no second way to write stages.json.
import {
	type PiDraftApproval,
	type PiScriptApproval,
	type PiStageApproval,
	shownText,
} from "@fishcut/core/agent";
import type { Json } from "@fishcut/core/kernel";
import type { ConversationKey } from "./agent-approvals.ts";
import { apiError, safeDiagnostic } from "./errors.ts";
import type { Body } from "./route-io.ts";

type Card = Omit<PiScriptApproval, "id"> | Omit<PiDraftApproval, "id">;

/** How a request ended. `changed`: the project is no longer what the card showed, so nothing was recorded. */
export type StageOutcome =
	| { readonly end: "approved" }
	| { readonly end: "declined" }
	| {
			readonly end: "changed";
			/** For the agent. */
			readonly reason: string;
			/** For the person: what is no longer as the card showed it. */
			readonly what: string;
	  };

interface Waiting {
	readonly approval: PiStageApproval;
	/** Records the approval. It throws when it may work the next time: the request then still waits. */
	readonly record: () => Promise<StageOutcome>;
	readonly settle: (outcome: StageOutcome) => void;
	/** The person approved and the record is being written: a second answer is not taken. */
	recording: boolean;
}

/** The approval that waits in each project. A turn runs its Fishcut tools one after the other, so there is one. */
export class StageApprovals {
	readonly #waiting = new Map<string, Waiting>();

	ask(
		id: string,
		card: Card,
		record: () => Promise<StageOutcome>,
		signal: AbortSignal | undefined,
	): Promise<StageOutcome> {
		if (signal?.aborted) return Promise.resolve({ end: "declined" });
		if (this.#waiting.has(id))
			return Promise.reject(new Error("another approval waits already"));
		return new Promise((resolve) => {
			const stop = () => waiting.settle({ end: "declined" });
			const waiting: Waiting = {
				approval: { ...card, id: crypto.randomUUID() },
				record,
				recording: false,
				settle: (outcome) => {
					signal?.removeEventListener("abort", stop);
					if (this.#waiting.get(id) === waiting) this.#waiting.delete(id);
					resolve(outcome);
				},
			};
			this.#waiting.set(id, waiting);
			signal?.addEventListener("abort", stop, { once: true });
		});
	}

	pending(id: string): PiStageApproval | undefined {
		return this.#waiting.get(id)?.approval;
	}

	/** The person's answer; undefined when this request waits for none (any more). */
	async answer(
		id: string,
		requestId: string,
		approved: boolean,
	): Promise<StageOutcome | undefined> {
		const waiting = this.#waiting.get(id);
		if (waiting?.approval.id !== requestId || waiting.recording) return;
		let outcome: StageOutcome = { end: "declined" };
		if (approved) {
			waiting.recording = true;
			try {
				outcome = await waiting.record();
			} finally {
				waiting.recording = false;
			}
		}
		waiting.settle(outcome);
		return outcome;
	}

	/** The turn ended. */
	cancel(id: string): void {
		this.#waiting.get(id)?.settle({ end: "declined" });
	}
}

/** `POST .../agent/approval` with `{id, stage_approved}`. No other body answers a card, and this one answers nothing else. */
export async function answerStage(
	host: {
		readonly permissions: { readonly stages: StageApprovals };
		ownsTurn(id: string, conversation: string): boolean;
	},
	key: ConversationKey,
	{ id, stage_approved: approved }: Body,
): Promise<void> {
	if (typeof id !== "string" || typeof approved !== "boolean")
		throw apiError(
			400,
			"bad_params",
			'An approval ID and a boolean "stage_approved" are required.',
		);
	let outcome: StageOutcome | undefined;
	try {
		if (host.ownsTurn(key.id, key.conversation))
			outcome = await host.permissions.stages.answer(key.id, id, approved);
	} catch (error) {
		throw apiError(
			503,
			"approval_not_recorded",
			`승인을 기록하지 못했습니다(${safeDiagnostic(error, 200)}).`,
			{ retryable: true },
		);
	}
	if (!outcome)
		throw apiError(
			409,
			"approval_expired",
			"이 승인 요청은 이미 처리되었거나 종료되었습니다.",
		);
	if (outcome.end === "changed")
		throw apiError(
			409,
			"approval_changed",
			`기다리는 동안 ${outcome.what} 바뀌어 승인을 기록하지 않았습니다. 에이전트에게 다시 요청하라고 알렸습니다.`,
		);
}

// ---------- the agent's side ----------

/** What the tool may do for the turn that runs now. */
export interface StageAsks {
	person(): "here" | "nobody" | "elsewhere";
	/** Writes what an autosave could not, so the card is of the draft the editor shows. Throws when it still cannot. */
	save(): void;
	ask(
		card: Card,
		record: () => Promise<StageOutcome>,
		signal: AbortSignal | undefined,
	): Promise<StageOutcome>;
}

type Cli = (
	args: readonly string[],
	signal?: AbortSignal,
) => Promise<{ readonly code: number; readonly body: Record<string, unknown> }>;

const NOBODY = {
	nobody: {
		code: "approval_unattended",
		message:
			"Nobody can answer here, so no card was shown and nothing was recorded. Stop before what needs this approval and tell the user what is ready to approve. They can go on in this conversation in the Fishcut app or in `fishcut` in a terminal.",
	},
	elsewhere: {
		code: "approval_not_here",
		message:
			"This conversation cannot show an approval card: it was asked from another device, or it is about a reference video. Nothing was recorded. Ask the user to go on in the video's own conversation on their Mac, in the Fishcut app or in `fishcut` in a terminal.",
	},
} as const;

/**
 * The refusals of `stage approve` that mean the project is no longer what the card showed. After any other one (another
 * writer holds the record, the disk is full) nothing changed, and another press may work.
 */
const CHANGED = new Set([
	"approval_changed",
	"document_unreadable",
	"script_file_empty",
	"script_not_found",
	"script_outside_project",
	"stage_requires",
]);

const texts = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((item) => typeof item === "string");

function cardOf(body: Record<string, unknown>): Card | undefined {
	const { sha256, script_lines, name, duration_us, shows } = body;
	if (typeof sha256 !== "string") return;
	if (texts(script_lines))
		return {
			kind: "script",
			sha256,
			lines: script_lines.map((line) => shownText(line)),
		};
	if (
		typeof name === "string" &&
		typeof duration_us === "number" &&
		texts(shows)
	)
		return {
			kind: "draft",
			sha256,
			name: shownText(name),
			duration_us,
			checks: shows.map((path) => shownText(path)),
		};
	return;
}

/** `fishcut_cli stage approve <id>`: shows the card and answers when the person has. */
export async function approveByCard({
	stage,
	script,
	asks,
	cli,
	told,
	signal,
}: {
	stage: string;
	/** The production note with the script. */
	script: string | undefined;
	asks: StageAsks | undefined;
	cli: Cli;
	/** Takes paths and secrets out of a sentence for the model. */
	told: (message: string) => string;
	signal: AbortSignal | undefined;
}): Promise<Json> {
	const no = (code: string, message: string, reason?: string): Json => ({
		ok: false,
		code,
		stage,
		message,
		...(reason ? { reason } : {}),
	});
	const person = asks?.person() ?? "elsewhere";
	if (!asks || person !== "here") {
		const { code, message } =
			NOBODY[person === "nobody" ? "nobody" : "elsewhere"];
		return no(code, message);
	}
	const refusal = ({ error }: Record<string, unknown>) => {
		const { code, message } = (error ?? {}) as Record<string, unknown>;
		return {
			code: typeof code === "string" ? code : "cli_failed",
			reason: typeof message === "string" ? told(message) : "",
		};
	};
	const given = [
		stage,
		...(script === undefined ? [] : [`--script=${script}`]),
	];

	try {
		asks.save();
	} catch (error) {
		return no(
			"document_unsaved",
			"The project's last edit is not on disk, so no card was shown. Tell the user, and try again when it is saved.",
			told(safeDiagnostic(error, 200)),
		);
	}
	const { body } = await cli(["stage", "card", ...given], signal);
	const card = body.ok === true ? cardOf(body) : undefined;
	if (!card) {
		const { code, reason } = refusal(body);
		return no(
			code,
			"No card was shown, because this could not be recorded now. Do what the reason says first (stage status lists the stages), then call stage approve again.",
			reason,
		);
	}
	const outcome = await asks.ask(
		card,
		async () => {
			asks.save();
			// without the turn's signal: a person who approved and then stopped the turn did approve
			const recorded = await cli([
				...["stage", "approve", ...given],
				`--card=${card.sha256}`,
			]);
			if (recorded.body.ok === true) return { end: "approved" };
			const { code, reason } = refusal(recorded.body);
			if (!CHANGED.has(code)) throw new Error(reason || code);
			const what = card.kind === "script" ? "대본이" : "초안이나 확인 기록이";
			return {
				end: "changed",
				reason,
				what: code === "stage_requires" ? "승인에 필요한 앞 단계가" : what,
			};
		},
		signal,
	);
	if (outcome.end === "approved") return { ok: true, stage, approved: true };
	if (outcome.end === "declined")
		return no(
			"approval_declined",
			"The user did not approve, and nothing was recorded. Do not ask again for the same thing in this turn. Ask what they want changed.",
		);
	return no(
		"approval_changed",
		"What the card showed changed while it waited, so nothing was recorded. Look at what changed, then call stage approve again to show the user the new one.",
		outcome.reason,
	);
}
