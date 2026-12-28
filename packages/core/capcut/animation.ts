// CapCut 조각 animations (in, out, group) of a picture 조각 <-> the core's animation slots (goal capcut-render row 12,
// render bundle 4). The rules are docs/capcut/field-map.md "조각 애니메이션"; in short:
//   - a 조각's `material_animations` entry (one of its extra_material_refs) lists `animations[]`, each with a CapCut
//     `type` (in, out, group, loop), a `resource_id` (the effect bundle), `start` and `duration` in µs;
//   - in plays over [0, duration), out over [length - duration, length) (`start` is that, saved), group over the
//     whole 조각;
//   - the motion lives in the effect bundle; animations.json names the bundles a core preset draws the same, and the
//     preset is drawn only when that bundle is in this Mac's CapCut cache (resources.ts `cachePlace`, the rule the
//     resources classifier uses). Any other animation is kept in the draft and reported
//     `not-supported: animation motion <resource_id>` (`(not in cache)` when only the bundle is missing).
// Pure: plain objects in and out.
import type { Props } from "../document/types.ts";
import type { Json } from "../kernel/index.ts";
import {
	ANIMATION_DEFAULT_US,
	ANIMATION_SLOTS,
	type AnimationSlot,
	animationField,
	animationPreset,
} from "../kinds/segment-animation.ts";
import { ROWS, rowOf, SLOT_OF } from "./animation-rows.ts";
import { type CacheCheck, cachePlace } from "./cache-place.ts";
import { asObj, type Obj } from "./obj.ts";

/** The draft list (under `materials`) that holds 조각 animation entries. */
export const ANIMATION_LIST = "material_animations";

/** Core props the CapCut animation mapping owns on a picture 조각. */
export const ANIMATION_PROPS: readonly string[] = ANIMATION_SLOTS.flatMap(
	(s) => {
		const f = animationField(s);
		return [f.preset, f.duration];
	},
);

/** The animations[] of a `material_animations` entry. */
function listOf(entry: unknown): Obj[] {
	const a = asObj(entry)?.animations;
	return Array.isArray(a)
		? a.map((x) => asObj(x)).filter((x): x is Obj => x !== undefined)
		: [];
}

/** Whether an animation's bundle (its `path`) is in this Mac's CapCut cache; no cache roots: never. */
export function bundleInCache(
	animation: unknown,
	cache: CacheCheck | undefined,
): boolean {
	const path = asObj(animation)?.path;
	return (
		cache !== undefined &&
		typeof path === "string" &&
		cachePlace(path, cache).kind === "cache"
	);
}

/** Whether the import draws this animation with a core preset (mapped in animations.json and its bundle cached). */
function drawn(a: Obj, cache: CacheCheck | undefined): boolean {
	const slot = SLOT_OF[typeof a.type === "string" ? a.type : ""];
	return (
		slot !== undefined &&
		rowOf(a.resource_id, slot) !== undefined &&
		bundleInCache(a, cache)
	);
}

/** A 조각's CapCut animations -> core animation props, and notes for those the core does not draw. */
export function animationsOf(
	entry: unknown,
	length: number,
	cache: CacheCheck | undefined,
): { props: Props; notes: string[] } {
	const props: { [k: string]: Json } = {};
	const notes: string[] = [];
	for (const a of listOf(entry)) {
		const type = typeof a.type === "string" ? a.type : "";
		const rid = typeof a.resource_id === "string" ? a.resource_id : "";
		const what = `${rid}${typeof a.name === "string" && a.name ? ` (${a.name})` : ""}`;
		const slot = SLOT_OF[type];
		const row = slot ? rowOf(rid, slot) : undefined;
		const d = a.duration;
		if (!slot || !row || !animationPreset(slot, row.preset)) {
			notes.push(`not-supported: animation motion ${what}`);
			continue;
		}
		if (typeof d !== "number" || !Number.isSafeInteger(d) || d <= 0) {
			notes.push(`not-supported: animation motion ${what} (no length)`);
			continue;
		}
		if (!bundleInCache(a, cache)) {
			notes.push(`not-supported: animation motion ${what} (not in cache)`);
			continue;
		}
		const f = animationField(slot);
		props[f.preset] = row.preset;
		props[f.duration] = slot === "combo" ? Math.min(d, length) : d;
	}
	// CapCut keeps in and out, or one group; the core's combo replaces in and out
	if (props.animation_combo !== undefined)
		for (const s of ["in", "out"] as const) {
			const f = animationField(s);
			if (props[f.preset] !== undefined) {
				notes.push(`not-supported: a group animation with an ${s} animation`);
				delete props[f.preset];
				delete props[f.duration];
			}
		}
	return { props, notes };
}

export interface AnimationWrite {
	/** The new `material_animations` entry, or undefined when the base one stands. */
	readonly entry: Obj | undefined;
	/** Why it cannot be written. */
	readonly refused?: string;
}

/**
 * Core animation props -> the 조각's `material_animations` entry built on the base one (undefined: none yet). An
 * animation the core does not map stays unless the core sets that slot; an out animation's `start` follows the 조각
 * length. `bundleOf` finds an effect bundle in this Mac's CapCut cache, for an animation the draft does not have yet.
 * `target` is the shape of a new animation: a picture's (`panel` video, `material_type` video) or a text's (CapCut
 * 9.8.0 saves a text in-animation with `panel` "" and `material_type` sticker).
 */
export function animationEntryOf(
	props: Props,
	base: Obj | undefined,
	length: number,
	newEntryId: string,
	bundleOf: ((resourceId: string) => string | undefined) | undefined,
	cache: CacheCheck | undefined,
	target: "picture" | "text" = "picture",
): AnimationWrite {
	const list = listOf(base);
	const out: Obj[] = [];
	const wanted = new Map<AnimationSlot, { preset: string; duration: number }>();
	for (const slot of ANIMATION_SLOTS) {
		const f = animationField(slot);
		const preset = props[f.preset];
		if (typeof preset !== "string") continue;
		const set = props[f.duration];
		const duration =
			typeof set === "number"
				? set
				: slot === "combo"
					? length
					: ANIMATION_DEFAULT_US;
		wanted.set(slot, { preset, duration: Math.min(duration, length) });
	}
	const done = new Set<AnimationSlot>();
	for (const a of list) {
		const slot = SLOT_OF[typeof a.type === "string" ? a.type : ""];
		const row = slot ? rowOf(a.resource_id, slot) : undefined;
		const w = slot ? wanted.get(slot) : undefined;
		// an animation the import did not draw (not mapped, or its bundle not cached) stays unless the core sets its slot
		const mapped = drawn(a, cache);
		if (!slot || (!mapped && !w)) {
			out.push(a);
			continue;
		}
		if (!w || done.has(slot)) continue; // the core took it off
		if (mapped && row && row.preset === w.preset) {
			out.push(timed(a, slot, w.duration, length));
			done.add(slot);
		}
	}
	for (const [slot, w] of wanted) {
		if (done.has(slot)) continue;
		const row = ROWS.find(
			(r) => SLOT_OF[r.type] === slot && r.preset === w.preset,
		);
		if (!row)
			return {
				entry: undefined,
				refused: `the ${slot} animation ${w.preset} has no CapCut animation (animations.json)`,
			};
		if (row.name === null)
			return {
				entry: undefined,
				refused: `CapCut's name of animation ${row.resource_id} is not known, so it is not made new`,
			};
		const path = bundleOf?.(row.resource_id);
		if (path === undefined)
			return {
				entry: undefined,
				refused: `animation ${row.resource_id} (${row.name}) is not in this Mac's CapCut cache`,
			};
		out.push(
			timed(
				{
					id: row.resource_id,
					type: row.type,
					start: 0,
					duration: 0,
					path,
					platform: "all",
					resource_id: row.resource_id,
					third_resource_id: row.resource_id,
					source_platform: 1,
					name: row.name,
					category_id: row.type,
					category_name: row.type,
					panel: target === "text" ? "" : "video",
					material_type: target === "text" ? "sticker" : "video",
					anim_adjust_params: null,
					request_id: "",
				},
				slot,
				w.duration,
				length,
			),
		);
	}
	const entry: Obj = base
		? { ...base, animations: out }
		: {
				id: newEntryId,
				type: "sticker_animation",
				animations: out,
				multi_language_current: "none",
			};
	return { entry };
}

/** An animation with the core's length, and an out animation's start at the 조각's end. */
function timed(
	a: Obj,
	slot: AnimationSlot,
	duration: number,
	length: number,
): Obj {
	const start = slot === "out" ? length - duration : 0;
	const same =
		a.duration === duration &&
		(slot !== "out" || Math.abs((a.start as number) + duration - length) <= 1);
	return same ? a : { ...a, start, duration };
}
