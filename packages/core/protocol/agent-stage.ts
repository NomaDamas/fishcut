// 승인 카드 (glossary, #2791): the chat's agent asks the person to approve the script before the narration is made, or the
// draft before the export. The daemon reads what is approved and its hash (`stage card`), a person answers on the card
// or in the terminal, and the answer carries only the request's id. No Node import: the browser reads this file too.
import type { PiShownText } from "./agent-permission.ts";

interface StageApproval {
	id: string;
	/** The hash of what is shown. The approval is recorded only while the project still has it. */
	sha256: string;
}

/** `script_approval`: every line of the script the approval would keep. None is cut. */
export interface PiScriptApproval extends StageApproval {
	kind: "script";
	lines: readonly PiShownText[];
}

/** `draft_approval`: the document as it is now, named by its video and by the files of its visual check. */
export interface PiDraftApproval extends StageApproval {
	kind: "draft";
	name: PiShownText;
	duration_us: number;
	checks: readonly PiShownText[];
}

export type PiStageApproval = PiScriptApproval | PiDraftApproval;

/** The words of the two cards, for the screen and the terminal. The user chose them (#2791). */
export const PI_STAGE_APPROVAL_WORDS: Readonly<
	Record<
		PiStageApproval["kind"],
		{ readonly title: string; readonly ask: string; readonly after: string }
	>
> = {
	script: {
		title: "대본 승인",
		ask: "나레이션을 만들기 전에 대본을 확인하세요.",
		after: "대본을 고치면 다시 묻습니다.",
	},
	draft: {
		title: "초안 승인",
		ask: "내보내기 전에 편집기에서 초안을 확인하세요.",
		after: "승인한 뒤 편집하면 다시 묻습니다.",
	},
};

/** A video's length as people say it: "24초", "1분 5초". */
export function videoLengthLabel(us: number): string {
	const total = us > 0 ? Math.max(1, Math.round(us / 1e6)) : 0;
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return [minutes && `${minutes}분`, (seconds || !minutes) && `${seconds}초`]
		.filter(Boolean)
		.join(" ");
}
