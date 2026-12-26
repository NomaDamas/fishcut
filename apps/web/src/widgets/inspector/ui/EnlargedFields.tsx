// 크게 보이기 of a picture or clip on a frame's screen track (glossary 크게 보이기, command `segment.set_enlarged`): the
// segment fills the frame's enlarged region over the title lines instead of the screen region, and the title lines are
// empty for its span. One switch, one history entry. The caller shows it only where core says the segment can be
// enlarged (`enlargeProblem`); the switch asks the draft check about the other side, like the other switches.
import type { Segment } from "@fishcut/core/document";
import {
	type DocumentEditor,
	enlargedCommand,
	isMarkedEnlarged,
	useDraftCheck,
} from "@/features/edit";
import { Switch } from "@/shared/ui";

export function EnlargedFields({
	segment,
	editor,
}: {
	segment: Segment;
	editor: DocumentEditor;
}) {
	const on = isMarkedEnlarged(segment);
	const check = useDraftCheck(
		[enlargedCommand(segment.id, !on)],
		on
			? "켜짐: 이 조각이 떠 있는 동안 제목이 비고 그림이 크게 보입니다"
			: "꺼짐: 켜면 이 조각이 제목 자리까지 크게 보이고 그동안 제목이 빕니다",
	);
	return (
		<details className="insp-section" open data-testid="inspector-enlarged">
			<summary>크게 보이기</summary>
			<div className="insp-section-body">
				<dl className="insp-group">
					<div className="insp-row insp-switch-row">
						<dt>제목을 덮고 크게</dt>
						<dd>
							<Switch
								checked={on}
								{...check.dimmed}
								onCheckedChange={(next) => {
									if (!check.blocked())
										void editor.apply(
											[enlargedCommand(segment.id, next)],
											next ? "크게 보이기 켜기" : "크게 보이기 끄기",
										);
								}}
								data-testid="enlarged"
								aria-label="크게 보이기"
							/>
						</dd>
					</div>
				</dl>
			</div>
		</details>
	);
}
