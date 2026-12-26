// Text style presets as data. The one source is packages/core/templates/text-styles/<id>.json (letterbox.* are the
// letterbox frame's look; sample.* are neutral; effect.* are the 글자 효과 cards). The editor applies one with
// text.apply_style; the CLI and the frame commands send the same command with the same props, so a preset looks the
// same whoever applies it. The editor's preset grid and the 글자 효과 cards apply only a preset's look
// (TEXT_LOOK_FIELDS: colour, outline, box, shadow, glow), CapCut식. 글자 조합 (TEXT_COMBOS) are several texts at once.
import type { Json } from "@fishcut/core/kernel";
import { Store } from "@/shared/lib";
import { num, str } from "@/shared/lib/json-value.ts";

export {
	findCombo,
	findPreset,
	PLAIN_TEXT_LOOK,
	SUBTITLE_PRESET_ID,
	TEXT_COMBOS,
	TEXT_EFFECT_PRESETS,
	TEXT_LOOK_FIELDS,
	TEXT_STYLE_PRESETS,
	type TextCombo,
	type TextStylePreset,
} from "@fishcut/core/templates";

/** How a small "Aa" face draws a look in CSS: colour, outline, box and its corners, shadow, glow (scaled down). */
export function lookStyle(props: { readonly [k: string]: Json }): {
	[css: string]: string;
} {
	const color = str(props.color, "#FFFFFF");
	const stroke =
		typeof props.stroke_color === "string" && num(props.stroke_width, 0) > 0
			? props.stroke_color
			: undefined;
	const shadows: string[] = [];
	if (typeof props.glow_color === "string")
		shadows.push(`0 0 6px ${props.glow_color}`, `0 0 2px ${props.glow_color}`);
	if (typeof props.shadow_color === "string") {
		const rad = (num(props.shadow_angle, -45) * Math.PI) / 180;
		shadows.push(
			`${(2 * Math.cos(rad)).toFixed(1)}px ${(-2 * Math.sin(rad)).toFixed(1)}px 2px ${props.shadow_color}`,
		);
	}
	return {
		color,
		...(stroke ? { WebkitTextStroke: `1.5px ${stroke}` } : {}),
		...(typeof props.background === "string"
			? {
					backgroundColor: props.background,
					padding: "0 4px",
					borderRadius: `${Math.min(8, num(props.background_radius, 0) / 3)}px`,
				}
			: {}),
		...(shadows.length ? { textShadow: shadows.join(", ") } : {}),
	};
}

/** An "#RGB", "#RRGGBB" or "#RRGGBBAA" colour as 0..255 channels and an alpha of 0..1. */
function parseHex(
	value: string,
): { rgb: [number, number, number]; alpha: number } | undefined {
	const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim());
	const hex = m?.[1];
	if (!hex) return undefined;
	const full = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
	const channel = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
	return {
		rgb: [channel(0), channel(2), channel(4)],
		alpha: full.length === 8 ? channel(6) / 255 : 1,
	};
}

/** WCAG relative luminance of 0..255 sRGB channels. */
function luminance([r, g, b]: [number, number, number]): number {
	const lin = (c: number) => {
		const s = c / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * The colour a look shows at its edge: the box when it has one, else the outline (when it has width), else the
 * letters. The same order `lookStyle` draws them in, outermost first.
 */
function outerColor(props: { readonly [k: string]: Json }): string {
	if (typeof props.background === "string") return props.background;
	if (typeof props.stroke_color === "string" && num(props.stroke_width, 0) > 0)
		return props.stroke_color;
	return str(props.color, "#FFFFFF");
}

/** The two backdrops a look swatch sits on: black (`dark`) or white (`light`), as `data-backdrop` for the CSS. */
export type LookBackdrop = "dark" | "light";

/**
 * Which backdrop a swatch of a look gets (#1738): black or white, whichever contrasts more with the look's outer
 * colour (box, then outline, then letters). A colour with alpha is blended over the backdrop first, so a half
 * transparent black box counts as the grey it shows as. Given several looks (a 글자 조합 card shows one per line)
 * it picks the backdrop that serves the worst of them best. A tie, or a colour it cannot read, gives `dark`. The
 * one rule of the preset grid in the inspector and of the cards in the 글자 tool.
 */
export function lookBackdrop(
	...looks: readonly { readonly [k: string]: Json }[]
): LookBackdrop {
	const against = (backdrop: 0 | 1) =>
		Math.min(
			...looks.map((look) => {
				const c = parseHex(outerColor(look));
				if (!c) return 1;
				const shown = c.rgb.map(
					(v) => v * c.alpha + backdrop * 255 * (1 - c.alpha),
				) as [number, number, number];
				const [hi, lo] = [luminance(shown), backdrop].sort((a, b) => b - a);
				return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
			}),
		);
	return against(1) > against(0) ? "light" : "dark";
}

/**
 * Bumped when a 내 프리셋 is saved or removed (the inspector's "내 프리셋으로 저장"), so the 글자 tool's 내 프리셋
 * list reads the daemon again. View state only; the presets themselves live in the daemon's data folder.
 */
export const myPresetsVersion = new Store(0);
