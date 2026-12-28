// The folders a stopped write left beside a CapCut draft project's draft (#1493). CapCut has no such screen; Fishcut
// needs one because a stopped write leaves what it set aside (the draft, or the files it was to change, as they were)
// beside the draft, and Fishcut never deletes that folder (PR #1452): only the person can decide. The band stays until the daemon no longer reports one.
import type { DraftLeftover } from "@/entities/project";
import { Button, PathText, WarningIcon } from "@/shared/ui";

export const DRAFT_LEFTOVER_TEXT =
	"멈춘 쓰기가 초안 옆에 남긴 폴더가 있습니다. 각 폴더는 그 쓰기 전의 초안이거나 그 쓰기가 바꾸려던 파일의 원래 모습이고, Fishcut은 이 폴더를 지우지 않습니다.";

export function DraftLeftoverBand({
	leftover,
	onRecheck,
}: {
	leftover: DraftLeftover | null;
	/** Asks the daemon again (the folder may be gone since). */
	onRecheck: () => void;
}) {
	if (!leftover || leftover.folders.length === 0) return null;
	return (
		<div
			className="warn-band draft-leftover"
			role="status"
			data-testid="draft-leftover"
		>
			<WarningIcon />
			<div className="draft-leftover-body">
				<p>{DRAFT_LEFTOVER_TEXT}</p>
				<ul>
					{leftover.folders.map((folder) => (
						<li key={folder}>
							<PathText path={folder} testId="draft-leftover-folder" />
						</li>
					))}
				</ul>
			</div>
			<Button data-testid="draft-leftover-recheck" onClick={onRecheck}>
				다시 확인
			</Button>
		</div>
	);
}
