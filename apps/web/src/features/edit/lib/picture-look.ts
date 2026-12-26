// The commands the inspector's 배경 제거, 마스크 and 기본 (모션 블러, 배경 채우기) sections send (CapCut식, #1169):
// one command per pick or typed value (a slider drag is one gesture), and a keyframe at the playhead instead of the
// plain value once a field has keyframes (the same rule as 변형). The fields and their limits are the kinds'
// (packages/core/kinds/picture-look.ts).
import type { Segment, VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	BACKDROP_FIELDS,
	CHROMA_FIELDS,
	MASK_DEFAULT_SIZE,
	MASK_FIELDS,
	MASK_SHAPE_LABELS,
	MASK_SHAPES,
	type MaskShape,
	MOTION_BLUR_FIELDS,
} from "@fishcut/core/kinds";
import type { CommandJson } from "@/shared/api";
import { keyframeTarget, setKeyframe } from "./commands.ts";
import { resetFieldsCommands } from "./look.ts";

const lookGroups = {
	mask: { fields: MASK_FIELDS, command: "segment.set_mask" },
	chroma: { fields: CHROMA_FIELDS, command: "segment.set_chroma_key" },
	backdrop: { fields: BACKDROP_FIELDS, command: "segment.set_backdrop" },
	motion: { fields: MOTION_BLUR_FIELDS, command: "segment.set_motion_blur" },
} as const;

/** The command that owns a look field. */
export function lookCommandType(field: string): string | undefined {
	return Object.values(lookGroups).find(({ fields }) => field in fields)
		?.command;
}

/** Set (or with null clear) look fields of one group, one command. */
export function lookCommand(
	segment: Segment,
	props: { [field: string]: Json },
): CommandJson[] {
	const first = Object.keys(props)[0];
	const type = first ? lookCommandType(first) : undefined;
	if (!type) return [];
	return [{ type, params: { segment_id: segment.id, props } }];
}

/** A number look field set at the playhead: a keyframe there when the field has keyframes, else the plain value. */
export function lookValue(
	doc: VideoDocument,
	segment: Segment,
	field: string,
	value: number,
	playheadUs: number,
): CommandJson[] {
	const at = keyframeTarget(doc, segment, field, playheadUs);
	if (at !== undefined) return [setKeyframe(segment.id, field, at, value)];
	return lookCommand(segment, { [field]: value });
}

/** The sub-tabs under a picture's 동영상/이미지 tab, CapCut식 order; text keeps its own list (글자 조합). */
export interface PictureSubtab {
	readonly id: "basic" | "background" | "mask" | "retouch";
	readonly label: string;
}
export const PICTURE_SUBTABS: readonly PictureSubtab[] = [
	{ id: "basic", label: "기본" },
	{ id: "background", label: "배경 제거" },
	{ id: "mask", label: "마스크" },
	{ id: "retouch", label: "인물 보정" },
];

/** The mask cards: the built shapes, then the two that are not built (with the reason the card shows). */
export const MASK_CARDS: readonly {
	readonly id: MaskShape | "brush" | "pen";
	readonly label: string;
	readonly reason?: string;
}[] = [
	...MASK_SHAPES.map((id) => ({ id, label: MASK_SHAPE_LABELS[id] })),
	{
		id: "brush",
		label: "브러시",
		reason: "미리보기 위에 칠하는 도구가 아직 없어 만들지 않았습니다",
	},
	{
		id: "pen",
		label: "펜",
		reason: "미리보기 위에 점을 찍는 도구가 아직 없어 만들지 않았습니다",
	},
];

/** A new mask of `shape` (CapCut식: centred, half the picture), or the shape changed with the rest kept. */
export function maskShapeCommand(
	segment: Segment,
	shape: MaskShape | null,
): CommandJson[] {
	if (shape === null) return lookCommand(segment, { mask: null });
	const fresh = typeof segment.props.mask !== "string";
	return lookCommand(segment, {
		mask: shape,
		...(fresh
			? {
					mask_width: shape === "split" ? 1 : MASK_DEFAULT_SIZE,
					mask_height: shape === "band" ? 0.2 : MASK_DEFAULT_SIZE,
				}
			: {}),
	});
}

/** Clear the group's stored values and keyframes in one undoable edit. */
export function resetLook(
	segment: Segment,
	group: keyof typeof lookGroups,
): CommandJson[] {
	const { fields, command } = lookGroups[group];
	return resetFieldsCommands(segment, Object.keys(fields), command);
}
