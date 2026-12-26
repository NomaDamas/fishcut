// The small picture on an 애니메이션 card (#1167, #1738): one picture for each preset of a slot. A move is read from
// the preset's channels (a direction arrow, grow or shrink, a turn), which tells most presets apart. The ones whose
// channels do not (opacity only, or the same scale move as another) have their own picture in `OWN`, by preset id, or
// by `<slot>:<id>` where in and out of one id need two. A preset that data adds later gets the picture its channels
// say until it is given one here; test/look-backdrop.test.ts fails while two presets of a slot show the same one.
import type { AnimationPreset, AnimationSlot } from "@fishcut/core/kinds";
import {
	ArrowDownIcon,
	ArrowLeftIcon,
	ArrowRightIcon,
	ArrowUpIcon,
	ContrastIcon,
	EyeIcon,
	EyeOffIcon,
	FloatIcon,
	GrowIcon,
	HeartbeatIcon,
	PopIcon,
	RotateIcon,
	ShakeIcon,
	ShrinkIcon,
	TypewriterIcon,
	ZoomInIcon,
} from "@/shared/ui";

export type AnimationGlyph = typeof ContrastIcon;

const OWN: { readonly [key: string]: AnimationGlyph } = {
	// 서서히: the fade itself, half lit
	fade: ContrastIcon,
	fade_in_out: ContrastIcon,
	// 고르게 나타나기 / 사라지기: an eye that opens or shuts at an even pace
	"in:fade_linear": EyeIcon,
	"out:fade_linear": EyeOffIcon,
	// 타자기: a text cursor
	type_on: TypewriterIcon,
	// 튀기: a spark
	pop: PopIcon,
	// 커지며 나타나기 / 사라지기: a magnifier, the grow of 확대 stays the corner arrows
	zoom_linear: ZoomInIcon,
	// 조합: 흔들기, 두근두근, 둥실둥실
	sway: ShakeIcon,
	pulse: HeartbeatIcon,
	float: FloatIcon,
};

/** Which way the preset moves the picture: in moves from its first point to rest, out from rest to its last point, a combo from its first move. */
function glyphFromChannels(
	slot: AnimationSlot,
	preset: AnimationPreset,
): AnimationGlyph {
	const c = preset.channels;
	if (c.rotation) return RotateIcon;
	const move = (points: readonly (readonly [number, number])[]) => {
		const first = points[0]?.[1] ?? 0;
		const second = points[1]?.[1] ?? first;
		const last = points.at(-1)?.[1] ?? 0;
		return slot === "combo" ? second - first : last - first;
	};
	if (c.y) return move(c.y) < 0 ? ArrowUpIcon : ArrowDownIcon;
	if (c.x) return move(c.x) < 0 ? ArrowLeftIcon : ArrowRightIcon;
	if (c.scale) return move(c.scale) < 0 ? ShrinkIcon : GrowIcon;
	return ContrastIcon;
}

export function animationGlyph(
	slot: AnimationSlot,
	preset: AnimationPreset,
): AnimationGlyph {
	return (
		OWN[`${slot}:${preset.id}`] ??
		OWN[preset.id] ??
		glyphFromChannels(slot, preset)
	);
}
