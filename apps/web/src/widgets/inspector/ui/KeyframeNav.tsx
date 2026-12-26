// CapCut식 < ◇ > beside a field or a section header (#1747): the previous keyframe of the fields, a keyframe at the
// playhead, the next keyframe. The one group of the 변형 and 혼합 sections, the 조정 tab and the picture look
// sections (마스크, 배경 제거, 모션 블러), so the three buttons look and act the same everywhere.
import type { Segment, VideoDocument } from "@fishcut/core/document";
import type { ReactNode } from "react";
import {
	type DocumentEditor,
	DraftButton,
	keyframeAt,
	neighbourKeyframe,
} from "@/features/edit";
import type { CommandJson } from "@/shared/api";
import { KeyframeIcon, NextIcon, PrevIcon } from "@/shared/ui";

export function KeyframeNav({
	doc,
	segment,
	editor,
	fields,
	t,
	toggle,
	testId,
	onSeek,
}: {
	doc: VideoDocument;
	segment: Segment;
	editor: DocumentEditor;
	/** The animatable fields the buttons stand for. */
	fields: readonly string[];
	/** The playhead in the segment's own time, `undefined` when it is outside the segment. */
	t: number | undefined;
	/** What the middle button sends: a keyframe at the playhead for each field, or takes them away. */
	toggle: CommandJson[];
	/** The middle button's test id; the other two add `-prev` and `-next`. */
	testId: string;
	/** Moves the playhead to a time on the timeline. */
	onSeek: (us: number) => void;
}) {
	const here = fields.some((n) => keyframeAt(doc, segment, n, t));
	const moving = fields.some((n) => (segment.keyframes?.[n]?.length ?? 0) > 0);
	const step = (way: "prev" | "next", label: string, icon: ReactNode) => {
		const at = neighbourKeyframe(segment, fields, t, way);
		return (
			<button
				type="button"
				className="kf-step"
				data-testid={`${testId}-${way}`}
				aria-label={label}
				title={label}
				disabled={at === undefined}
				onClick={() => at !== undefined && onSeek(segment.at_us + at)}
			>
				{icon}
			</button>
		);
	};
	return (
		<span className="kf-nav">
			{step("prev", "이전 키프레임", <PrevIcon size={14} />)}
			<DraftButton
				className={`kf-toggle${here ? " is-on" : ""}${moving ? " is-animated" : ""}`}
				data-testid={testId}
				aria-pressed={here}
				disabled={t === undefined}
				title={
					t === undefined
						? "재생 헤드가 조각 안에 있어야 합니다"
						: here
							? "이 시각의 키프레임 지우기"
							: "이 시각에 키프레임 넣기"
				}
				commands={t === undefined ? null : toggle}
				onPress={() => void editor.apply(toggle, "키프레임 넣기/빼기")}
			>
				<KeyframeIcon size={10} />
			</DraftButton>
			{step("next", "다음 키프레임", <NextIcon size={14} />)}
		</span>
	);
}
