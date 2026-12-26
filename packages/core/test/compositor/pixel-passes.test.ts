// #1305: the per-pixel passes (colour lookup, sharpen, clarity) were rewritten for speed (a 1080x1920 frame took about
// 160 ms of CPU, 90% of a 4K clip's export time). The numbers must not change: every byte equals what the earlier
// code (copied here as the reference) gave.
import { describe, expect, test } from "bun:test";
import { adjustPixels, applyLut, type Lut3D } from "../../compositor/index.ts";

const rnd = (seed: number) => () => {
	seed = (seed * 1664525 + 1013904223) >>> 0;
	return seed / 2 ** 32;
};

function image(w: number, h: number, seed: number, alpha0 = false) {
	const r = rnd(seed);
	const data = new Uint8ClampedArray(w * h * 4);
	for (let i = 0; i < data.length; i += 4) {
		data[i] = r() * 256;
		data[i + 1] = r() * 256;
		data[i + 2] = r() * 256;
		data[i + 3] = alpha0 && r() < 0.2 ? 0 : 255;
	}
	return { width: w, height: h, data };
}

function table(n: number, edge: "corner" | "center", seed: number): Lut3D {
	const r = rnd(seed);
	const data = new Float32Array(n * n * n * 3);
	for (let i = 0; i < data.length; i++) data[i] = r();
	return { size: n, data, edge } as Lut3D;
}

/** applyLut as it was before the rewrite. */
function referenceLut(
	px: { data: Uint8ClampedArray },
	lut: Lut3D,
	intensity: number,
) {
	const k = Math.min(1, Math.max(0, intensity));
	if (k === 0) return;
	const n = lut.size;
	const last = n - 1;
	const t = lut.data;
	const d = px.data;
	const s = n;
	const s2 = n * n;
	const place =
		lut.edge === "center"
			? (v: number) => Math.min(last, Math.max(0, v * n - 0.5))
			: (v: number) => v * last;
	for (let i = 0; i < d.length; i += 4) {
		if (d[i + 3] === 0) continue;
		const r = place((d[i] as number) / 255);
		const g = place((d[i + 1] as number) / 255);
		const b = place((d[i + 2] as number) / 255);
		const r0 = Math.min(last - 1, Math.floor(r));
		const g0 = Math.min(last - 1, Math.floor(g));
		const b0 = Math.min(last - 1, Math.floor(b));
		const fr = r - r0;
		const fg = g - g0;
		const fb = b - b0;
		const base = (b0 * s2 + g0 * s + r0) * 3;
		for (let c = 0; c < 3; c++) {
			const at = (dr: number, dg: number, db: number) =>
				t[base + (db * s2 + dg * s + dr) * 3 + c] as number;
			const c00 = at(0, 0, 0) * (1 - fr) + at(1, 0, 0) * fr;
			const c10 = at(0, 1, 0) * (1 - fr) + at(1, 1, 0) * fr;
			const c01 = at(0, 0, 1) * (1 - fr) + at(1, 0, 1) * fr;
			const c11 = at(0, 1, 1) * (1 - fr) + at(1, 1, 1) * fr;
			const v =
				(c00 * (1 - fg) + c10 * fg) * (1 - fb) +
				(c01 * (1 - fg) + c11 * fg) * fb;
			const src = d[i + c] as number;
			d[i + c] = src + (v * 255 - src) * k;
		}
	}
}

function referenceBlur(src: Float32Array, w: number, h: number, r: number) {
	const tmp = new Float32Array(src.length);
	const out = new Float32Array(src.length);
	const n = 2 * r + 1;
	for (let y = 0; y < h; y++) {
		const row = y * w;
		let acc = 0;
		for (let x = -r; x <= r; x++)
			acc += src[row + Math.min(w - 1, Math.max(0, x))] as number;
		for (let x = 0; x < w; x++) {
			tmp[row + x] = acc / n;
			acc +=
				(src[row + Math.min(w - 1, x + r + 1)] as number) -
				(src[row + Math.max(0, x - r)] as number);
		}
	}
	for (let x = 0; x < w; x++) {
		let acc = 0;
		for (let y = -r; y <= r; y++)
			acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x] as number;
		for (let y = 0; y < h; y++) {
			out[y * w + x] = acc / n;
			acc +=
				(tmp[Math.min(h - 1, y + r + 1) * w + x] as number) -
				(tmp[Math.max(0, y - r) * w + x] as number);
		}
	}
	return out;
}

/** The sharpen and clarity step of adjustPixels as it was before the rewrite. */
function referenceDetail(
	px: { width: number; height: number; data: Uint8ClampedArray },
	sharpen: number,
	clarity: number,
) {
	const d = px.data;
	const { width: w, height: h } = px;
	for (let c = 0; c < 3; c++) {
		const plane = new Float32Array(w * h);
		for (let j = 0; j < w * h; j++) plane[j] = d[j * 4 + c] as number;
		const fine = sharpen ? referenceBlur(plane, w, h, 1) : undefined;
		const wide = clarity
			? referenceBlur(plane, w, h, Math.max(2, Math.round(Math.min(w, h) / 60)))
			: undefined;
		for (let j = 0; j < w * h; j++) {
			const v = plane[j] as number;
			let out = v;
			if (fine) out += 1.5 * sharpen * (v - (fine[j] as number));
			if (wide) {
				const m = v / 255;
				out += 0.8 * clarity * 4 * m * (1 - m) * (v - (wide[j] as number));
			}
			d[j * 4 + c] = out;
		}
	}
}

describe("the colour lookup", () => {
	test("gives the same bytes as before, for both edge rules, partial intensity and transparent pixels", () => {
		for (const [edge, n, intensity] of [
			["corner", 17, 1],
			["center", 33, 0.6],
			["corner", 2, 1],
		] as const) {
			const lut = table(n, edge, n);
			const a = image(61, 47, 3, true);
			const b = image(61, 47, 3, true);
			applyLut(a, lut, intensity);
			referenceLut(b, lut, intensity);
			expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
		}
	});
});

describe("sharpen and clarity", () => {
	test("give the same bytes as before (odd sizes, each alone and together)", () => {
		for (const [w, h] of [
			[61, 47],
			[8, 5],
			[130, 3],
		] as const)
			for (const [sharpen, clarity] of [
				[0.15, 0],
				[0, 0.1],
				[0.4, 0.7],
			] as const) {
				const a = image(w, h, w * h);
				const b = image(w, h, w * h);
				adjustPixels(a, { sharpen, clarity } as never);
				referenceDetail(b, sharpen, clarity);
				expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
			}
	});
});
