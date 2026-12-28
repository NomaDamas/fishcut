// The AI's last edit, under Pi's answer (#2520): its name in the 편집 기록 and 실행 취소, or 다시 실행 once it is undone. The
// record says an AI made it, not whether that was Pi or another one with the CLI. It is about the top of the record alone:
// an edit a person made after it leaves nothing here to undo.
import { useState } from "react";
import {
	DaemonError,
	daemon,
	type HistoryEntrySummary,
	type ProjectSummary,
} from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { RedoIcon, UndoIcon } from "@/shared/ui";
import s from "./PhoneEditCard.module.css";

/** The entries one undo takes back: the newest, with those of its group. */
function newest(entries: readonly HistoryEntrySummary[] | undefined) {
	const last = entries?.at(-1);
	if (last?.actor !== "ai") return undefined;
	const more =
		last.group === null
			? 0
			: (entries ?? []).filter((e) => e.group === last.group).length - 1;
	return { label: last.label, more };
}

/** The edit the card is about; undefined when the last one is not the AI's. */
export function aiEdit(
	summary: Pick<ProjectSummary, "undo" | "redo"> | null | undefined,
) {
	const undone = newest(summary?.redo);
	if (undone) return { ...undone, undone: true };
	const done = newest(summary?.undo);
	return done && { ...done, undone: false };
}

export function PhoneEditCard({
	projectId,
	summary,
	onStale,
}: {
	projectId: string;
	summary: ProjectSummary | null;
	/** The record is not what the page has read. */
	onStale(): void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const edit = aiEdit(summary);
	if (!edit) return null;
	const { label, more, undone } = edit;
	const press = async () => {
		setBusy(true);
		setError("");
		try {
			const base = summary?.base_revision;
			if (undone) await daemon.redo(projectId, base);
			else await daemon.undo(projectId, base);
		} catch (e) {
			setError(
				e instanceof DaemonError && e.status === 409
					? "그사이 영상이 바뀌었습니다. 바뀐 내용을 보고 다시 누르세요."
					: errorMessage(e),
			);
			onStale();
		} finally {
			setBusy(false);
		}
	};
	return (
		<div data-testid="phone-ai-edit">
			<div className={s.card} data-undone={undone || undefined}>
				<div className={s.words}>
					<strong>
						{label}
						{more > 0 && ` 외 ${more}개`}
					</strong>
					<span>{undone ? "실행 취소함" : "AI의 마지막 편집"}</span>
				</div>
				<button type="button" disabled={busy} onClick={() => void press()}>
					{undone ? <RedoIcon /> : <UndoIcon />}
					{undone ? "다시 실행" : "실행 취소"}
				</button>
			</div>
			{error && (
				<p role="alert" className={s.error}>
					{error}
				</p>
			)}
		</div>
	);
}
