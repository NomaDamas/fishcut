import { expect, test } from "bun:test";
import zones from "./safe-zones.json" with { type: "json" };
import {
	hasSafeZone,
	type SafeZonePlatform,
	safeZoneInsets,
	safeZoneSource,
} from "./safe-zones.ts";

const platforms = Object.keys(zones.community.platforms) as SafeZonePlatform[];

test("every platform's insets are its margins as parts of the canvas, and leave room inside", () => {
	expect(platforms.sort()).toEqual(["instagram", "tiktok", "youtube"]);
	for (const platform of platforms) {
		const { margins } = zones.community.platforms[platform];
		const insets = safeZoneInsets(platform);
		expect(insets.top * zones.canvas.height).toBeCloseTo(margins.top);
		expect(insets.bottom * zones.canvas.height).toBeCloseTo(margins.bottom);
		expect(insets.left * zones.canvas.width).toBeCloseTo(margins.left);
		expect(insets.right * zones.canvas.width).toBeCloseTo(margins.right);
		expect(insets.top + insets.bottom).toBeLessThan(1);
		expect(insets.left + insets.right).toBeLessThan(1);
	}
});

test("only a 9:16 picture has a safe zone, as in safe_area.py", () => {
	for (const [width, height] of [
		[1080, 1920],
		[720, 1280],
		[1080, 1918],
	] as const)
		expect(hasSafeZone(width, height)).toBe(true);
	for (const [width, height] of [
		[1920, 1080],
		[1080, 1080],
		[1080, 1350],
		[0, 1920],
		[1080, 0],
	] as const)
		expect(hasSafeZone(width, height)).toBe(false);
});

test("a zone comes with its source and license", () => {
	for (const platform of platforms) {
		const source = safeZoneSource(platform);
		expect(source.url).toStartWith("https://");
		expect(source.licenseUrl).toContain("creativecommons.org");
		expect(source.title.length).toBeGreaterThan(0);
		expect(source.notice.length).toBeGreaterThan(0);
	}
});
