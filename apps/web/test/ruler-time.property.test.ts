import { expect, test } from "bun:test";
import { tickLabel } from "../src/widgets/timeline/lib/scale.ts";

// a7f216a72 (#1747): rounding at a minute boundary used to leave 60 in the seconds field; subsecond ticks after a minute lost their tenths.
test("ruler labels preserve tick precision and carry seconds into the next minute", () => {
	for (const minute of [1, 2, 10, 59, 60, 121]) {
		for (const resolution of [100_000, 1_000_000]) {
			for (const offset of [
				-750_000, -500_000, -50_001, -50_000, -1, 0, 50_000, 499_999, 500_000,
				750_000,
			]) {
				const us = minute * 60_000_000 + offset;
				const label = tickLabel(us, resolution);
				const rounded = Math.round(us / resolution) * resolution;
				const seconds = rounded / 1_000_000;
				if (seconds < 60 && resolution < 1_000_000) {
					expect(label).toBe(`${seconds.toFixed(1)}s`);
					continue;
				}
				const match = /^(\d+):(\d{2})(\.\d)?$/.exec(label);
				if (!match) throw new Error(`invalid ruler label ${label}`);
				expect(Number(match[2])).toBeLessThan(60);
				expect(match[3] !== undefined).toBe(resolution === 100_000);
				const decoded =
					Number(match[1]) * 60 + Number(match[2]) + Number(match[3] ?? 0);
				expect(Math.round(decoded * 1_000_000)).toBe(rounded);
			}
		}
	}
});
