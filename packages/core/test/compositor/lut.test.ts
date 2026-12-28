// Colour lookup tables (compositor/lut.ts): the three file readers and the one apply function, on tables generated here
// (no CapCut file is read or copied). Preview and export both call adjustPixels, so these checks hold for both.
import { describe, expect, test } from "bun:test";
import {
	adjustPixels,
	applyLut,
	lutFromSquare,
	parseCube,
	parseVf,
} from "../../compositor/index.ts";

const px = (rgb: number[]) => ({
	data: Uint8ClampedArray.from(rgb.flatMap((v) => [v, v, v, 255])),
	width: rgb.length,
	height: 1,
});
const cubeText = (
	n: number,
	f: (r: number, g: number, b: number) => number[],
) =>
	[
		"TITLE fake",
		`LUT_3D_SIZE ${n}`,
		...Array.from({ length: n ** 3 }, (_, i) => {
			const r = i % n;
			const g = Math.floor(i / n) % n;
			const b = Math.floor(i / (n * n));
			return f(r / (n - 1), g / (n - 1), b / (n - 1)).join(" ");
		}),
	].join("\n");

describe("applyLut", () => {
	test("an identity .cube leaves the pixels alone; an inverting one inverts them, trilinear between its corners", () => {
		const grays = [0, 1, 37, 128, 200, 254, 255];
		const same = px(grays);
		applyLut(same, parseCube(cubeText(5, (r, g, b) => [r, g, b])), 1);
		expect([...same.data].filter((_, i) => i % 4 === 0)).toEqual(grays);
		// a 2-point table is the straight line between its corners: the inverse is exact for every value
		const inv = px(grays);
		applyLut(
			inv,
			parseCube(cubeText(2, (r, g, b) => [1 - r, 1 - g, 1 - b])),
			1,
		);
		for (const [i, v] of grays.entries())
			expect(
				Math.abs((inv.data[i * 4] as number) - (255 - v)),
			).toBeLessThanOrEqual(1);
	});

	test("intensity mixes the table with the original, 0 changes nothing; alpha and transparent pixels are kept", () => {
		const table = parseCube(cubeText(2, (r, g, b) => [1 - r, 1 - g, 1 - b]));
		const half = px([0, 100]);
		applyLut(half, table, 0.5);
		expect(half.data[0]).toBe(128); // halfway between 0 and 255
		expect(Math.abs((half.data[4] as number) - 127.5)).toBeLessThanOrEqual(30);
		const none = px([10, 90]);
		applyLut(none, table, 0);
		expect([none.data[0], none.data[4]]).toEqual([10, 90]);
		const clear = {
			data: Uint8ClampedArray.from([5, 5, 5, 0]),
			width: 1,
			height: 1,
		};
		applyLut(clear, table, 1);
		expect([...clear.data]).toEqual([5, 5, 5, 0]);
		expect(half.data[3]).toBe(255);
	});

	test("a 512 x 512 lookup picture reads red along x, green down y, blue by tile; an identity picture is the identity", () => {
		const rgba = new Uint8ClampedArray(512 * 512 * 4);
		for (let b = 0; b < 64; b++)
			for (let g = 0; g < 64; g++)
				for (let r = 0; r < 64; r++) {
					const p = ((Math.floor(b / 8) * 64 + g) * 512 + (b % 8) * 64 + r) * 4;
					rgba.set([(r * 255) / 63, (g * 255) / 63, (b * 255) / 63, 255], p);
				}
		const table = lutFromSquare(rgba, 512, 512);
		expect(table.size).toBe(64);
		const at = (r: number, g: number, b: number) =>
			[
				...table.data.slice(
					((b * 64 + g) * 64 + r) * 3,
					((b * 64 + g) * 64 + r) * 3 + 3,
				),
			].map((v) => Math.round(v * 255));
		expect(at(63, 0, 0)).toEqual([255, 0, 0]);
		expect(at(0, 63, 0)).toEqual([0, 255, 0]);
		expect(at(0, 0, 1)).toEqual([0, 0, 4]);
		const probe = px([0, 77, 255]);
		applyLut(probe, table, 1);
		expect(
			[...probe.data].filter((_, i) => i % 4 === 0).map((v) => Math.round(v)),
		).toEqual([0, 77, 255]);
		expect(() => lutFromSquare(new Uint8Array(16), 2, 2)).toThrow(/512 x 512/);
	});

	test("a .vf volume reads little-endian sizes and float colours, and is sampled at texel centres like a GPU 3D texture", () => {
		const n = 2;
		const bytes = new Uint8Array(10 + n ** 3 * 12);
		bytes.set([0x56, 0x46, 0x5f, 0x56, n, 0, n, 0, n, 0]);
		const dv = new DataView(bytes.buffer);
		for (let i = 0; i < n ** 3; i++) {
			const r = i % n;
			const g = Math.floor(i / n) % n;
			const b = Math.floor(i / (n * n));
			for (const [c, v] of [r, g, b].entries())
				dv.setFloat32(10 + (i * 3 + c) * 4, v, true);
		}
		const table = parseVf(bytes);
		expect(table).toMatchObject({ size: 2, edge: "center" });
		// centre sampling: value 0.5 lands exactly between the two colours; 0 and 1 stay at the first and last
		const p = px([0, 128, 255]);
		applyLut(p, table, 1);
		expect([p.data[0], p.data[4], p.data[8]]).toEqual([0, 128, 255]);
		const q = px([64]);
		applyLut(q, table, 1);
		expect(q.data[0]).toBe(Math.round(((64 / 255) * 2 - 0.5) * 255)); // 0.0098 -> 3
		expect(() => parseVf(new Uint8Array(12))).toThrow(/no VF_V header/);
	});

	test("bad .cube files are refused with the reason", () => {
		expect(() => parseCube("LUT_1D_SIZE 4\n0 0 0")).toThrow(/1D/);
		expect(() => parseCube("LUT_3D_SIZE 2\n0 0 0")).toThrow(/needs 8/);
		expect(() => parseCube("# nothing")).toThrow(/no LUT_3D_SIZE/);
	});

	test("adjustPixels applies the lookup before the adjustments, and a plan with a lookup but no luts function throws", () => {
		const table = parseCube(cubeText(2, (r, g, b) => [1 - r, 1 - g, 1 - b]));
		const a = px([100]);
		adjustPixels(a, { lut: { path: "a.cube", intensity: 1 } }, (p) =>
			p === "a.cube" ? table : undefined,
		);
		expect(Math.abs((a.data[0] as number) - 155)).toBeLessThanOrEqual(1);
		const missing = px([100]);
		adjustPixels(
			missing,
			{ lut: { path: "gone.cube", intensity: 1 } },
			() => undefined,
		);
		expect(missing.data[0]).toBe(100); // a table the host could not find leaves the picture as it is
		expect(() =>
			adjustPixels(px([1]), { lut: { path: "a.cube", intensity: 1 } }),
		).toThrow(/no luts function/);
	});
});

test("cube domain scales and clamps input coordinates before lookup", () => {
	const cube = cubeText(2, (r, g, b) => [1 - r, 1 - g, 1 - b]);
	const p = px([0, 128, 255]);
	applyLut(p, parseCube("DOMAIN_MIN 0.25 0 0\nDOMAIN_MAX 1 1 0.5\n" + cube), 1);
	expect([...p.data]).toEqual([
		255, 255, 255, 255, 169, 127, 0, 255, 0, 0, 0, 255,
	]);
	for (const header of [
		"DOMAIN_MIN 1 0 0",
		"DOMAIN_MAX NaN 1 1",
		"DOMAIN_MIN 0 0",
		"LUT_3D_SIZE 2",
	])
		expect(() => parseCube(header + "\n" + cube)).toThrow();
});
