// The 단락 (paragraphs) of a 글자 조합 placement (glossary): the texts text.insert_combo put on the timeline together
// share `combo_group` and number themselves with `combo_paragraph`. The editor's 글자 조합 sub-tab lists them for the
// text the person selected, one field per 단락.
import type { VideoDocument } from "../document/index.ts";

export interface ComboParagraph {
	/** 1 is the combo's first layer. */
	readonly paragraph: number;
	readonly segment_id: string;
	readonly text: string;
}

export interface ComboPlacement {
	readonly combo_id: string;
	readonly group: string;
	readonly paragraphs: readonly ComboParagraph[];
}

/** The placement the segment's text belongs to, its 단락 in order; undefined for a text outside a combo. */
export function comboPlacement(
	doc: VideoDocument,
	segmentId: string,
): ComboPlacement | undefined {
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	const segments = doc.tracks.flatMap((t) => t.segments);
	const own = assets.get(
		segments.find((s) => s.id === segmentId)?.asset_id ?? "",
	);
	const group = own?.kind === "text" ? own.props.combo_group : undefined;
	if (typeof group !== "string") return undefined;
	const paragraphs: ComboParagraph[] = [];
	for (const s of segments) {
		const a = assets.get(s.asset_id);
		if (a?.kind !== "text" || a.props.combo_group !== group) continue;
		const n = a.props.combo_paragraph;
		paragraphs.push({
			paragraph: typeof n === "number" ? n : paragraphs.length + 1,
			segment_id: s.id,
			text: typeof a.props.text === "string" ? a.props.text : "",
		});
	}
	paragraphs.sort((a, b) => a.paragraph - b.paragraph);
	return {
		combo_id: typeof own?.props.combo_id === "string" ? own.props.combo_id : "",
		group,
		paragraphs,
	};
}
