import { describe, expect, test } from "bun:test";
import { hslBandWeight, hslPixel } from "../../compositor/hsl.ts";

const RED = [315, 330, 5, 20] as const;
const near = (a: number, b: number, d = 1e-3) => Math.abs(a - b) <= d;

describe("hsl band weight", () => {
	test("is 1 inside the band (also across 0 degrees), fades at the edges, 0 outside", () => {
		expect(hslBandWeight(0, RED)).toBe(1);
		expect(hslBandWeight(340, RED)).toBe(1);
		expect(hslBandWeight(5, RED)).toBe(1);
		expect(near(hslBandWeight(322.5, RED), 0.5)).toBe(true);
		expect(near(hslBandWeight(12.5, RED), 0.5)).toBe(true);
		expect(hslBandWeight(120, RED)).toBe(0);
		expect(hslBandWeight(20.5, RED)).toBe(0);
	});
});

describe("hsl pixel", () => {
	const none = { color: 1, hue: 0, saturation: 0, lightness: 0 };
	test("a zero adjustment and a colour outside the band leave the pixel", () => {
		hslPixel([0.8, 0.2, 0.2], none).forEach((c, i) => {
			expect(near(c, [0.8, 0.2, 0.2][i] as number, 1e-9)).toBe(true);
		});
		const green: [number, number, number] = [0.2, 0.8, 0.2];
		expect(hslPixel(green, { ...none, hue: 1, saturation: 1 })).toEqual(green);
	});
	test("grey has no hue and does not change", () => {
		const out = hslPixel([0.5, 0.5, 0.5], { ...none, saturation: 1 });
		expect(out).toEqual([0.5, 0.5, 0.5]);
	});
	test("saturation down moves a red toward grey, up makes it stronger", () => {
		const base: [number, number, number] = [0.8, 0.3, 0.3];
		const down = hslPixel(base, { ...none, saturation: -1 });
		const up = hslPixel(base, { ...none, saturation: 0.6 });
		expect(down[0] - down[1]).toBeLessThan(base[0] - base[1]);
		expect(up[0] - up[1]).toBeGreaterThan(base[0] - base[1]);
	});
	test("lightness down darkens, up brightens the band's colour", () => {
		const base: [number, number, number] = [0.8, 0.3, 0.3];
		const dark = hslPixel(base, { ...none, lightness: -1 });
		const bright = hslPixel(base, { ...none, lightness: 1 });
		expect(dark[0] + dark[1] + dark[2]).toBeLessThan(
			base[0] + base[1] + base[2],
		);
		expect(bright[0] + bright[1] + bright[2]).toBeGreaterThan(
			base[0] + base[1] + base[2],
		);
	});
	test("hue moves a red toward orange (green channel grows) and stays in range", () => {
		const out = hslPixel([0.9, 0.1, 0.1], { ...none, hue: 1 });
		expect(out[1]).toBeGreaterThan(0.1);
		for (const c of out) expect(c >= 0 && c <= 1).toBe(true);
	});
});
