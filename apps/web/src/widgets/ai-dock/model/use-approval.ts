// The person's answer to one paid step Pi waits with: sent once, and said again only when it did not arrive. The dock and
// a phone's page draw it (ui/ProductionApproval.tsx, ui/PhoneApproval.tsx).
import type { PiProductionApproval } from "@fishcut/core/agent";
import { daemon } from "@/shared/api";
import { useApprovalAnswer } from "./use-approval-answer.ts";

export interface ApprovalProps {
	projectId: string;
	conversationId?: string | undefined;
	approval: PiProductionApproval;
	onAnswering?: () => void;
	onResolved?: () => void;
}

export type ApprovalState =
	| "ready"
	| "sending"
	| "approved"
	| "declined"
	| "stale";

/** What the approval says once it has an answer. */
export const APPROVAL_ANSWERED = {
	approved: "이 작업의 유료 생성 1회를 승인했습니다.",
	declined: "이 작업의 유료 생성을 거절했습니다.",
	stale: "이 승인 요청은 이미 끝났습니다.",
} as const satisfies { readonly [state in ApprovalState]?: string };

/** `settleMs`: how long the card takes no answer after it came up, where it is not the usual time. */
export function useApproval(
	{
		projectId,
		conversationId,
		approval,
		onAnswering,
		onResolved,
	}: ApprovalProps,
	settleMs?: number,
) {
	const { state, open, given, error, answer } = useApprovalAnswer<boolean>({
		send: (approved) =>
			daemon.answerApproval(projectId, approval.id, approved, conversationId),
		settleMs,
		onAnswering,
		onResolved,
	});
	const shown: ApprovalState =
		state === "answered"
			? given
				? "approved"
				: "declined"
			: state === "over"
				? "stale"
				: state;
	return { state: shown, open, error, submit: answer };
}
