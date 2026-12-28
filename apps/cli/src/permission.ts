// What the chat's agent asks in a terminal: a permission (#2572), or the approval of the script or the draft (#2791).
// How one is shown, and who answers it. The words of a request come from the daemon with every invisible character
// written as a code (protocol/agent-permission.ts); here each line of them gets a mark in front, so they cannot look
// like a line of Fishcut's own.
import {
	isStageApproval,
	PI_PERMISSION_WHY_LABELS,
	PI_STAGE_APPROVAL_WORDS,
	type PiPermissionRequest,
	type PiShownText,
	type PiStageApproval,
	permissionAnswerLabel,
	shownNote,
	shownText,
	videoLengthLabel,
} from "@fishcut/core/agent";

export type TerminalRequest = PiPermissionRequest | PiStageApproval;

const field = (label: string, shown: PiShownText): string[] => {
	const note = shownNote(shown);
	// Once more: a daemon of another build may not have written the codes.
	return [
		`  ${label}${note ? ` (${note})` : ""}`,
		...shownText(shown.text)
			.text.split("\n")
			.map((line) => `    | ${line}`),
	];
};

/** The script or the draft as lines: every line of the script, with its number. */
function stageText(approval: PiStageApproval): string {
	const { title, ask, after } = PI_STAGE_APPROVAL_WORDS[approval.kind];
	const lines = [`${title}: ${ask}`];
	if (approval.kind === "script") {
		const width = String(approval.lines.length).length;
		const note = shownNote({
			text: "",
			...(approval.lines.some((line) => line.altered) ? { altered: true } : {}),
		});
		lines.push(
			`  대본 ${approval.lines.length}줄${note ? ` (${note})` : ""}`,
			...approval.lines.map(
				(line, index) =>
					`    ${String(index + 1).padStart(width)} | ${shownText(line.text).text}`,
			),
		);
	} else {
		const { name, duration_us, checks } = approval;
		lines.push(
			...field("영상", {
				...name,
				text: `${name.text}, ${videoLengthLabel(duration_us)}`,
			}),
			"  확인 기록",
			...checks.map((check) => `    | ${shownText(check.text).text}`),
		);
	}
	return [...lines, `  ${after}`].join("\n");
}

/** The question as lines: what would happen, where, and why it is asked. */
export function requestText(request: TerminalRequest): string {
	if (isStageApproval(request)) return stageText(request);
	const lines = [`권한 요청: ${PI_PERMISSION_WHY_LABELS[request.why]}`];
	if (request.kind === "command") {
		lines.push(...field("명령", request.command));
		lines.push(...field("폴더", request.folder));
		if (request.reason)
			lines.push(...field("에이전트가 적은 이유", request.reason));
	} else if (request.kind === "tool") {
		lines.push(`  도구 ${shownText(request.tool).text}`);
		lines.push(...field("인자", request.input));
	} else {
		lines.push(
			...field(request.kind === "read" ? "읽을 곳" : "쓸 파일", request.path),
		);
		if (request.kind === "write" && request.content)
			lines.push(...field("내용", request.content));
	}
	return lines.join("\n");
}

/** The answers in the order of their numbers: what one is called, and the body that gives it. */
const answersOf = (
	request: TerminalRequest,
): readonly { readonly label: string; readonly body: object }[] =>
	isStageApproval(request)
		? [
				{ label: "승인", body: { stage_approved: true } },
				{ label: "거절", body: { stage_approved: false } },
			]
		: request.answers.map((decision) => ({
				label: permissionAnswerLabel(request.kind, decision),
				body: { decision },
			}));
const declineOf = (request: TerminalRequest): object =>
	isStageApproval(request)
		? { stage_approved: false }
		: { decision: "decline" };
/** What the kind of request is called. */
const nameOf = (request: TerminalRequest): string =>
	isStageApproval(request) ? "승인" : "권한";

export const answerMenu = (request: TerminalRequest): string =>
	answersOf(request)
		.map(({ label }, index) => `${index + 1} ${label}`)
		.join("  ");

/** The answer a typed line means; anything else is asked again, never taken as a yes. */
export const typedAnswer = (
	request: TerminalRequest,
	line: string,
): object | undefined =>
	/^[1-9]$/.test(line.trim())
		? answersOf(request)[Number(line.trim()) - 1]?.body
		: undefined;

/** Why nobody is asked where there is no terminal. */
export const NO_TERMINAL =
	"터미널이 아니어서 권한을 물을 수 없습니다. 샌드박스 밖에서 실행할 명령과 프로젝트 밖 파일은 거절합니다.";
const NO_TERMINAL_STAGE =
	"터미널이 아니어서 승인을 물을 수 없습니다. 거절로 답합니다.";

/**
 * Answers the questions of one chat, one at a time. `see` gets the request that waits now, at every look at the daemon:
 * a question that is gone (answered on another screen, or its turn ended) is taken off the terminal.
 */
export class PermissionPrompt {
	#asked: TerminalRequest | undefined;
	#question: AbortController | undefined;

	constructor(
		private readonly io: {
			readonly terminal: boolean;
			print(text: string): void;
			ask(prompt: string, signal: AbortSignal): Promise<string>;
			/** Sends the answer: `body` without the request's id. */
			answer(id: string, body: object): Promise<void>;
			/** `what`: the words for the request, "권한 요청" or "승인 요청". */
			failed(error: unknown, what: string): void;
		},
	) {}

	see(request: TerminalRequest | undefined): void {
		const before = this.#asked;
		if (request?.id === before?.id) return;
		if (this.#question && before) {
			this.#question.abort();
			this.#question = undefined;
			this.io.print(`${nameOf(before)} 요청이 끝났습니다.`);
		}
		this.#asked = request;
		if (request)
			void this.#put(request).catch((error: unknown) => {
				this.io.failed(error, `${nameOf(request)} 요청`);
				// if it still waits, the next look at the daemon asks it again
				if (this.#asked === request) this.#asked = undefined;
			});
	}

	/** The terminal is gone: a question still on it is declined, since nobody can answer it here any more. */
	async close(): Promise<void> {
		const request = this.#asked;
		if (!this.#question || !request) return;
		this.#question.abort();
		this.#question = undefined;
		await this.io.answer(request.id, declineOf(request));
	}

	async #put(request: TerminalRequest): Promise<void> {
		this.io.print(requestText(request));
		if (!this.io.terminal) {
			this.io.print(isStageApproval(request) ? NO_TERMINAL_STAGE : NO_TERMINAL);
			return this.io.answer(request.id, declineOf(request));
		}
		const question = new AbortController();
		this.#question = question;
		let answer: object | undefined;
		while (!answer) {
			const line = await this.io
				.ask(`${answerMenu(request)}\n${nameOf(request)}> `, question.signal)
				.catch(() => undefined);
			if (question.signal.aborted) return;
			// the terminal was closed
			answer =
				line === undefined ? declineOf(request) : typedAnswer(request, line);
			if (!answer) this.io.print("번호로 답해 주세요.");
		}
		this.#question = undefined;
		await this.io.answer(request.id, answer);
	}
}
