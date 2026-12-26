// 조각 애니메이션 (docs/glossary.md): presets as data (segment-animations.json, the one list the planner, the
// command and the screen read) and the segment fields that pick one per slot. The planner turns them into
// transform and opacity at a local time (planner/segment-animation.ts).

import { choice, type FieldSchema, num, OPTIONAL } from "./fields.ts";
import presets from "./segment-animations.json" with { type: "json" };

/** Where an animation plays: from the segment start (in), up to its end (out), or across it (combo). */
export const ANIMATION_SLOTS = ["in", "out", "combo"] as const;
export type AnimationSlot = (typeof ANIMATION_SLOTS)[number];

/** A preset's moving value: opacity and scale multiply the segment's own, x, y and rotation add to it. */
export const ANIMATION_CHANNELS = [
	"opacity",
	"scale",
	"x",
	"y",
	"rotation",
] as const;
export type AnimationChannel = (typeof ANIMATION_CHANNELS)[number];

export interface AnimationPreset {
	readonly id: string;
	/** Korean name the screen shows. */
	readonly label: string;
	/** Cubic bezier [x1, y1, x2, y2] between two points of a channel. */
	readonly ease: readonly [number, number, number, number];
	/** [progress 0..1, value] points per channel, progress ascending, first at 0 and last at 1. */
	readonly channels: {
		readonly [c in AnimationChannel]?: readonly (readonly [number, number])[];
	};
}

interface PresetFile {
	readonly default_duration_us: number;
	readonly in: readonly AnimationPreset[];
	readonly out: readonly AnimationPreset[];
	readonly combo: readonly AnimationPreset[];
}

const FILE = presets as unknown as PresetFile;

/** In and out last this long unless set; a combo lasts the whole segment unless set. */
export const ANIMATION_DEFAULT_US = FILE.default_duration_us;

/** The presets of a slot, in the order the screen shows them. */
export function animationPresets(
	slot: AnimationSlot,
): readonly AnimationPreset[] {
	return FILE[slot];
}

export function animationPreset(
	slot: AnimationSlot,
	id: string,
): AnimationPreset | undefined {
	return FILE[slot].find((p) => p.id === id);
}

/** The segment field holding a slot's preset id, and the one holding its length. */
export function animationField(slot: AnimationSlot): {
	readonly preset: string;
	readonly duration: string;
} {
	return { preset: `animation_${slot}`, duration: `animation_${slot}_us` };
}

const SLOT_NAMES: { readonly [s in AnimationSlot]: string } = {
	in: "In animation (from the segment start)",
	out: "Out animation (up to the segment end)",
	combo: "Combo animation (across the segment; replaces in and out)",
};

/** The animation fields every visual kind has (all optional: absent = no animation). */
export const ANIMATION_FIELDS: FieldSchema = Object.fromEntries(
	ANIMATION_SLOTS.flatMap((slot) => {
		const f = animationField(slot);
		return [
			[
				f.preset,
				choice(
					SLOT_NAMES[slot],
					animationPresets(slot).map((p) => p.id),
					OPTIONAL,
				),
			],
			[
				f.duration,
				num(`${SLOT_NAMES[slot]} length`, {
					optional: true,
					min: 0,
					exclusiveMin: true,
					integer: true,
					unit: "us",
				}),
			],
		];
	}),
);
