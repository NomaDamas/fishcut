// Colour lookup tables (CapCut 필터 and LUT, goal capcut-render row 29): the table types, the readers of the three file
// forms CapCut keeps in its local files, and the one function that applies a table to pixels. Preview and export both
// call `applyLut` from draw.ts, so a frame looks the same in both. Browser-safe: no `node:` import; the files are read
// by the host (the export page, the preview) and handed to `lutFromFile`.
import type { PixelData } from "./canvas.ts";

/**
 * A 3D table of `size`^3 colours, each three numbers 0..1. `data[((b * size + g) * size + r) * 3 + c]` is channel c of
 * the colour that input (r, g, b) becomes (red runs fastest, like a .cube file).
 */
export interface Lut3D {
	readonly size: number;
	/** Per-channel input coordinates for 8-bit codes. */
	readonly domain?: readonly Float64Array[];
	readonly data: Float32Array;
	/**
	 * How an input value 0..1 finds its place between the table colours: `corner` puts 0 on the first colour and 1 on the
	 * last (a .cube file, a lookup picture), `center` is a GPU 3D texture read with linear filtering (a .vf
	 * volume): the colours sit at (i + 0.5) / size.
	 */
	readonly edge?: "corner" | "center";
}

export const MAX_CUBE_BYTES = 24 * 1024 * 1024;
const MAX_SIZE = 129;

function checkSize(size: number, what: string): void {
	if (!Number.isInteger(size) || size < 2 || size > MAX_SIZE)
		throw new Error(
			`${what}: size ${size} is not a usable LUT size (2..${MAX_SIZE})`,
		);
}

/** A 3D `.cube` file (Adobe/Resolve text form). A custom domain maps input codes to table coordinates. */
export function parseCube(text: string): Lut3D {
	let size = 0;
	let lo = [0, 0, 0];
	let hi = [1, 1, 1];
	let values: number[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.split("#", 1)[0]?.trim() ?? "";
		if (line === "" || line.startsWith("TITLE")) continue;
		const [key, ...rest] = line.split(/\s+/);
		if (key === "LUT_1D_SIZE") throw new Error("a 1D .cube is not supported");
		if (key === "LUT_3D_SIZE") {
			if (size || rest.length !== 1)
				throw new Error(".cube: invalid or duplicate LUT_3D_SIZE");
			size = Number(rest[0]);
			checkSize(size, ".cube");
			values = new Array<number>(size * size * size * 3);
			values.length = 0;
		} else if (key === "DOMAIN_MIN") lo = rest.map(Number);
		else if (key === "DOMAIN_MAX") hi = rest.map(Number);
		else if (/^[-+0-9.]/.test(line)) {
			const v = line.split(/\s+/).map(Number);
			if (v.length !== 3 || v.some((x) => !Number.isFinite(x)))
				throw new Error(`.cube: bad line "${line.slice(0, 40)}"`);
			if (
				!size ||
				values.length >= size ** 3 * 3 ||
				v.some((x) => !Number.isFinite(Math.fround(x)))
			)
				throw new Error(".cube: invalid or excess colours");
			values.push(...v);
		} else throw new Error(".cube: unsupported directive");
	}
	if (size === 0) throw new Error(".cube: no LUT_3D_SIZE");
	if (values.length !== size * size * size * 3)
		throw new Error(
			`.cube: ${values.length / 3} colours, LUT_3D_SIZE ${size} needs ${size ** 3}`,
		);
	if (lo.length !== 3 || hi.length !== 3)
		throw new Error(".cube: expected three domain bounds");
	const domain = lo.map((min, i) => {
		const max = hi[i] as number;
		if (!(max > min) || !Number.isFinite(max - min))
			throw new Error(".cube: invalid domain");
		return Float64Array.from(
			{ length: 256 },
			(_, code) =>
				Math.min(1, Math.max(0, (code / 255 - min) / (max - min))) * (size - 1),
		);
	});
	return { size, data: Float32Array.from(values), domain };
}

/**
 * A lookup picture in CapCut's form: 8 x 8 tiles of 64 x 64 pixels (512 x 512). Red runs along x inside a tile, green down y, blue is the tile number counted along the
 * rows (checked against the identity picture CapCut's Lumi filters hold: tile 1 is blue 4/255).
 */
export function lutFromSquare(
	rgba: Uint8ClampedArray | Uint8Array,
	width: number,
	height: number,
): Lut3D {
	if (width !== 512 || height !== 512)
		throw new Error(`a lookup picture is 512 x 512, got ${width} x ${height}`);
	const size = 64;
	const data = new Float32Array(size * size * size * 3);
	for (let b = 0; b < size; b++) {
		const tx = (b % 8) * 64;
		const ty = Math.floor(b / 8) * 64;
		for (let g = 0; g < size; g++)
			for (let r = 0; r < size; r++) {
				const p = ((ty + g) * width + tx + r) * 4;
				const o = ((b * size + g) * size + r) * 3;
				data[o] = (rgba[p] as number) / 255;
				data[o + 1] = (rgba[p + 1] as number) / 255;
				data[o + 2] = (rgba[p + 2] as number) / 255;
			}
	}
	return { size, data };
}

/** A `.vf` volume as CapCut's effect bundles hold it: "VF_V", three little-endian uint16 sizes, then float32 RGB. */
export function parseVf(bytes: Uint8Array): Lut3D {
	const magic = String.fromCharCode(...bytes.subarray(0, 4));
	if (magic !== "VF_V") throw new Error(".vf: no VF_V header");
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const [x, y, z] = [
		dv.getUint16(4, true),
		dv.getUint16(6, true),
		dv.getUint16(8, true),
	];
	if (x !== y || y !== z) throw new Error(`.vf: ${x}x${y}x${z} is not a cube`);
	checkSize(x, ".vf");
	const count = x * x * x * 3;
	if (bytes.byteLength < 10 + count * 4)
		throw new Error(`.vf: ${bytes.byteLength} bytes, ${10 + count * 4} needed`);
	const data = new Float32Array(count);
	for (let i = 0; i < count; i++) data[i] = dv.getFloat32(10 + i * 4, true);
	return { size: x, data, edge: "center" };
}

export type LutFileKind = "cube" | "png" | "vf";

/**
 * What a file is, by its first bytes: a PNG signature, a `VF_V` header, else a `.cube` text. A CapCut filter's path in
 * a document is an effect folder with no extension (the daemon finds the file in it), so a name cannot tell the kind.
 */
export function lutBytesKind(bytes: Uint8Array): LutFileKind {
	const head = String.fromCharCode(...bytes.subarray(0, 4));
	if (head === "VF_V") return "vf";
	if (head === "\x89PNG") return "png";
	return "cube";
}

/**
 * Applies the table to 8-bit RGBA in place, with trilinear interpolation between the eight nearest table colours,
 * mixed with the original by `intensity` (0..1). Alpha is kept; transparent pixels are left alone.
 */
export function applyLut(px: PixelData, lut: Lut3D, intensity: number): void {
	const k = Math.min(1, Math.max(0, intensity));
	if (k === 0) return;
	const n = lut.size;
	const last = n - 1;
	const t = lut.data;
	const d = px.data;
	const s = n;
	const s2 = n * n;
	const center = lut.edge === "center";
	const half = last - 1;
	for (let i = 0; i < d.length; i += 4) {
		if (d[i + 3] === 0) continue;
		const rv = (d[i] as number) / 255;
		const gv = (d[i + 1] as number) / 255;
		const bv = (d[i + 2] as number) / 255;
		const r = center
			? Math.min(last, Math.max(0, rv * n - 0.5))
			: (lut.domain?.[0]?.[d[i] as number] ?? rv * last);
		const g = center
			? Math.min(last, Math.max(0, gv * n - 0.5))
			: (lut.domain?.[1]?.[d[i + 1] as number] ?? gv * last);
		const b = center
			? Math.min(last, Math.max(0, bv * n - 0.5))
			: (lut.domain?.[2]?.[d[i + 2] as number] ?? bv * last);
		const r0 = Math.min(half, Math.floor(r));
		const g0 = Math.min(half, Math.floor(g));
		const b0 = Math.min(half, Math.floor(b));
		const fr = r - r0;
		const fg = g - g0;
		const fb = b - b0;
		const ir = 1 - fr;
		const ig = 1 - fg;
		const ib = 1 - fb;
		const base = (b0 * s2 + g0 * s + r0) * 3;
		// the eight corners of the cell, each as an offset into the table (r, g, b step of 0 or 1)
		const o100 = base + 3;
		const o010 = base + s * 3;
		const o110 = o010 + 3;
		const o001 = base + s2 * 3;
		const o101 = o001 + 3;
		const o011 = o001 + s * 3;
		const o111 = o011 + 3;
		// the same operations in the same order as the per-channel closure this replaced: the same bytes come out
		for (let c = 0; c < 3; c++) {
			const c00 = (t[base + c] as number) * ir + (t[o100 + c] as number) * fr;
			const c10 = (t[o010 + c] as number) * ir + (t[o110 + c] as number) * fr;
			const c01 = (t[o001 + c] as number) * ir + (t[o101 + c] as number) * fr;
			const c11 = (t[o011 + c] as number) * ir + (t[o111 + c] as number) * fr;
			const v = (c00 * ig + c10 * fg) * ib + (c01 * ig + c11 * fg) * fb;
			const src = d[i + c] as number;
			d[i + c] = src + (v * 255 - src) * k;
		}
	}
}

/** The browser pieces `decodeLut` uses for a lookup picture (no DOM types in core). */
interface PictureDecoder {
	createImageBitmap(
		blob: unknown,
		options: { premultiplyAlpha: "none"; colorSpaceConversion: "none" },
	): Promise<{ width: number; height: number }>;
	OffscreenCanvas: new (
		w: number,
		h: number,
	) => {
		getContext(type: "2d"): {
			drawImage(image: unknown, x: number, y: number): void;
			getImageData(
				x: number,
				y: number,
				w: number,
				h: number,
			): { data: Uint8ClampedArray };
		};
	};
	Blob: new (parts: unknown[], options: { type: string }) => unknown;
}

/**
 * A table from the bytes of a file the host read (`name` says which of the three forms it is). A lookup picture is
 * decoded with the browser's own decoder with no colour conversion, so the table holds the file's numbers.
 */
export async function decodeLut(
	name: string,
	bytes: Uint8Array,
): Promise<Lut3D> {
	// the bytes decide (the name of a document path may be a folder); the name only words the error
	const kind = lutBytesKind(bytes);
	if (kind === "cube") return parseCube(new TextDecoder().decode(bytes));
	if (kind === "vf") return parseVf(bytes);
	if (kind === "png") {
		const g = globalThis as unknown as Partial<PictureDecoder>;
		if (!g.createImageBitmap || !g.OffscreenCanvas || !g.Blob)
			throw new Error("a lookup picture needs a browser to decode it");
		const bitmap = await g.createImageBitmap(
			new g.Blob([bytes], { type: "image/png" }),
			{ premultiplyAlpha: "none", colorSpaceConversion: "none" },
		);
		const ctx = new g.OffscreenCanvas(bitmap.width, bitmap.height).getContext(
			"2d",
		);
		ctx.drawImage(bitmap, 0, 0);
		return lutFromSquare(
			ctx.getImageData(0, 0, bitmap.width, bitmap.height).data,
			bitmap.width,
			bitmap.height,
		);
	}
	throw new Error(`${name} is not a .cube, .png or .vf lookup file`);
}

/** The outcome of reading one lookup: the table, or why it is drawn without (never a thrown error). */
export type LutLoad =
	| { readonly lut: Lut3D }
	| { readonly missing: string; readonly reason: string };

/**
 * The one policy for a lookup the host cannot give or cannot decode, shared by the preview and the export page: the
 * 조각 is drawn without the filter and the path is reported as missing, so a bad table never fails the whole render.
 * `read` returns the file's bytes, or undefined when the host has no such file.
 */
export async function loadLut(
	path: string,
	read: () => Promise<Uint8Array | undefined>,
): Promise<LutLoad> {
	try {
		const bytes = await read();
		if (!bytes) return { missing: path, reason: "no such lookup file" };
		return { lut: await decodeLut(path, bytes) };
	} catch (error) {
		return {
			missing: path,
			reason: error instanceof Error ? error.message : String(error),
		};
	}
}

/**
 * The lookup paths the 조각 of a document name (`props.lut`), each once: what an export host resolves before drawing.
 * The inner timelines of 복합 조각 assets count too, since the plan draws their 조각 like the document's own.
 */
export function documentLutPaths(doc: {
	readonly tracks: readonly LutTrack[];
	readonly assets?: readonly {
		readonly timeline?: { readonly tracks: readonly LutTrack[] };
	}[];
}): string[] {
	const paths = new Set<string>();
	const tracks = [
		...doc.tracks,
		...(doc.assets ?? []).flatMap((a) => a.timeline?.tracks ?? []),
	];
	for (const t of tracks)
		for (const s of t.segments) {
			const p = s.props.lut;
			if (typeof p === "string" && p !== "") paths.add(p);
		}
	return [...paths];
}

interface LutTrack {
	readonly segments: readonly {
		readonly props: { readonly [k: string]: unknown };
	}[];
}
