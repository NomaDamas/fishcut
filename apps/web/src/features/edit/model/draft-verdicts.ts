// A CapCut draft project refuses an edit whose settings CapCut cannot read (#1482). The screen learns it before a
// control is pressed (#1534): each control on screen hands over the commands its handler would send, built by the same
// builder, and the daemon judges them all against the committed draft without writing (`POST .../draft/judge`). The
// codec's judgement stays the only source: nothing here knows which settings are refused, only what the daemon said
// about the commands it was shown. Fail open: no answer, an error or an answer for another revision dims nothing,
// and the commit guard still judges every real edit.
import { DRAFT_JUDGE_CASES } from "@fishcut/core/protocol";
import {
	type CommandJson,
	DaemonError,
	type DraftJudgeAnswer,
	type DraftVerdict,
	daemon,
} from "@/shared/api";
import { Store } from "@/shared/lib";
import { FIELD_LABELS } from "../lib/look.ts";

/** A case the daemon refused, as the screen shows it. */
export interface DraftRefusal {
	code: string;
	/** The Korean sentence for the tooltip and the warning band. */
	reason: string;
	/** The 조각 outside the CapCut draft the refusal names (`details.segments`), for the band's "그 조각 선택". */
	segments?: readonly string[];
}

/** What a control would send: one command or a batch; null or empty when it has nothing to send now. */
export type DraftCase = CommandJson | readonly CommandJson[] | null | undefined;

/** A case as a batch (the shape the daemon judges and the key is made of). */
export const caseCommands = (c: DraftCase): readonly CommandJson[] =>
	!c ? [] : Array.isArray(c) ? c : [c as CommandJson];

/** The key of a case: the commands themselves, so two controls that would send the same batch share one answer. */
export const draftCaseKey = (commands: readonly CommandJson[]): string =>
	JSON.stringify(commands);

/**
 * The reason a refused case shows: a sentence from the refused values' names where the screen has a name for every
 * one of them, else the daemon's message as it is (as the warning band shows any refusal).
 */
export function refusalReason(
	refused: NonNullable<DraftVerdict["refused"]>,
): string {
	const names = (refused.fields ?? []).map((f) => {
		const label = FIELD_LABELS[f.field];
		return label === undefined
			? undefined
			: f.keyframes
				? `${label} 키프레임`
				: label;
	});
	if (names.length === 0 || names.some((n) => n === undefined))
		return refused.message;
	return `CapCut이 읽지 못하는 값(${[...new Set(names)].join(", ")})이라 초안 프로젝트에서는 바꿀 수 없습니다`;
}

/** The 조각 ids a refusal's `details.segments` names (#1534), or none. */
export function draftSegmentsOf(body: unknown): readonly string[] {
	const segments = (body as { details?: { segments?: unknown } } | undefined)
		?.details?.segments;
	return Array.isArray(segments)
		? segments.filter((x): x is string => typeof x === "string")
		: [];
}

/** A verdict's refusal as the screen keeps it. */
function refusalOf(
	refused: NonNullable<DraftVerdict["refused"]>,
): DraftRefusal {
	const segments = draftSegmentsOf(refused);
	return {
		code: refused.code,
		reason: refusalReason(refused),
		...(segments.length > 0 ? { segments } : {}),
	};
}

/** A judge request the daemon refuses as a whole with the draft's own state (not `revision_changed`). */
const WHOLE_DRAFT_CODES = new Set([
	"draft_changed",
	"draft_missing",
	"draft_refused",
]);

/** One return to Fishcut's window drops the answers once: a focus and a visibility event within this gap are one. */
export const RETURN_GAP_MS = 2000;

type Judge = (
	projectId: string,
	cases: { [key: string]: CommandJson[] },
) => Promise<DraftJudgeAnswer>;

interface Wanted {
	commands: CommandJson[];
	holders: number;
}

export class DraftVerdicts {
	/** Bumped whenever what `refusal` answers may have changed (the hook re-reads then). */
	readonly store = new Store<number>(0);
	#draft = false;
	#revision: number | null = null;
	readonly #wanted = new Map<string, Wanted>();
	/** Refusals of the current revision, by case key; a key here with null was judged and not refused. */
	readonly #answers = new Map<string, DraftRefusal | null>();
	/** Keys asked (or failed) at the current revision: not asked again until the revision changes. */
	readonly #asked = new Set<string>();
	#timer: ReturnType<typeof setTimeout> | undefined;
	#stopped = false;
	/** Bumped whenever every answer may be old: a request asked before it sets nothing. */
	#epoch = 0;
	/**
	 * The daemon refused a whole request with the draft's own state (`draft_changed`, `draft_missing`,
	 * `draft_refused`): nothing is known, so nothing is dimmed or asked until the next revision or `invalidate()`.
	 */
	#blind = false;
	/** When `returned()` last dropped the answers (ms of `now`). */
	#lastReturn = Number.NEGATIVE_INFINITY;
	/** A request at this revision ended in `revision_changed` and its cases were asked once more. */
	#askedAgain = false;

	constructor(
		readonly projectId: string,
		private readonly options: { debounceMs?: number; judge?: Judge } = {},
	) {}

	/**
	 * The mirror's state: whether this is a draft project and its committed revision. A new revision drops every
	 * answer (they judged another document) and asks again for the controls on screen.
	 */
	follow(draft: boolean, revision: number | null): void {
		if (draft === this.#draft && revision === this.#revision) return;
		this.#draft = draft;
		this.#revision = revision;
		this.#forget();
	}

	/**
	 * Every answer may be old without a new revision: the draft was written without a commit (a waiting job's result,
	 * `draft_written`), or the event stream reconnected (events may have been missed). Drops them all and asks again,
	 * so an old "refused" never holds an edit back.
	 */
	invalidate(): void {
		this.#forget();
	}

	/**
	 * Fishcut's window got the focus back or became visible: the person may have downloaded a font or an effect, or
	 * saved the draft, in CapCut, and neither sends an event. Drops the answers and asks again, at most once in
	 * `RETURN_GAP_MS` (focus and visibility come together on one return).
	 */
	returned(now = performance.now()): void {
		// not a draft project: nothing is asked, so a return changes nothing
		if (!this.#draft || now - this.#lastReturn < RETURN_GAP_MS) return;
		this.#lastReturn = now;
		this.#forget();
	}

	#forget(): void {
		this.#epoch++;
		this.#blind = false;
		this.#answers.clear();
		this.#asked.clear();
		this.#askedAgain = false;
		this.#changed();
		this.#schedule();
	}

	/** A control on screen wants these cases judged; the returned function lets them go (the control left the screen). */
	want(cases: readonly DraftCase[]): () => void {
		const keys: string[] = [];
		for (const c of cases) {
			const commands = caseCommands(c);
			if (commands.length === 0) continue;
			const key = draftCaseKey(commands);
			keys.push(key);
			const w = this.#wanted.get(key);
			if (w) w.holders++;
			else this.#wanted.set(key, { commands: [...commands], holders: 1 });
		}
		this.#schedule();
		return () => {
			for (const key of keys) {
				const w = this.#wanted.get(key);
				if (!w) continue;
				if (--w.holders <= 0) this.#wanted.delete(key);
			}
		};
	}

	/** The refusal of these commands at the current revision; null when not refused, unknown or not a draft project. */
	refusal(c: DraftCase): DraftRefusal | null {
		const commands = caseCommands(c);
		if (!this.#draft || this.#blind || commands.length === 0) return null;
		return this.#answers.get(draftCaseKey(commands)) ?? null;
	}

	/** Asks again for the controls on screen (after `stop`, as a page that mounts twice does). */
	start(): void {
		this.#stopped = false;
		this.#asked.clear();
		this.#schedule();
	}

	stop(): void {
		this.#stopped = true;
		clearTimeout(this.#timer);
	}

	#changed(): void {
		this.store.set((n) => n + 1);
	}

	#schedule(): void {
		if (this.#stopped || this.#blind || !this.#draft || this.#revision === null)
			return;
		clearTimeout(this.#timer);
		this.#timer = setTimeout(
			() => void this.#flush(),
			this.options.debounceMs ?? 150,
		);
	}

	async #flush(): Promise<void> {
		if (this.#stopped || !this.#draft || this.#revision === null) return;
		const revision = this.#revision;
		const epoch = this.#epoch;
		const due = [...this.#wanted].filter(([key]) => !this.#asked.has(key));
		for (let i = 0; i < due.length; i += DRAFT_JUDGE_CASES) {
			// the revision moved while a chunk was asked (or failed, a 409 revision_changed): the rest belongs to the
			// old revision, and the new one asks for itself
			if (this.#stopped || this.#blind || this.#epoch !== epoch) return;
			const chunk = due.slice(i, i + DRAFT_JUDGE_CASES);
			for (const [key] of chunk) this.#asked.add(key);
			let answer: DraftJudgeAnswer;
			try {
				answer = await (this.options.judge ?? daemon.judgeDraft)(
					this.projectId,
					Object.fromEntries(chunk.map(([key, w]) => [key, w.commands])),
				);
			} catch (error) {
				// the draft's own state answers for the whole request (CapCut saved it, it is gone, it cannot be
				// written): every answer may be wrong now, so none is kept until the next revision or invalidate()
				if (
					error instanceof DaemonError &&
					WHOLE_DRAFT_CODES.has(error.code) &&
					this.#epoch === epoch
				) {
					this.#blind = true;
					this.#answers.clear();
					this.#changed();
					return;
				}
				// the daemon wrote the draft without a commit (a waiting job result) while judging: the revision is
				// the same, so these cases are asked once more; any other failure leaves them undimmed (fail open)
				// until the next revision
				if (
					error instanceof DaemonError &&
					error.code === "revision_changed" &&
					this.#epoch === epoch &&
					!this.#askedAgain
				) {
					this.#askedAgain = true;
					for (const [key] of chunk) this.#asked.delete(key);
					this.#schedule();
				}
				continue;
			}
			// judged against another document than the one on screen: dims nothing
			if (
				this.#stopped ||
				answer.revision !== revision ||
				this.#epoch !== epoch
			)
				return;
			for (const [key] of chunk) {
				const refused = answer.verdicts?.[key]?.refused;
				this.#answers.set(key, refused ? refusalOf(refused) : null);
			}
			this.#changed();
		}
	}
}

/**
 * Calls `verdicts.returned()` when Fishcut's window gets the focus back or becomes visible again (the person was in
 * CapCut). Returns the function that stops listening.
 */
export function watchWindowReturns(
	verdicts: Pick<DraftVerdicts, "returned">,
	win: Pick<Window, "addEventListener" | "removeEventListener"> = window,
	doc: Pick<
		Document,
		"addEventListener" | "removeEventListener" | "visibilityState"
	> = document,
): () => void {
	const onFocus = () => verdicts.returned();
	const onVisibility = () => {
		if (doc.visibilityState === "visible") verdicts.returned();
	};
	win.addEventListener("focus", onFocus);
	doc.addEventListener("visibilitychange", onVisibility);
	return () => {
		win.removeEventListener("focus", onFocus);
		doc.removeEventListener("visibilitychange", onVisibility);
	};
}
