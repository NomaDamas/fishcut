// The inspector's CapCut식 layout rules (#1142, apps/web/README.md "속성"), pure so the unit test reads the same
// rules as the screen: which tabs a segment has, and where a 정렬 button puts its picture.

export interface InspectorTab {
	readonly id: "main" | "audio" | "speed" | "animation" | "adjust" | "restyle";
	readonly label: string;
}

/** The first tab's name by the segment's kind. */
const MAIN_TAB: { readonly [kind: string]: string } = {
	video: "동영상",
	image: "이미지",
	audio: "오디오",
	text: "글자",
};

/** What the segment has, so which tabs show. */
export interface TabNeeds {
	/** A picture that sounds (its 오디오 tab). */
	readonly sound: boolean;
	/** A text's entrance (애니메이션). */
	readonly animation: boolean;
	/** A timed segment with a speed (속도: video and audio with an asset range). */
	readonly speed?: boolean;
	/** Colour adjustments (조정: video and image). */
	readonly adjust?: boolean;
	/** AI 화풍 (video). */
	readonly restyle?: boolean;
}

/**
 * The tab row, CapCut식 order: the segment's kind first, then 오디오 for a picture that sounds, 속도, 애니메이션 for a
 * visual segment (조각 애니메이션, and a text's 글자 등장), 조정, AI 화풍. A kind without a name of its own uses
 * `fallback`.
 */
export function inspectorTabs(
	kind: string,
	fallback: string,
	{ sound, animation, speed, adjust, restyle }: TabNeeds,
): InspectorTab[] {
	return [
		{ id: "main", label: MAIN_TAB[kind] ?? fallback },
		...(kind !== "audio" && sound
			? [{ id: "audio", label: "오디오" } as const]
			: []),
		...(speed ? [{ id: "speed", label: "속도" } as const] : []),
		...(animation ? [{ id: "animation", label: "애니메이션" } as const] : []),
		...(adjust ? [{ id: "adjust", label: "조정" } as const] : []),
		...(restyle ? [{ id: "restyle", label: "AI 화풍" } as const] : []),
	];
}

/** The 정렬 buttons: which edge or middle of the canvas the picture's box goes to. */
export const ALIGN = [
	{ id: "left", label: "왼쪽 맞춤", axis: "x", to: -1 },
	{ id: "center", label: "가로 가운데", axis: "x", to: 0 },
	{ id: "right", label: "오른쪽 맞춤", axis: "x", to: 1 },
	{ id: "top", label: "위쪽 맞춤", axis: "y", to: -1 },
	{ id: "middle", label: "세로 가운데", axis: "y", to: 0 },
	{ id: "bottom", label: "아래쪽 맞춤", axis: "y", to: 1 },
] as const;

export type AlignId = (typeof ALIGN)[number]["id"];

/**
 * The position (-1..1, the box's centre) that puts a `width` x `height` picture, contained in the canvas at scale 1
 * (the planner's natural fit) and drawn at `scale`, against an edge (`to` -1 or 1) or in the middle (0) of `axis`.
 */
export function alignPosition(
	canvas: { readonly width: number; readonly height: number },
	picture: { readonly width: number; readonly height: number },
	scale: { readonly x: number; readonly y: number },
	axis: "x" | "y",
	to: -1 | 0 | 1,
): number {
	if (to === 0) return 0;
	const fit = Math.min(
		canvas.width / picture.width,
		canvas.height / picture.height,
	);
	const half =
		axis === "x"
			? (picture.width * fit * scale.x) / canvas.width
			: (picture.height * fit * scale.y) / canvas.height;
	return Number((to * (1 - half)).toFixed(6));
}
