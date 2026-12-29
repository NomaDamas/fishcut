import { expect, test } from "bun:test";
import { pixelParityMetrics } from "./pixel-parity.ts";

test("pixel parity reports exact equality", () => {
	expect(pixelParityMetrics([0, 1, 2, 255], [0, 1, 2, 255])).toEqual({
		equal: true,
		psnr_db: 100,
		mean_abs: 0,
		max_abs: 0,
	});
});

test("pixel parity reports bounded error metrics", () => {
	const result = pixelParityMetrics([0, 0, 0, 255], [0, 0, 4, 255]);
	expect(result.equal).toBe(false);
	expect(result.mean_abs).toBe(1);
	expect(result.max_abs).toBe(4);
	expect(result.psnr_db).toBeGreaterThan(0);
});

test("pixel parity refuses different buffer lengths", () => {
	expect(pixelParityMetrics([0], [0, 1])).toMatchObject({
		equal: false,
		psnr_db: 0,
		mean_abs: Number.POSITIVE_INFINITY,
	});
});
