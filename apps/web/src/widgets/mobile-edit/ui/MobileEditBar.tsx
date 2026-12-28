import type { VideoDocument } from "@fishcut/core/document";
import type { DeleteSide } from "@/features/edit";
import { deleteSideCommand } from "@/features/edit";
import type { Playback } from "@/features/playback";
import type { Selection } from "@/features/select-segment";
import { useStore } from "@/shared/lib";
import {
	ScissorsIcon,
	TrashIcon,
	TrimLeftIcon,
	TrimRightIcon,
} from "@/shared/ui";
import s from "./MobileEditBar.module.css";

export interface MobileEditBarProps {
	doc: VideoDocument;
	alwaysVisible?: boolean;
	playback: Playback;
	selection: Selection;
	onSplit(): void;
	onTrim(side: DeleteSide): void;
	onDelete(): void;
}

/** The small direct-edit surface kept visible on a phone while complex work stays in Claude Code or desktop. */
export function MobileEditBar({
	alwaysVisible = false,
	doc,
	playback,
	selection,
	onSplit,
	onTrim,
	onDelete,
}: MobileEditBarProps) {
	const selected = useStore(selection.store);
	const { time_us: timeUs } = useStore(playback.store);
	const canTrim = (side: DeleteSide) =>
		deleteSideCommand(doc, selected, side, timeUs) !== null;
	return (
		<section
			className={alwaysVisible ? s.phoneBar : s.bar}
			aria-label="모바일 편집"
		>
			<p className={s.status} role="status">
				{selected ? "조각 선택됨" : "타임라인에서 조각을 눌러 선택하세요"}
			</p>
			<div className={s.actions}>
				<button
					type="button"
					className={s.action}
					aria-label="재생 위치에서 분할"
					data-testid="mobile-split"
					onClick={onSplit}
				>
					<ScissorsIcon />
					분할
				</button>
				<button
					type="button"
					className={s.action}
					aria-label="재생 위치 왼쪽 자르기"
					data-testid="mobile-trim-left"
					disabled={!canTrim("left")}
					onClick={() => onTrim("left")}
				>
					<TrimLeftIcon />
					왼쪽 자르기
				</button>
				<button
					type="button"
					className={s.action}
					aria-label="재생 위치 오른쪽 자르기"
					data-testid="mobile-trim-right"
					disabled={!canTrim("right")}
					onClick={() => onTrim("right")}
				>
					<TrimRightIcon />
					오른쪽 자르기
				</button>
				<button
					type="button"
					className={s.action}
					aria-label="선택한 조각 삭제"
					data-testid="mobile-delete"
					disabled={!selected}
					onClick={onDelete}
				>
					<TrashIcon />
					삭제
				</button>
			</div>
		</section>
	);
}
