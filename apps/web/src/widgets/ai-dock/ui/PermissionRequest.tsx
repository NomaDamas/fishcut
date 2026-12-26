// One 권한 요청 (glossary, #2572): what the agent wants to do outside its bounds, whole, and the person's answer. The words
// come from the model or from a file, so they are drawn as plain text in the order they are written, never as Markdown.
import {
	type PiPermissionAnswer,
	type PiPermissionRequest,
	type PiShownText,
	permissionAnswerLabel,
	shownNote,
	shownText,
} from "@fishcut/core/agent";
import { useId } from "react";
import { daemon } from "@/shared/api";
import { Button } from "@/shared/ui";
import { permissionTitle } from "../model/permission-title.ts";
import { useApprovalAnswer } from "../model/use-approval-answer.ts";
import s from "./PermissionRequest.module.css";

interface Props {
	/** Absent for a conversation that has no project yet. */
	projectId: string | undefined;
	conversationId: string | undefined;
	request: PiPermissionRequest;
	/** How many more requests wait behind this one. */
	waiting: number;
	onAnswering: () => void;
	onResolved: () => void;
}

/** One part of the request under its name. Only the text of a file or of a tool's input may scroll in its own box. */
function Shown({
	label,
	shown,
	plain,
	scroll,
}: {
	label: string;
	shown: PiShownText;
	plain?: boolean;
	scroll?: boolean;
}) {
	const id = useId();
	const note = shownNote(shown);
	return (
		<div className={s.part}>
			<span className={s.label} id={id}>
				{label}
			</span>
			{/* once more: the daemon of an older build may not have written the codes */}
			{scroll ? (
				<section
					className={`${s.text} ${s.scroll}`}
					aria-labelledby={id}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls must take the keyboard
					tabIndex={0}
				>
					{shownText(shown.text).text}
				</section>
			) : (
				<div className={plain ? s.plain : s.text}>
					{shownText(shown.text).text}
				</div>
			)}
			{note && <p className={s.note}>{note}</p>}
		</div>
	);
}

export function PermissionRequest({
	projectId,
	conversationId,
	request,
	waiting,
	onAnswering,
	onResolved,
}: Props) {
	const { state, open, given, error, answer } =
		useApprovalAnswer<PiPermissionAnswer>({
			send: (decision) =>
				daemon.answerPermission(
					projectId,
					request.id,
					decision,
					conversationId,
				),
			onAnswering,
			onResolved,
		});
	const title = permissionTitle(request);
	return (
		<section
			className={s.request}
			aria-label={title}
			aria-busy={state === "sending"}
			data-testid="pi-permission-request"
			data-kind={request.kind}
		>
			<h3>{title}</h3>
			{request.kind === "command" ? (
				<>
					{request.reason && (
						<Shown label="에이전트가 적은 이유" shown={request.reason} plain />
					)}
					<Shown label="명령" shown={request.command} />
					<Shown label="폴더" shown={request.folder} plain />
				</>
			) : request.kind === "tool" ? (
				<>
					<Shown label="도구" shown={{ text: request.tool }} />
					<Shown label="인자" shown={request.input} scroll />
				</>
			) : (
				<>
					<Shown
						label={request.kind === "read" ? "읽을 곳" : "쓸 파일"}
						shown={request.path}
					/>
					{request.kind === "write" && request.content && (
						<Shown label="내용" shown={request.content} scroll />
					)}
				</>
			)}
			{state === "ready" || state === "sending" ? (
				<div className={s.answers}>
					{request.answers.map((decision) => (
						<Button
							key={decision}
							variant={decision === "once" ? "primary" : "default"}
							disabled={!open}
							onClick={() => void answer(decision)}
						>
							{permissionAnswerLabel(request.kind, decision)}
						</Button>
					))}
				</div>
			) : (
				<p role="status">
					{state === "over"
						? "이 권한 요청은 이미 끝났습니다."
						: given === "decline"
							? "거절했습니다."
							: "허용했습니다."}
				</p>
			)}
			{waiting > 0 && <p className={s.note}>다음 요청 {waiting}개</p>}
			{error && (
				<p role="alert" className={s.error}>
					응답을 확인할 수 없습니다: {error} 같은 권한 요청에 다시 답하세요.
				</p>
			)}
		</section>
	);
}
