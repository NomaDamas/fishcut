// Web font containers to plain sfnt (TrueType or OpenType CFF). HarfBuzz in the planner reads only sfnt: given WOFF
// or WOFF2 bytes it finds no tables and lays every glyph out at zero width with no ascent, so a downloaded font is
// unpacked once when it lands in a project's `fonts/` (font-import.ts) and the planner and the page then read the
// same plain file. WOFF 1.0 is zlib per table (node:zlib); WOFF2 is Brotli plus the glyf/loca and hmtx transforms,
// unpacked by google/woff2 compiled to WebAssembly (`woff2-encoder`, MIT).
import { inflateSync } from "node:zlib";
import decompressWoff2 from "woff2-encoder/decompress";

export type SfntExtension = "ttf" | "otf";

/** One unpacked WOFF table at most (the import refuses a font file over 20 MB, font-import.ts). */
const MAX_TABLE_BYTES = 64 * 1024 * 1024;

const tag = (b: Uint8Array, at = 0) =>
	String.fromCharCode(
		b[at] ?? 0,
		b[at + 1] ?? 0,
		b[at + 2] ?? 0,
		b[at + 3] ?? 0,
	);

/** The container of font bytes from their first four bytes, or undefined when they are not a font. */
export function fontContainer(
	bytes: Uint8Array,
): "woff2" | "woff" | SfntExtension | undefined {
	if (bytes.length < 12) return undefined;
	const t = tag(bytes);
	if (t === "wOF2") return "woff2";
	if (t === "wOFF") return "woff";
	if (t === "OTTO") return "otf";
	if (t === "\u0000\u0001\u0000\u0000" || t === "true") return "ttf";
	return undefined;
}

/** WOFF 1.0 (W3C): a 44-byte header, 20-byte table entries, each table zlib-compressed unless it got no smaller. */
export function woffToSfnt(bytes: Uint8Array): Uint8Array {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.length < 44 || tag(bytes) !== "wOFF")
		throw new Error("not a WOFF file");
	const flavor = view.getUint32(4);
	const numTables = view.getUint16(12);
	if (numTables === 0 || 44 + numTables * 20 > bytes.length)
		throw new Error("WOFF table directory is out of bounds");
	const tables: { tag: number; checksum: number; data: Uint8Array }[] = [];
	for (let i = 0; i < numTables; i++) {
		const at = 44 + i * 20;
		const offset = view.getUint32(at + 4);
		const compLength = view.getUint32(at + 8);
		const origLength = view.getUint32(at + 12);
		if (offset + compLength > bytes.length)
			throw new Error("WOFF table data is out of bounds");
		const stored = bytes.subarray(offset, offset + compLength);
		const data =
			compLength < origLength
				? new Uint8Array(
						inflateSync(stored, {
							maxOutputLength: Math.min(origLength, MAX_TABLE_BYTES),
						}),
					)
				: stored;
		if (data.length !== origLength)
			throw new Error("WOFF table has the wrong unpacked length");
		tables.push({
			tag: view.getUint32(at),
			checksum: view.getUint32(at + 16),
			data,
		});
	}
	// the sfnt directory is sorted by tag; WOFF keeps that order, but sort in case a writer did not
	tables.sort((a, b) => a.tag - b.tag);
	const pad = (n: number) => (n + 3) & ~3;
	const headerLength = 12 + numTables * 16;
	const total = tables.reduce((n, t) => n + pad(t.data.length), headerLength);
	const out = new Uint8Array(total);
	const w = new DataView(out.buffer);
	const entrySelector = Math.floor(Math.log2(numTables));
	const searchRange = 2 ** entrySelector * 16;
	w.setUint32(0, flavor);
	w.setUint16(4, numTables);
	w.setUint16(6, searchRange);
	w.setUint16(8, entrySelector);
	w.setUint16(10, numTables * 16 - searchRange);
	let offset = headerLength;
	tables.forEach((t, i) => {
		const at = 12 + i * 16;
		w.setUint32(at, t.tag);
		w.setUint32(at + 4, t.checksum);
		w.setUint32(at + 8, offset);
		w.setUint32(at + 12, t.data.length);
		out.set(t.data, offset);
		offset += pad(t.data.length);
	});
	return out;
}

/** Plain sfnt bytes and their file extension for TTF, OTF, WOFF or WOFF2 bytes; throws for anything else. */
export async function toSfnt(
	bytes: Uint8Array,
): Promise<{ data: Uint8Array; extension: SfntExtension }> {
	const container = fontContainer(bytes);
	if (container === undefined)
		throw new Error("downloaded file is not a supported font");
	const data =
		container === "woff2"
			? await decompressWoff2(bytes)
			: container === "woff"
				? woffToSfnt(bytes)
				: bytes;
	const extension = fontContainer(data);
	if (extension !== "ttf" && extension !== "otf")
		throw new Error(
			`${container} file did not unpack to a TrueType or OpenType font`,
		);
	return { data, extension };
}

/** The OS/2 usWeightClass of sfnt bytes (100..900 for well-formed fonts), or undefined without an OS/2 table. */
export function weightClass(sfnt: Uint8Array): number | undefined {
	const view = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
	if (sfnt.length < 12) return undefined;
	const numTables = view.getUint16(4);
	for (let i = 0; i < numTables; i++) {
		const at = 12 + i * 16;
		if (at + 16 > sfnt.length) return undefined;
		if (tag(sfnt, at) !== "OS/2") continue;
		const offset = view.getUint32(at + 8);
		return offset + 6 <= sfnt.length ? view.getUint16(offset + 4) : undefined;
	}
	return undefined;
}
