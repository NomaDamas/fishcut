// The subtitle boxes of a document against the platform safe zones (#2302). One `style check` item per platform in
// safe-zones.json (`community.platforms`, the only place the margins are written): how many subtitle chunks have a
// text box that crosses the zone, and the worst overshoot with its side.
//
// The box is the one the export draws (`textExtent` in the planner, the same request, line widths and `align` offsets
// as `text.plan`) grown by the outer half of the outline (the compositor centres a stroke on the glyph edge) and the
// background panel, then moved and scaled by the segment's own transform, so `x`, `y`, `scale_x` and `rotation` of a
// chunk count. Lines are laid out by the injected layouter (HarfBuzz over the project's fonts in the daemon), not by
// the per-character width estimate that `subtitles.build` chunks with. Vertical edges are line boxes, not ink.
// No tolerance: a box that is 0.1 px over is over (the epsilon below only absorbs float noise).
import type { Segment, VideoDocument } from "../document/index.ts";
import type { TextLayouter } from "../planner/text-layout.ts";
import { type TextExtent, textExtent } from "../planner/visual.ts";
import zones from "./safe-zones.json" with { type: "json" };
import type { StyleCheckItem } from "./style-check.ts";

const EPSILON_PX = 1e-6;

type Side = "left" | "right" | "top" | "bottom";
const SIDE_NAME: Record<Side, string> = {
	left: "왼쪽",
	right: "오른쪽",
	top: "위",
	bottom: "아래",
};
// the order breaks a tie between two sides with the same overshoot
const SIDES: readonly Side[] = ["right", "left", "bottom", "top"];

const sec = (us: number) => `${(us / 1e6).toFixed(2)}초`;
const px = (n: number) => n.toFixed(1);

interface Measured {
	readonly segment: Segment;
	readonly extent: TextExtent;
}

interface Worst {
	readonly segment: Segment;
	readonly side: Side;
	/** Pixels the box is past the edge (negative: inside by that much). */
	readonly over: number;
}

/** The pixels a box is past each edge of the zone: positive is outside. */
function overshoot(
	e: TextExtent,
	margins: { top: number; bottom: number; left: number; right: number },
): Record<Side, number> {
	return {
		left: margins.left - e.left,
		right: e.right - (zones.canvas.width - margins.right),
		top: margins.top - e.top,
		bottom: e.bottom - (zones.canvas.height - margins.bottom),
	};
}

/** The side that is farthest out (or closest to going out) of one box. */
function worstSide(o: Record<Side, number>): { side: Side; over: number } {
	let best: { side: Side; over: number } = { side: "right", over: o.right };
	for (const side of SIDES)
		if (o[side] > best.over) best = { side, over: o[side] };
	return best;
}

/**
 * The items for the subtitle chunks `segments` (the visible ones of the frame's subtitle tracks), or none when there
 * is nothing to judge: a canvas that is not the safe zones' 1080x1920, no chunk that draws text. A chunk is measured
 * at the middle of its time, so a keyframed move or a 글자 효과 at its edges is not seen. When the layouter cannot lay
 * a chunk out (a font the project does not have) every platform gets a failed item that says so, instead of the
 * check throwing.
 */
export function subtitleSafeZoneItems(
	doc: VideoDocument,
	segments: readonly Segment[],
	layout: TextLayouter,
): StyleCheckItem[] {
	if (
		doc.canvas.width !== zones.canvas.width ||
		doc.canvas.height !== zones.canvas.height
	)
		return [];
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	const measured: Measured[] = [];
	let failedFamily: string | undefined;
	for (const segment of segments) {
		const asset = assets.get(segment.asset_id);
		if (asset?.kind !== "text") continue;
		try {
			const extent = textExtent({
				doc,
				segment,
				asset,
				local: Math.floor(segment.duration_us / 2),
				layout,
			});
			if (extent) measured.push({ segment, extent });
		} catch {
			// the layouter's own message can carry a file path of the machine: name the font the chunk asks for instead
			const family = asset.props.font_family;
			failedFamily = typeof family === "string" ? family : "Pretendard";
			break;
		}
	}
	if (failedFamily === undefined && measured.length === 0) return [];

	return Object.entries(zones.community.platforms).map(([key, platform]) => {
		const m = platform.margins;
		const base = {
			id: `subtitle_safe_zone_${key}`,
			level: "warn",
			limit: `x ${m.left}~${zones.canvas.width - m.right}, y ${m.top}~${zones.canvas.height - m.bottom}`,
			message: `자막 덩어리의 글자 상자(테두리와 배경 칠 포함)가 ${platform.label} 안전 영역 안에 있음(여백은 safe-zones.json)`,
		} as const;
		if (failedFamily !== undefined)
			return {
				...base,
				ok: false,
				value: `재지 못함(글꼴 ${failedFamily}로 글자를 배치하지 못함. 프로젝트의 fonts/ 폴더에 그 글꼴 파일이 있는지 확인)`,
			};
		const worsts: Worst[] = measured.map(({ segment, extent }) => ({
			segment,
			...worstSide(overshoot(extent, m)),
		}));
		const over = worsts.filter((w) => w.over > EPSILON_PX);
		const pick = worsts.reduce((a, w) => (w.over > a.over ? w : a));
		const where = `${pick.segment.id}, ${sec(pick.segment.at_us)}`;
		return {
			...base,
			ok: over.length === 0,
			value:
				over.length > 0
					? `자막 덩어리 ${measured.length}개 중 ${over.length}개가 넘음, 가장 많이 넘은 값 ${SIDE_NAME[pick.side]} ${px(pick.over)}px(${where})`
					: `자막 덩어리 ${measured.length}개 모두 안쪽, 가장 가까운 변 ${SIDE_NAME[pick.side]} 여유 ${px(-pick.over)}px(${where})`,
		};
	});
}
