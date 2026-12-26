// 속도 효과 (docs/glossary.md): a speed ramp (a 곡선 속도) with a look on its fast part. Each effect is data: the
// ramp's points and how strong each look is at full speed. The planner reads how fast the segment runs at an
// instant (0 at 1x or slower, 1 at the ramp's top speed) and scales the look by it, so preview and export match.
import type { Segment } from "../document/index.ts";
import { SPEED_EFFECT_IDS, type SpeedEffectId } from "../kinds/builtin.ts";
import { sourceTimeExact, speedCurve } from "./speed.ts";

export interface SpeedEffectLook {
	/** A white flash over the picture at full strength (its opacity). */
	readonly flash?: number;
	/** Added to 채도 at full strength. */
	readonly saturation?: number;
	/** Blur radius at full strength, as a share of the frame's short side. */
	readonly blur?: number;
	/** Shake distance at full strength, as a share of the frame's short side. */
	readonly shake?: number;
	/** Opacity taken away at full strength. */
	readonly dim?: number;
	/** Extra scale at full strength (1.2 = 20% bigger). */
	readonly zoom?: number;
	/** Hue turn at full strength, degrees. */
	readonly hue?: number;
}

export interface SpeedEffect {
	/** The ramp: speed points along the segment (segment.set_speed_curve shape). */
	readonly points: readonly {
		x: number;
		speed: number;
		easing?: "ease_in_out";
	}[];
	readonly look: SpeedEffectLook;
}

const RAMP = (top: number) =>
	[
		{ x: 0, speed: 1 },
		{ x: 0.3, speed: 1, easing: "ease_in_out" as const },
		{ x: 0.5, speed: top, easing: "ease_in_out" as const },
		{ x: 0.7, speed: 1 },
		{ x: 1, speed: 1 },
	] as const;

export const SPEED_EFFECTS: { readonly [id in SpeedEffectId]: SpeedEffect } = {
	flash: { points: RAMP(4), look: { flash: 0.85 } },
	blur_shake: { points: RAMP(4), look: { blur: 0.012, shake: 0.02 } },
	fade_blur: { points: RAMP(3), look: { blur: 0.01, dim: 0.5 } },
	retro_zoom: { points: RAMP(3), look: { zoom: 0.25, saturation: 0.4 } },
	rainbow: { points: RAMP(3), look: { hue: 300, saturation: 0.3 } },
};

export function speedEffectOf(s: Segment): SpeedEffect | undefined {
	const id = s.props.speed_effect;
	return typeof id === "string" &&
		(SPEED_EFFECT_IDS as readonly string[]).includes(id)
		? SPEED_EFFECTS[id as SpeedEffectId]
		: undefined;
}

/** How strong the 속도 효과 is at local time t: 0 at 1x or slower, 1 at the curve's top speed. */
export function speedEffectStrength(s: Segment, t: number): number {
	const column = speedCurve(s);
	if (!column) return 0;
	const top = Math.max(...column.map((k) => k.value));
	if (top <= 1) return 0;
	const h = 1000;
	// Keep the same derivative window around a split: both pieces still sample the original speed effect.
	const lo = -(s.source_clock?.offset_us ?? 0);
	const hi = lo + (s.source_clock?.duration_us ?? s.duration_us);
	const a = Math.max(lo, Math.min(hi, t - h));
	const b = Math.max(lo, Math.min(hi, t + h));
	if (b <= a) return 0;
	const speed = (sourceTimeExact(s, b) - sourceTimeExact(s, a)) / (b - a);
	const k = Math.min(1, Math.max(0, (speed - 1) / (top - 1)));
	// below a hair of 1x is 1x (the integral table is not exact to the last bit)
	return k < 1e-4 ? 0 : k;
}
