// Which CapCut animations the core draws (animations.json): the one table the import (animation.ts) and the resource
// classifier (resources.ts) both ask, so the classifier never calls an animation drawable that import leaves out.
import type { AnimationSlot } from "../kinds/segment-animation.ts";
import { animationPreset } from "../kinds/segment-animation.ts";
import table from "./animations.json" with { type: "json" };

export interface Row {
	readonly resource_id: string;
	readonly type: string;
	readonly preset: string;
	readonly name: string | null;
}
export const ROWS = (table as unknown as { animations: readonly Row[] })
	.animations;

/** CapCut's animation type -> the core slot. `loop` (repeat between in and out) has no slot. */
export const SLOT_OF: { readonly [type: string]: AnimationSlot } = {
	in: "in",
	out: "out",
	group: "combo",
};

export function rowOf(
	resourceId: unknown,
	slot: AnimationSlot,
): Row | undefined {
	return ROWS.find(
		(r) => r.resource_id === resourceId && SLOT_OF[r.type] === slot,
	);
}

/** Whether the core has a preset for this CapCut animation (its type and resource id), whatever the cache holds. */
export function animationHasPreset(
	type: unknown,
	resourceId: unknown,
): boolean {
	const slot = SLOT_OF[typeof type === "string" ? type : ""];
	const row = slot ? rowOf(resourceId, slot) : undefined;
	return (
		slot !== undefined &&
		row !== undefined &&
		animationPreset(slot, row.preset) !== undefined
	);
}

/**
 * The core presets a writer can put on a 조각 that has no animation yet, per slot: a row whose CapCut name is known and
 * whose bundle `bundleOf` finds in this Mac's CapCut cache (the same rule `animationEntryOf` writes by). A preset not
 * listed would make the writer refuse the draft.
 */
export function writableAnimations(
	bundleOf: (resourceId: string) => string | undefined,
): { readonly [slot in AnimationSlot]: ReadonlySet<string> } {
	const out = {
		in: new Set<string>(),
		out: new Set<string>(),
		combo: new Set<string>(),
	};
	for (const r of ROWS) {
		const slot = SLOT_OF[r.type];
		if (!slot || r.name === null || bundleOf(r.resource_id) === undefined)
			continue;
		if (animationPreset(slot, r.preset)) out[slot].add(r.preset);
	}
	return out;
}
