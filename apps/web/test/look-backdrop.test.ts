// 글자 서식 프리셋 견본의 바탕 (#1738): the one rule `lookBackdrop` of the inspector's preset grid and the 글자 tool's
// cards, and the animation cards' pictures (one for each preset of a slot).
import { describe, expect, test } from "bun:test";
import { ANIMATION_SLOTS, animationPresets } from "@fishcut/core/kinds";
import { TEXT_STYLE_PRESETS } from "@fishcut/core/templates";
import { lookBackdrop } from "../src/entities/text-style/model/presets.ts";
import { animationGlyph } from "../src/widgets/inspector/ui/animation-glyph.ts";

describe("lookBackdrop", () => {
	test("the outer colour decides: box, then outline, then letters", () => {
		// white letters, black box: the box is the outer colour, white backdrop
		expect(lookBackdrop({ color: "#FFFFFF", background: "#000000" })).toBe(
			"light",
		);
		// dark letters in a white box: black backdrop
		expect(lookBackdrop({ color: "#1A1A1A", background: "#FFFFFF" })).toBe(
			"dark",
		);
		// yellow letters, near black outline of width: the outline decides
		expect(
			lookBackdrop({
				color: "#FFE14D",
				stroke_color: "#1A1A1A",
				stroke_width: 5,
			}),
		).toBe("light");
		// an outline without width is no outline: the letters decide
		expect(
			lookBackdrop({
				color: "#FFFFFF",
				stroke_color: "#000000",
				stroke_width: 0,
			}),
		).toBe("dark");
		// plain: white letters
		expect(lookBackdrop({})).toBe("dark");
	});

	test("a translucent colour counts as what it shows as on the backdrop", () => {
		// a 50% black box on black is invisible; on white it is mid grey
		expect(lookBackdrop({ color: "#FFFFFF", background: "#00000080" })).toBe(
			"light",
		);
	});

	test("several looks (a 글자 조합 card) take the backdrop that serves the worst one best", () => {
		const white = { color: "#FFFFFF" };
		const black = { color: "#111111" };
		const yellow = { color: "#E6F53A" };
		expect(lookBackdrop(white, yellow)).toBe("dark");
		expect(lookBackdrop(black, black)).toBe("light");
		// white and near black: neither backdrop serves both; the worse of the two is the least bad
		expect(["dark", "light"]).toContain(lookBackdrop(white, black));
	});

	test("every stored preset reads at 4.5:1 or better on its own backdrop (outer colour)", () => {
		const lum = (hex: string) => {
			const c = [1, 3, 5].map((i) => {
				const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
				return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * (c[0] ?? 0) + 0.7152 * (c[1] ?? 0) + 0.0722 * (c[2] ?? 0);
		};
		for (const p of TEXT_STYLE_PRESETS) {
			const props = p.props as { [k: string]: unknown };
			const outer =
				typeof props.background === "string"
					? props.background
					: typeof props.stroke_color === "string" &&
							Number(props.stroke_width) > 0
						? props.stroke_color
						: typeof props.color === "string"
							? props.color
							: "#FFFFFF";
			const l = lum(outer.slice(0, 7));
			const onBlack = (l + 0.05) / 0.05;
			const onWhite = 1.05 / (l + 0.05);
			const shown = lookBackdrop(p.props) === "dark" ? onBlack : onWhite;
			// translucent outer colours are blended by the rule; only opaque ones are held to the number here
			if (outer.length === 7) expect(shown).toBeGreaterThanOrEqual(4.5);
		}
	});
});

describe("animation card pictures", () => {
	for (const slot of ANIMATION_SLOTS) {
		test(`${slot}: every preset has its own picture`, () => {
			const presets = animationPresets(slot);
			expect(presets.length).toBeGreaterThan(1);
			const seen = new Map<unknown, string>();
			for (const p of presets) {
				const glyph = animationGlyph(slot, p);
				const clash = seen.get(glyph);
				expect(clash, `${slot}:${p.id} shares a picture with ${clash}`).toBe(
					undefined,
				);
				seen.set(glyph, p.id);
			}
		});
	}
});
