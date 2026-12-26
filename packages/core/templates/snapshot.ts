// A runtime skill can be removed or replaced. Save only the selected declarative
// template and the presets it actually uses, never the skill folder or its tools.
import type { VideoDocument } from "../document/index.ts";
import { audioMixProfile } from "./audio-mix.ts";
import {
	BUNDLED_TEMPLATES,
	type Frame,
	findPreset,
	isBundledStyle,
	type Style,
	type TextStylePreset,
} from "./catalog.ts";

export function templateSnapshot(
	frame: Frame,
	style?: Style,
	previous?: VideoDocument,
): VideoDocument["template_snapshot"] {
	const ids = new Set([
		...frame.title.presets,
		frame.card?.title_preset,
		frame.subtitle?.preset,
		...Object.values(frame.aspects ?? {}).map((a) => a.subtitle?.preset),
		...(frame.banner ?? []).map((b) => b.preset),
	]);
	const textStyles: TextStylePreset[] = [];
	for (const id of ids) {
		if (!id) continue;
		const preset = findPreset(id, previous);
		if (!preset) throw new Error(`text style preset "${id}" is missing`);
		textStyles.push(preset);
	}
	if (
		BUNDLED_TEMPLATES.frames.includes(frame) &&
		(!style || isBundledStyle(style)) &&
		textStyles.every((p) => BUNDLED_TEMPLATES.textStyles.includes(p))
	)
		return undefined;
	const { composition: _composition, manim: _manim, ...layout } = frame;
	return structuredClone({
		version: 1 as const,
		frame: layout,
		...(style ? { style } : {}),
		textStyles,
		mix: audioMixProfile(style?.audio.mix_profile),
	});
}
