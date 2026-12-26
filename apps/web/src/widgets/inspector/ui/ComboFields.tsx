// The inspector's 글자 조합 sub-tab (CapCut식 동작, #1162): a text placed from a 글자 조합 belongs to that placement
// (core comboPlacement: the texts sharing its combo_group), and the sub-tab lists the placement's 단락 (glossary) in
// order, "1번째 단락" first, each with its words in a text box (text.set_content, one gesture per typing). The
// selected text's 단락 is marked. The look and the place of each text stay on the 기본 sub-tab.
import type { Segment, VideoDocument } from "@fishcut/core/document";
import { comboPlacement } from "@fishcut/core/templates";
import { findCombo } from "@/entities/text-style";
import type { DocumentEditor } from "@/features/edit";
import { TextContentBox } from "./TextContentBox.tsx";

export function ComboFields({
	doc,
	segment,
	editor,
}: {
	doc: VideoDocument;
	segment: Segment;
	editor: DocumentEditor;
}) {
	const placement = comboPlacement(doc, segment.id);
	if (!placement) return null;
	const combo = findCombo(placement.combo_id);
	return (
		<details className="insp-section" open data-testid="combo-fields">
			<summary>글자 조합{combo ? ` - ${combo.label}` : ""}</summary>
			<div className="insp-section-body insp-combo">
				{placement.paragraphs.map((p) => (
					<div
						key={p.segment_id}
						className={`insp-combo-paragraph${p.segment_id === segment.id ? " is-on" : ""}`}
						data-segment-id={p.segment_id}
					>
						<span className="insp-combo-label">{p.paragraph}번째 단락</span>
						<TextContentBox
							segmentId={p.segment_id}
							text={p.text}
							editor={editor}
							testId={`combo-paragraph-${p.paragraph}`}
							label={`${p.paragraph}번째 단락`}
							rows={2}
						/>
					</div>
				))}
			</div>
		</details>
	);
}
