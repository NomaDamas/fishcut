// Font files for text layout (HarfBuzz in the planner) and drawing (FontFace in the renderer page). Both sides must
// use the same file for a (family, weight) request, or the glyphs land where the layout did not put them. So the
// weight is resolved once here (nearest registered weight of the family) and the page registers that file under
// the exact requested weight: Chromium then never runs its own CSS weight matching.
//
// Fonts come from folders of `<Family>-<Style>.(otf|ttf)` files: the project's `fonts/` first, then the repository
// fonts of the library (`packages/core/library/fonts/`, Pretendard, OFL). Online fonts land in the project's
// `fonts/` already unpacked to one of these (font-import.ts): HarfBuzz reads no WOFF.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { LIBRARY_FONTS } from "@fishcut/core/library";

export { LIBRARY_FONTS };

const STYLE_WEIGHTS: Record<string, number> = {
	thin: 100,
	hairline: 100,
	extralight: 200,
	ultralight: 200,
	light: 300,
	regular: 400,
	normal: 400,
	book: 400,
	medium: 500,
	semibold: 600,
	demibold: 600,
	bold: 700,
	extrabold: 800,
	ultrabold: 800,
	black: 900,
	heavy: 900,
};

export interface FontFile {
	family: string;
	weight: number;
	file: string;
}

/** Every `<Family>-<Style>` font file in the folders; earlier folders win for the same family and weight. */
export function scanFonts(dirs: readonly string[]): FontFile[] {
	const out: FontFile[] = [];
	const seen = new Set<string>();
	for (const dir of dirs) {
		if (!existsSync(dir)) continue;
		for (const name of readdirSync(dir).sort()) {
			const m = /^(.+)-([A-Za-z]+)\.(otf|ttf)$/i.exec(name);
			if (!m) continue;
			const family = m[1] as string;
			const weight = STYLE_WEIGHTS[(m[2] as string).toLowerCase()];
			if (weight === undefined) continue;
			const key = `${family}#${weight}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({ family, weight, file: join(dir, name) });
		}
	}
	return out;
}

/** The registered file for a request: same family, nearest weight (ties go to the heavier one). */
export function pickFont(
	fonts: readonly FontFile[],
	family: string,
	weight: number,
): FontFile | undefined {
	let best: FontFile | undefined;
	for (const f of fonts) {
		if (f.family !== family) continue;
		const d = Math.abs(f.weight - weight);
		const bd = best ? Math.abs(best.weight - weight) : Number.POSITIVE_INFINITY;
		if (d < bd || (d === bd && best && f.weight > best.weight)) best = f;
	}
	return best;
}

/** Font folders for a project: its own `fonts/`, then the library. */
export function fontDirs(projectDir: string): string[] {
	return [join(projectDir, "fonts"), LIBRARY_FONTS];
}
