// 초안 삭제 (#2084) of a 완료 영상 on 모든 영상: the confirmation of one CapCut draft folder moved to the macOS Trash. The
// dialog names the video and the draft folder, says it goes to the Trash (it can be put back from there) and that CapCut
// must be closed, and asks the daemon whether the draft would be moved now (`GET .../capcut-trash`): a reason it would not
// (CapCut running, the draft open, a draft in CapCut's cloud, ...) shows in the dialog and the button stays off. The
// move itself is one explicit press of the button (`POST .../capcut-trash`); nothing here is automatic.
import { useCallback, useEffect, useId, useState } from "react";
import {
	type CapcutTrashCheck,
	daemon,
	type ProjectSummary,
} from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { useWork } from "@/shared/lib/use-work.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button, Dialog, LoaderIcon } from "@/shared/ui";
import s from "./TrashDraftDialog.module.css";

export function TrashDraftDialog({
	project,
	onDone,
	onClose,
}: {
	project: ProjectSummary;
	/** The draft went to the Trash. */
	onDone(): void;
	onClose(): void;
}) {
	const titleId = useId();
	const [check, setCheck] = useState<CapcutTrashCheck | "checking">("checking");
	const { busy, error, setError, run } = useWork();

	const ask = useCallback(() => {
		setCheck("checking");
		setError(null);
		return whileLive(
			daemon.capcutTrashCheck(project.id),
			(answer) => setCheck(answer.trash),
			(failure) =>
				setCheck({
					can: false,
					code: "unknown",
					message: errorMessage(failure),
				}),
		);
	}, [project.id, setError]);
	useEffect(() => ask(), [ask]);

	const move = async () => {
		if (busy || check === "checking" || !check.can) return;
		await run(async () => {
			await daemon.trashCapcutDraft(project.id);
			onDone();
		});
	};

	return (
		<Dialog
			labelledBy={titleId}
			onClose={onClose}
			className="settings-dialog"
			data-testid="trash-draft-dialog"
		>
			<div className={s.panel}>
				<h2 id={titleId} className={s.title}>
					CapCut 초안 삭제
				</h2>
				<p className={s.text}>
					"{project.name}"의 CapCut 초안 폴더를 휴지통으로 옮깁니다.
				</p>
				{check !== "checking" && check.can ? (
					<p className={s.path} data-testid="trash-draft-path">
						{check.draft}
					</p>
				) : null}
				<p className={s.note}>
					휴지통에서 되돌릴 수 있습니다. Fishcut의 영상과 게시 기록은 그대로
					남습니다. CapCut이 켜져 있으면 옮길 수 없으니 먼저 CapCut을 완전히
					종료하세요.
				</p>
				{check === "checking" ? (
					<p className={s.note} role="status">
						<LoaderIcon spinning inline size={12} /> 초안을 확인하는 중입니다.
					</p>
				) : !check.can ? (
					<p className="warn" role="alert" data-testid="trash-draft-reason">
						{errorMessage(check)}
					</p>
				) : null}
				{error ? (
					<p className="warn" role="alert" data-testid="trash-draft-error">
						{error}
					</p>
				) : null}
				<div className={s.actions}>
					<Button onClick={onClose} data-autofocus>
						취소
					</Button>
					{check !== "checking" && !check.can ? (
						<Button
							onClick={ask}
							disabled={busy}
							data-testid="trash-draft-recheck"
						>
							다시 확인
						</Button>
					) : null}
					<Button
						variant="primary"
						disabled={busy || check === "checking" || !check.can}
						onClick={() => void move()}
						data-testid="trash-draft-confirm"
					>
						휴지통으로 옮기기
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
