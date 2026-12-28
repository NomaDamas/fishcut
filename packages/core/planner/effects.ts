// Effects compute values only; drawing stays in the compositor (design rule 4). A text effect turns a glyph
// index and a segment-local time into per-glyph opacity and offset. Effects are registered by id, so a new
// one is a new entry, not a planner change. The text kind declares which ids a segment may name
// (`text_in` in kinds/builtin.ts).

export interface GlyphState {
	opacity: number;
	dx: number;
	dy: number;
}

export interface TextEffectParams {
	/** Delay between two glyphs starting, µs. */
	stagger_us: number;
	/** Time one glyph takes, µs. */
	duration_us: number;
	/** Rise distance in px (already scaled from the font size). */
	rise_px: number;
}

export interface TextEffect {
	readonly id: string;
	/** State of glyph `index` (of `count`) at segment-local time `t` µs. */
	glyph(
		index: number,
		count: number,
		t: number,
		p: TextEffectParams,
	): GlyphState;
}

const STILL: GlyphState = { opacity: 1, dx: 0, dy: 0 };

function easeOutCubic(t: number): number {
	return 1 - (1 - t) ** 3;
}

function progress(index: number, t: number, p: TextEffectParams): number {
	if (p.duration_us <= 0) return t >= index * p.stagger_us ? 1 : 0;
	const u = (t - index * p.stagger_us) / p.duration_us;
	return Math.min(1, Math.max(0, u));
}

export const TEXT_EFFECTS: readonly TextEffect[] = [
	{ id: "none", glyph: () => STILL },
	{
		id: "fade",
		glyph: (i, _n, t, p) => ({
			opacity: easeOutCubic(progress(i, t, p)),
			dx: 0,
			dy: 0,
		}),
	},
	{
		// Glyphs appear one after another, fading in while rising to their place.
		id: "rise",
		glyph: (i, _n, t, p) => {
			const e = easeOutCubic(progress(i, t, p));
			return { opacity: e, dx: 0, dy: (1 - e) * p.rise_px };
		},
	},
];

export class EffectRegistry {
	private byId = new Map<string, TextEffect>();
	constructor(effects: readonly TextEffect[] = TEXT_EFFECTS) {
		for (const e of effects) this.register(e);
	}
	register(effect: TextEffect): this {
		this.byId.set(effect.id, effect);
		return this;
	}
	text(id: string): TextEffect {
		const e = this.byId.get(id);
		if (!e) throw new Error(`text effect "${id}" is not registered`);
		return e;
	}
}
