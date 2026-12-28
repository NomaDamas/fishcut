// 조각 애니메이션 (CapCut식, #1167): what the 애니메이션 tab reads and sends. The presets and the fields are
// packages/core/kinds/segment-animation.ts; the command is segment.animate (one history step per pick, one gesture
// per drag of the length slider).

import type { Segment } from "@fishcut/core/document";
import {
	ANIMATION_DEFAULT_US,
	type AnimationSlot,
	animationField,
	animationPreset,
} from "@fishcut/core/kinds";
import type { CommandJson } from "@/shared/api";

/** The tab's sub-tabs, in CapCut's order. */
export const ANIMATION_TABS: readonly { slot: AnimationSlot; label: string }[] =
	[
		{ slot: "in", label: "인" },
		{ slot: "out", label: "아웃" },
		{ slot: "combo", label: "조합" },
	];

/** The shortest length the slider and the field take, µs (one frame at 10 fps). */
export const ANIMATION_MIN_US = 100_000;

/** A slot's preset id and its length as it plays (default, clamped to the segment); undefined without one. */
export function animationOf(
	segment: Pick<Segment, "props" | "duration_us">,
	slot: AnimationSlot,
): { preset: string; duration_us: number } | undefined {
	const f = animationField(slot);
	const id = segment.props[f.preset];
	if (typeof id !== "string" || !animationPreset(slot, id)) return undefined;
	const set = segment.props[f.duration];
	const wanted =
		typeof set === "number"
			? set
			: slot === "combo"
				? segment.duration_us
				: ANIMATION_DEFAULT_US;
	return { preset: id, duration_us: Math.min(wanted, segment.duration_us) };
}

/** Picking a preset card (null: 없음). */
export function animateCommand(
	segmentId: string,
	slot: AnimationSlot,
	preset: string | null,
): CommandJson {
	return {
		type: "segment.animate",
		params: { segment_id: segmentId, slot, preset },
	};
}

/** The length field or slider, clamped to [ANIMATION_MIN_US, the segment's length], whole µs. */
export function animationLengthCommand(
	segment: Pick<Segment, "id" | "duration_us">,
	slot: AnimationSlot,
	duration_us: number,
): CommandJson {
	const max = Math.max(ANIMATION_MIN_US, segment.duration_us);
	const us = Math.round(Math.min(max, Math.max(ANIMATION_MIN_US, duration_us)));
	return {
		type: "segment.animate",
		params: { segment_id: segment.id, slot, duration_us: us },
	};
}
