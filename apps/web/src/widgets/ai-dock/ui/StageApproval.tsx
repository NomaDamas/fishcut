// 승인 카드 (glossary, #2791): the script before the narration is made, or the draft before the export, and the person's
// answer. The daemon records an approval only while the project still is what this card shows. The lines and names are
// the agent's or a file's words, so they are drawn as plain text, never as Markdown.
import {
	PI_STAGE_APPROVAL_WORDS,
	type PiStageApproval,
	shownNote,
	shownText,
	videoLengthLabel,
} from "@fishcut/core/agent";
import { type ReactNode, useId } from "react";
import { daemon } from "@/shared/api";
import { Button, buttonClass } from "@/shared/ui";
import { useApprovalAnswer } from "../model/use-approval-answer.ts";
import s from "./PermissionRequest.module.css";

export interface EditorLink {
	href: string;
	/** Opens the editor in a window of its own; without it the link goes there. */
	open?: (() => void) | undefined;
}

interface Props {
	projectId: string;
	conversationId: string | undefined;
	approval: PiStageApproval;
	/** The way to the draft; absent in the editor, where it is on the screen already. */
	editor: EditorLink | undefined;
	onAnswering: () => void;
	/** `notRecorded`: why an approval was not kept. The card is gone by then, so it is said elsewhere. */
	onResolved: (notRecorded?: string) => void;
}

function Part({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className={s.part}>
			<span className={s.label}>{label}</span>
			{children}
		</div>
	);
}

/** Every line of the script, in a box that scrolls when they are many. */
function Script({
	lines,
}: {
	lines: Extract<PiStageApproval, { kind: "script" }>["lines"];
}) {
	const id = useId();
	const note = shownNote({
		text: "",
		...(lines.some((line) => line.altered) ? { altered: true } : {}),
	});
	return (
		<div className={s.part}>
			<span className={s.label} id={id}>
				대본 {lines.length}줄
			</span>
			<section
				className={`${s.text} ${s.scroll} ${s.script}`}
				aria-labelledby={id}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls must take the keyboard
				tabIndex={0}
			>
				<ol>
					{lines.map((line, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: the lines of one card never change
						<li key={index}>{shownText(line.text).text}</li>
					))}
				</ol>
			</section>
			{note && <p className={s.note}>{note}</p>}
		</div>
	);
}

export function StageApproval({
	projectId,
	conversationId,
	approval,
	editor,
	onAnswering,
	onResolved,
}: Props) {
	const { state, open, given, error, answer } = useApprovalAnswer<boolean>({
		send: (approved) =>
			daemon.answerStageApproval(
				projectId,
				approval.id,
				approved,
				conversationId,
			),
		onAnswering,
		onResolved,
	});
	const { title, ask, after } = PI_STAGE_APPROVAL_WORDS[approval.kind];
	return (
		<section
			className={s.request}
			aria-label={title}
			aria-busy={state === "sending"}
			data-testid="pi-stage-approval"
			data-kind={approval.kind}
		>
			<h3>{title}</h3>
			<p>{ask}</p>
			{approval.kind === "script" ? (
				<Script lines={approval.lines} />
			) : (
				<>
					<Part label="영상">
						<div className={s.plain}>
							{shownText(approval.name.text).text},{" "}
							{videoLengthLabel(approval.duration_us)}
						</div>
					</Part>
					<Part label="확인 기록">
						{approval.checks.map((check) => (
							<div className={s.plain} key={check.text}>
								{shownText(check.text).text}
							</div>
						))}
					</Part>
				</>
			)}
			{state === "ready" || state === "sending" ? (
				<div className={s.answers}>
					<Button
						variant="primary"
						disabled={!open}
						onClick={() => void answer(true)}
					>
						승인
					</Button>
					{approval.kind === "draft" && editor && (
						<a
							className={buttonClass()}
							href={editor.href}
							onClick={
								editor.open
									? (event) => {
											event.preventDefault();
											editor.open?.();
										}
									: undefined
							}
						>
							편집기에서 보기
						</a>
					)}
					<Button disabled={!open} onClick={() => void answer(false)}>
						거절
					</Button>
				</div>
			) : (
				<p role="status">
					{state === "over"
						? "이 승인 요청은 끝났습니다."
						: given
							? "승인했습니다."
							: "거절했습니다."}
				</p>
			)}
			<p className={s.note}>{after}</p>
			{error && (
				<p role="alert" className={s.error}>
					{error} 다시 답하세요.
				</p>
			)}
		</section>
	);
}
