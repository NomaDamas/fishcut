// The look of one CapCut text in CapCut's own units (goal capcut-render row 10, #1370): `styledEntry` gives the
// `texts` entry with the options applied, in the entry and in every style range of its `content`. It edits no draft:
// `capcut text style` reads the core values of the result (text.ts `readText`) and sends them as `text.set_style`, and
// the codec writer writes them (text.ts `writeText`), so a text's look reaches the draft the same way any edit does.
import { type DraftFolder, jsonOf } from "./draft/draft-folder.ts";
import { toJs } from "./json-lossless.ts";
import { asObj, type Obj } from "./mapping.ts";
import {
	CHECK_BACKGROUND,
	CHECK_SHADOW,
	CHECK_STROKE,
	parseContent,
	pyJson,
	rgbOfHex,
} from "./text.ts";

/** An option the text cannot take (a bad colour, a size out of range). */
export class TextStyleError extends Error {}

export interface TextStyleOptions {
	/** CapCut size units (the number the size box shows). */
	readonly size?: number;
	/** `#RRGGBB`. */
	readonly color?: string;
	readonly align?: "left" | "center" | "right";
	readonly italic?: boolean;
	readonly underline?: boolean;
	/** `#RRGGBB`, or `none` to remove the outline. */
	readonly outlineColor?: string;
	/** CapCut's outline width (0.08 is its default). */
	readonly outlineWidth?: number;
	/** `#RRGGBB` box colour, or `none` to remove the box. */
	readonly background?: string;
	/** Box opacity 0-1. */
	readonly backgroundAlpha?: number;
	/** `#RRGGBB` shadow colour, or `none` to remove the shadow. */
	readonly shadow?: string;
	/** CapCut's `letter_spacing` (em fractions, 0.05 per UI step). */
	readonly letterSpacing?: number;
	/** CapCut's `line_spacing` (0.02 is its default). */
	readonly lineSpacing?: number;
	/** Opacity of the text colour, 0-1 (`text_alpha`). */
	readonly textAlpha?: number;
}

const ALIGN = { left: 0, center: 1, right: 2 } as const;
const NONE = "none";

function colorOrThrow(v: string, flag: string): [number, number, number] {
	const rgb = rgbOfHex(v);
	if (!rgb || v.length !== 7)
		throw new TextStyleError(`${flag} must be #RRGGBB (or none where allowed)`);
	return rgb;
}

/** The `content` string with `styles` mapped by `fn` (the other members and their order stay). */
function contentWith(content: string, fn: (style: Obj) => Obj): string {
	const raw = JSON.parse(content) as Obj;
	const styles = Array.isArray(raw.styles) ? (raw.styles as Obj[]) : [];
	return pyJson({ ...raw, styles: styles.map((s) => fn({ ...s })) }, content);
}

/** The text entry `m` with the style options applied (CapCut units). The input is not changed. */
export function styledEntry(m: Obj, o: TextStyleOptions): Obj {
	if (typeof m.content !== "string" || !parseContent(m.content))
		throw new TextStyleError("the text content is not readable");
	const patch: Obj = {};
	let flags = typeof m.check_flag === "number" ? m.check_flag : 0;
	const styleEdits: ((s: Obj) => void)[] = [];
	if (o.size !== undefined) {
		if (!(o.size > 0 && o.size <= 200))
			throw new TextStyleError("--size must be above 0 and at most 200");
		const size = o.size;
		patch.font_size = size;
		styleEdits.push((s) => {
			s.size = size;
		});
	}
	if (o.color !== undefined) {
		const rgb = colorOrThrow(o.color, "--color");
		patch.text_color = o.color.toLowerCase();
		styleEdits.push((s) => {
			const fill = (asObj(s.fill) ?? {}) as Obj;
			const c = (asObj(fill.content) ?? {}) as Obj;
			s.fill = {
				...fill,
				content: {
					...c,
					solid: { ...((asObj(c.solid) ?? {}) as Obj), color: rgb },
					render_type: "solid",
				},
			};
		});
	}
	if (o.textAlpha !== undefined) {
		if (!(o.textAlpha >= 0 && o.textAlpha <= 1))
			throw new TextStyleError("--text-opacity must be 0 to 1");
		patch.text_alpha = o.textAlpha;
	}
	if (o.align !== undefined) patch.alignment = ALIGN[o.align];
	if (o.italic !== undefined) {
		patch.italic_degree = o.italic ? 10 : 0;
		const italic = o.italic;
		styleEdits.push((s) => {
			if (italic) s.italic = true;
			else delete s.italic;
		});
	}
	if (o.underline !== undefined) {
		patch.underline = o.underline;
		const underline = o.underline;
		styleEdits.push((s) => {
			if (underline) s.underline = true;
			else delete s.underline;
		});
	}
	if (o.outlineColor !== undefined || o.outlineWidth !== undefined) {
		if (o.outlineColor === NONE) {
			flags &= ~CHECK_STROKE;
			styleEdits.push((s) => {
				s.strokes = [];
			});
		} else {
			const rgb = o.outlineColor
				? colorOrThrow(o.outlineColor, "--outline-color")
				: undefined;
			const width = o.outlineWidth ?? 0.08;
			if (!(width > 0 && width <= 1))
				throw new TextStyleError(
					"--outline-width must be above 0 and at most 1",
				);
			flags |= CHECK_STROKE;
			// CapCut keeps the thickness twice and writes both when the person changes it: in the style range
			// (`strokes[].width`) and in the text entry (`border_width`, same number; evidence: a draft CapCut saved
			// after an outline change has 0.04 in both). `border_color` stays "" in CapCut's own drafts, so it is not written.
			patch.border_width = width;
			styleEdits.push((s) => {
				const old = Array.isArray(s.strokes) ? (asObj(s.strokes[0]) ?? {}) : {};
				const content = (asObj((old as Obj).content) ?? {}) as Obj;
				const solid = (asObj(content.solid) ?? {}) as Obj;
				s.strokes = [
					{
						...(old as Obj),
						width,
						mode: 0,
						content: {
							...content,
							solid: { ...solid, color: rgb ?? solid.color ?? [0, 0, 0] },
							render_type: "solid",
						},
					},
				];
			});
		}
	}
	if (o.background !== undefined) {
		if (o.background === NONE) {
			flags &= ~CHECK_BACKGROUND;
			patch.background_style = 0;
		} else {
			colorOrThrow(o.background, "--background");
			flags |= CHECK_BACKGROUND;
			patch.background_style = 1;
			patch.background_color = o.background.toLowerCase();
		}
	}
	if (o.backgroundAlpha !== undefined) {
		if (!(o.backgroundAlpha >= 0 && o.backgroundAlpha <= 1))
			throw new TextStyleError("--background-opacity must be 0 to 1");
		patch.background_alpha = o.backgroundAlpha;
	}
	if (o.shadow !== undefined) {
		if (o.shadow === NONE) {
			flags &= ~CHECK_SHADOW;
			patch.has_shadow = false;
		} else {
			colorOrThrow(o.shadow, "--shadow");
			flags |= CHECK_SHADOW;
			patch.has_shadow = true;
			patch.shadow_color = o.shadow.toLowerCase();
		}
	}
	if (o.letterSpacing !== undefined) patch.letter_spacing = o.letterSpacing;
	if (o.lineSpacing !== undefined) {
		if (!(o.lineSpacing >= 0 && o.lineSpacing <= 4))
			throw new TextStyleError("--line-spacing must be 0 to 4");
		patch.line_spacing = o.lineSpacing;
	}
	if (flags !== m.check_flag) patch.check_flag = flags;
	if (Object.keys(patch).length === 0 && styleEdits.length === 0)
		throw new TextStyleError("give at least one style flag");
	if (styleEdits.length > 0)
		patch.content = contentWith(m.content, (s) => {
			for (const e of styleEdits) e(s);
			return s;
		});
	return { ...m, ...patch };
}

/** The `texts` entry a 조각 of the draft shows (`segmentId`: its id in the draft), or undefined. */
export function textEntryOf(
	draft: DraftFolder,
	segmentId: string,
): Obj | undefined {
	const tl = jsonOf(draft, draft.timelinePath);
	if (!tl) return undefined;
	const info = asObj(toJs(tl.root));
	const tracks = Array.isArray(info?.tracks) ? info.tracks : [];
	const seg = tracks
		.flatMap((t) => {
			const segs = asObj(t)?.segments;
			return Array.isArray(segs) ? segs : [];
		})
		.map((x) => asObj(x))
		.find((x) => x?.id === segmentId);
	const lists = asObj(info?.materials);
	const texts = Array.isArray(lists?.texts) ? lists.texts : [];
	return texts
		.map((x) => asObj(x))
		.find((x) => x !== undefined && x.id === seg?.material_id);
}
