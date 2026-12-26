// The person's one answer to a request of the chat's agent: a paid job (use-approval.ts), the script or the draft
// (ui/StageApproval.tsx) or a permission request (ui/PermissionRequest.tsx). One card is one request: key it by the
// request's id.
import { useEffect, useRef, useState } from "react";
import { DaemonError } from "@/shared/api";
import { errorMessage } from "@/shared/lib";

/**
 * A new card takes no answer for this long. The next request comes up in the place of the one before it, so the second
 * click of a double click, or a click meant for the card before, would answer it: a permission given twice could pay.
 */
const SETTLE_MS = 500;

export function useApprovalAnswer<Answer>({
	send,
	settleMs = SETTLE_MS,
	onAnswering,
	onResolved,
}: {
	send: (answer: Answer) => Promise<unknown>;
	settleMs?: number | undefined;
	/** Right before the answer is sent, while the pressed button still has the focus. */
	onAnswering?: (() => void) | undefined;
	/**
	 * The request is over: answered here, or already over when the answer arrived. `notRecorded` is why an approval of
	 * the script or the draft was not kept: the project is no longer what the card showed (#2791).
	 */
	onResolved?: ((notRecorded?: string) => void) | undefined;
}) {
	const busy = useRef(false);
	const [state, setState] = useState<"ready" | "sending" | "answered" | "over">(
		"ready",
	);
	const [settled, setSettled] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(true), settleMs);
		return () => clearTimeout(timer);
	}, [settleMs]);
	/** Whether the card takes an answer now: its buttons are disabled while this is false. */
	const open = settled && state === "ready";
	const [given, setGiven] = useState<Answer>();
	const [error, setError] = useState<string | null>(null);
	async function answer(value: Answer) {
		if (busy.current || !open) return;
		busy.current = true;
		onAnswering?.();
		setState("sending");
		setError(null);
		try {
			await send(value);
			setGiven(value);
			setState("answered");
			onResolved?.();
		} catch (e) {
			if (e instanceof DaemonError && (e.status === 409 || e.status === 404)) {
				setState("over");
				onResolved?.(e.code === "approval_changed" ? e.message : undefined);
				return;
			}
			// it may have arrived: the same request stays open to be answered again
			setState("ready");
			setError(errorMessage(e));
		} finally {
			busy.current = false;
		}
	}
	return { state, open, given, error, answer };
}
