// What the text mapping needs to know about a font file (goal capcut-render row 10): the family name, the weight class,
// the vertical metrics. A plain reader of the sfnt tables (TrueType and OpenType CFF); a font collection, a WOFF or a
// file that is not a font gives undefined. Pure bytes in, no file access, so the importer decides where fonts may be
// read from.

export interface FontFacts {
	/** Family name (typographic family when the font has one). */
	readonly family: string;
	/** `usWeightClass` of the OS/2 table, 100-900 (400 when the font has no OS/2). */
	readonly weight: number;
	/** The OS/2 italic bit. */
	readonly italic: boolean;
	readonly unitsPerEm: number;
	/** `hhea` ascent, descent (positive) and line gap, in em. Their sum is the font's natural line height. */
	readonly ascent: number;
	readonly descent: number;
	readonly lineGap: number;
	/** `ttf` for TrueType outlines, `otf` for CFF. */
	readonly extension: "ttf" | "otf";
	/** Whether the font has a glyph for a code point (its `cmap`); space and line breaks count as covered. */
	readonly covers: (codePoint: number) => boolean;
}

/** `cmap` subtable lookup of subtable types 4 (BMP) and 12 (full range); other types say no. */
function cmapCovers(
	v: DataView,
	base: number,
	len: number,
): (cp: number) => boolean {
	const end = base + len;
	const subtables: { fmt: number; at: number }[] = [];
	if (len >= 4 && base + 4 <= v.byteLength) {
		const n = v.getUint16(base + 2);
		for (let i = 0; i < n; i++) {
			const rec = base + 4 + i * 8;
			if (rec + 8 > end) break;
			const platform = v.getUint16(rec);
			const encoding = v.getUint16(rec + 2);
			const at = base + v.getUint32(rec + 4);
			if (at + 4 > v.byteLength) continue;
			const unicode =
				platform === 0 ||
				(platform === 3 && (encoding === 1 || encoding === 10));
			if (unicode) subtables.push({ fmt: v.getUint16(at), at });
		}
	}
	const has = (fmt: number, at: number, cp: number): boolean => {
		if (fmt === 4) {
			if (cp > 0xffff) return false;
			const segX2 = v.getUint16(at + 6);
			const endCodes = at + 14;
			const startCodes = endCodes + segX2 + 2;
			const deltas = startCodes + segX2;
			const rangeOffsets = deltas + segX2;
			for (let i = 0; i < segX2; i += 2) {
				if (rangeOffsets + i + 2 > v.byteLength) return false;
				if (cp > v.getUint16(endCodes + i)) continue;
				if (cp < v.getUint16(startCodes + i)) return false;
				const ro = v.getUint16(rangeOffsets + i);
				if (ro === 0) return ((cp + v.getUint16(deltas + i)) & 0xffff) !== 0;
				const g =
					rangeOffsets + i + ro + 2 * (cp - v.getUint16(startCodes + i));
				return g + 2 <= v.byteLength && v.getUint16(g) !== 0;
			}
			return false;
		}
		if (fmt === 12) {
			const groups = v.getUint32(at + 12);
			for (let i = 0; i < groups; i++) {
				const g = at + 16 + i * 12;
				if (g + 12 > v.byteLength) return false;
				if (cp < v.getUint32(g)) return false;
				if (cp <= v.getUint32(g + 4))
					return v.getUint32(g + 8) + (cp - v.getUint32(g)) !== 0;
			}
			return false;
		}
		return false;
	};
	return (cp) => {
		if (cp === 0x20 || cp === 0x0a || cp === 0x0d || cp === 0x09 || cp === 0xa0)
			return true;
		return subtables.some((t) => has(t.fmt, t.at, cp));
	};
}

const u16 = (v: DataView, at: number) => v.getUint16(at);
const i16 = (v: DataView, at: number) => v.getInt16(at);

function tag(b: Uint8Array, at: number): string {
	return String.fromCharCode(
		b[at] ?? 0,
		b[at + 1] ?? 0,
		b[at + 2] ?? 0,
		b[at + 3] ?? 0,
	);
}

function decodeName(
	b: Uint8Array,
	at: number,
	len: number,
	platform: number,
): string {
	const bytes = b.subarray(at, at + len);
	if (platform === 1) return String.fromCharCode(...bytes);
	if (platform !== 0 && platform !== 3) return "";
	let s = "";
	for (let i = 0; i + 1 < bytes.length; i += 2)
		s += String.fromCharCode(
			((bytes[i] as number) << 8) | (bytes[i + 1] as number),
		);
	return s;
}

/** The facts of a plain sfnt font file, or undefined when `bytes` is not one. */
export function readFontFacts(bytes: Uint8Array): FontFacts | undefined {
	if (bytes.length < 12) return undefined;
	const sig = tag(bytes, 0);
	const cff = sig === "OTTO";
	if (!(cff || sig === "\u0000\u0001\u0000\u0000" || sig === "true"))
		return undefined;
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const count = u16(v, 4);
	const tables = new Map<string, { at: number; len: number }>();
	for (let i = 0; i < count; i++) {
		const rec = 12 + i * 16;
		if (rec + 16 > bytes.length) return undefined;
		tables.set(tag(bytes, rec), {
			at: v.getUint32(rec + 8),
			len: v.getUint32(rec + 12),
		});
	}
	const inside = (t: { at: number; len: number } | undefined, min: number) =>
		t !== undefined && t.at + min <= bytes.length && t.len >= min
			? t
			: undefined;
	const head = inside(tables.get("head"), 20);
	const hhea = inside(tables.get("hhea"), 10);
	const name = inside(tables.get("name"), 6);
	if (!head || !hhea || !name) return undefined;
	const unitsPerEm = u16(v, head.at + 18);
	if (unitsPerEm < 16) return undefined;
	const names = new Map<number, string>();
	const count2 = u16(v, name.at + 2);
	const strings = name.at + u16(v, name.at + 4);
	for (let i = 0; i < count2; i++) {
		const rec = name.at + 6 + i * 12;
		if (rec + 12 > bytes.length) break;
		const platform = u16(v, rec);
		const id = u16(v, rec + 6);
		const len = u16(v, rec + 8);
		const off = u16(v, rec + 10);
		if (strings + off + len > bytes.length) continue;
		// prefer the Windows (3) string, then Mac (1)
		const s = decodeName(bytes, strings + off, len, platform);
		if (s === "") continue;
		if (!names.has(id) || platform === 3) names.set(id, s);
	}
	const family = names.get(16) ?? names.get(1);
	if (family === undefined || family === "") return undefined;
	const os2 = inside(tables.get("OS/2"), 64);
	const cmapAt = inside(tables.get("cmap"), 4);
	return {
		family,
		weight: os2 ? Math.min(900, Math.max(100, u16(v, os2.at + 4))) : 400,
		italic: os2 ? (u16(v, os2.at + 62) & 1) === 1 : false,
		unitsPerEm,
		ascent: i16(v, hhea.at + 4) / unitsPerEm,
		descent: -i16(v, hhea.at + 6) / unitsPerEm,
		lineGap: i16(v, hhea.at + 8) / unitsPerEm,
		extension: cff ? "otf" : "ttf",
		// its own copy of the table: the facts are kept after the file's bytes are gone (font-files.ts)
		covers: cmapAt
			? cmapCovers(
					new DataView(
						Uint8Array.from(bytes.subarray(cmapAt.at, cmapAt.at + cmapAt.len))
							.buffer,
					),
					0,
					cmapAt.len,
				)
			: (cp) => cp === 0x20 || cp === 0x0a,
	};
}

/** The style word a `<Family>-<Style>` font file name uses for a weight (apps/server/src/export/fonts.ts reads these). */
export function styleWordOf(weight: number): string {
	const w = Math.round(weight / 100) * 100;
	return (
		(
			{
				100: "Thin",
				200: "ExtraLight",
				300: "Light",
				400: "Regular",
				500: "Medium",
				600: "SemiBold",
				700: "Bold",
				800: "ExtraBold",
				900: "Black",
			} as { [w: number]: string }
		)[w] ?? "Regular"
	);
}

/** The family the project's `fonts/` folder and the text asset's `font_family` call a font: ASCII, no spaces. */
export function projectFontFamily(facts: FontFacts): string {
	const family = facts.family.replace(/[^A-Za-z0-9_]/g, "");
	return family === "" ? "Font" : family;
}

/** The file name the project's `fonts/` folder keeps a font under: `<Family>-<Style>.<ttf|otf>`. */
export function projectFontName(facts: FontFacts): string {
	return `${projectFontFamily(facts)}-${styleWordOf(facts.weight)}.${facts.extension}`;
}
