// 조각 애니메이션 at a local time: the in, out and combo presets a segment picked (kinds/segment-animation.ts)
// become multipliers and offsets for its placement. A preset channel is a keyframe column over progress and goes
// through the same evaluateKeyframes and cubicBezier as stored keyframes, so preview, export and the CLI agree.
import type { Keyframe, Segment } from "../document/index.ts";
import {
	ANIMATION_CHANNELS,
	ANIMATION_DEFAULT_US,
	type AnimationChannel,
	type AnimationPreset,
	type AnimationSlot,
	animationField,
	animationPreset,
} from "../kinds/segment-animation.ts";
import { evaluateKeyframes } from "./keyframes.ts";

/** What the animations do to a placement at one instant. Identity: {1, 1, 0, 0, 0}. */
export interface AnimationEffect {
	readonly opacity: number;
	readonly scale: number;
	/** Position units (-1..1 is the canvas). */
	readonly x: number;
	readonly y: number;
	/** Degrees, clockwise. */
	readonly rotation: number;
}

export const NO_ANIMATION: AnimationEffect = {
	opacity: 1,
	scale: 1,
	x: 0,
	y: 0,
	rotation: 0,
};

/** Progress runs 0..1 as at_us 0..PROGRESS_US in the cached columns. */
const PROGRESS_US = 1_000_000;
const columns = new WeakMap<
	AnimationPreset,
	Partial<Record<AnimationChannel, readonly Keyframe[]>>
>();

function columnsOf(
	preset: AnimationPreset,
): Partial<Record<AnimationChannel, readonly Keyframe[]>> {
	let c = columns.get(preset);
	if (!c) {
		c = {};
		for (const channel of ANIMATION_CHANNELS) {
			const points = preset.channels[channel];
			if (!points) continue;
			c[channel] = points.map(([p, value]) => ({
				at_us: Math.round(p * PROGRESS_US),
				value,
				interp: "bezier" as const,
				bezier: preset.ease,
			}));
		}
		columns.set(preset, c);
	}
	return c;
}

/** A slot's preset and length on this segment (length clamped to the segment); undefined when it has none. */
export function slotOf(
	segment: Segment,
	slot: AnimationSlot,
): { preset: AnimationPreset; duration_us: number } | undefined {
	const f = animationField(slot);
	const id = segment.props[f.preset];
	if (typeof id !== "string") return undefined;
	const preset = animationPreset(slot, id);
	if (!preset) return undefined;
	const set = segment.props[f.duration];
	const wanted =
		typeof set === "number"
			? set
			: slot === "combo"
				? segment.duration_us
				: ANIMATION_DEFAULT_US;
	return { preset, duration_us: Math.min(wanted, segment.duration_us) };
}

/**
 * The animations of `segment` at local time `t` (µs). In runs over [0, in), out over [duration - out, duration),
 * combo over [0, combo); outside its span a slot does nothing. When spans overlap their effects compose.
 */
export function animationAt(segment: Segment, t: number): AnimationEffect {
	let opacity = 1;
	let scale = 1;
	let x = 0;
	let y = 0;
	let rotation = 0;
	let any = false;
	for (const slot of ["in", "out", "combo"] as const) {
		const s = slotOf(segment, slot);
		if (!s || s.duration_us <= 0) continue;
		const start = slot === "out" ? segment.duration_us - s.duration_us : 0;
		if (t < start || t >= start + s.duration_us) continue;
		const p = Math.round(((t - start) / s.duration_us) * PROGRESS_US);
		const c = columnsOf(s.preset);
		const at = (channel: AnimationChannel, identity: number) => {
			const column = c[channel];
			return column ? evaluateKeyframes(column, p) : identity;
		};
		opacity *= at("opacity", 1);
		scale *= at("scale", 1);
		x += at("x", 0);
		y += at("y", 0);
		rotation += at("rotation", 0);
		any = true;
	}
	return any ? { opacity, scale, x, y, rotation } : NO_ANIMATION;
}
