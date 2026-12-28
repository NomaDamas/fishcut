// The place in a conversation where the agent's request waits for the person: a paid job (ProductionApproval), the script
// or the draft (StageApproval, #2791) or a permission request (PermissionRequest, #2572). It never takes the focus by
// itself: a person who is typing goes on typing. A person who answers with the keyboard stays in this place, not on a
// button of the next request, so a second Enter answers nothing.
import {
	isPaidApproval,
	isStageApproval,
	PI_STAGE_APPROVAL_WORDS,
	type PiPendingApproval,
} from "@fishcut/core/agent";
import { type RefObject, useEffect, useRef } from "react";
import { permissionTitle } from "../model/permission-title.ts";
import dock from "./AiDock.module.css";
import s from "./PermissionRequest.module.css";
import { PermissionRequest } from "./PermissionRequest.tsx";
import { ProductionApproval } from "./ProductionApproval.tsx";
import { type EditorLink, StageApproval } from "./StageApproval.tsx";

export function AgentApproval({
	projectId,
	conversationId,
	approval,
	waiting = 0,
	field,
	editor,
	onResolved,
}: {
	projectId: string | undefined;
	conversationId: string | undefined;
	approval: PiPendingApproval | undefined;
	/** How many more permission requests wait behind `approval`. */
	waiting?: number | undefined;
	/** The prompt, where the focus goes when nothing waits any more. */
	field: RefObject<HTMLTextAreaElement | null>;
	/** The way to the project's editor, for the draft; absent where the editor is on the screen. */
	editor?: EditorLink | undefined;
	/** `notRecorded`: why an approval of the script or the draft was not kept. */
	onResolved: (notRecorded?: string) => void;
}) {
	const place = useRef<HTMLDivElement>(null);
	const paid = approval && isPaidApproval(approval) ? approval : undefined;
	const stage = approval && isStageApproval(approval) ? approval : undefined;
	const request =
		approval && !isPaidApproval(approval) && !isStageApproval(approval)
			? approval
			: undefined;
	const id = approval?.id;

	useEffect(() => {
		const here = place.current;
		if (!here) return;
		if (!id) {
			if (document.activeElement === here)
				field.current?.focus({ preventScroll: true });
			return;
		}
		// The conversation follows its last line, which would show a long command from its end. Show such a card from its
		// top, so the buttons come after the text. A person who is reading further up is left there.
		const frame = requestAnimationFrame(() => {
			const list = here.parentElement;
			if (
				list &&
				here.offsetHeight > list.clientHeight &&
				list.scrollHeight - list.clientHeight - list.scrollTop < 40
			)
				here.scrollIntoView({ block: "start" });
		});
		return () => cancelAnimationFrame(frame);
	}, [id, field]);

	const onAnswering = () => {
		if (place.current?.contains(document.activeElement))
			place.current.focus({ preventScroll: true });
	};
	return (
		<div
			className={s.place}
			ref={place}
			tabIndex={-1}
			data-empty={approval === undefined || undefined}
		>
			<p className={dock.srOnly} role="status">
				{stage && `승인 요청: ${PI_STAGE_APPROVAL_WORDS[stage.kind].title}`}
				{request &&
					`권한 요청: ${permissionTitle(request)}${waiting > 0 ? `. 다음 요청 ${waiting}개` : ""}`}
			</p>
			{paid && projectId && (
				<ProductionApproval
					projectId={projectId}
					conversationId={conversationId}
					approval={paid}
					onAnswering={onAnswering}
					onResolved={onResolved}
				/>
			)}
			{stage && projectId && (
				<StageApproval
					key={stage.id}
					projectId={projectId}
					conversationId={conversationId}
					approval={stage}
					editor={editor}
					onAnswering={onAnswering}
					onResolved={onResolved}
				/>
			)}
			{request && (
				<PermissionRequest
					key={request.id}
					projectId={projectId}
					conversationId={conversationId}
					request={request}
					waiting={waiting}
					onAnswering={onAnswering}
					onResolved={onResolved}
				/>
			)}
		</div>
	);
}
