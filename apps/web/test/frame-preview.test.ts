import { describe, expect, test } from "bun:test";
import {
	FRAME_PREVIEW_OVERSCAN_PX,
	framePreviewVisible,
} from "../src/widgets/timeline/lib/frame-preview.ts";

describe("timeline frame preview visibility", () => {
	test("keeps the viewport and a warm edge, while skipping distant clips", () => {
		expect(FRAME_PREVIEW_OVERSCAN_PX).toBe(512);
		expect(framePreviewVisible(0, 120, 0, 800)).toBe(true);
		expect(framePreviewVisible(1200, 120, 0, 800)).toBe(true);
		expect(framePreviewVisible(1313, 120, 0, 800)).toBe(false);
		expect(framePreviewVisible(-700, 120, 0, 800)).toBe(false);
	});

	test("bounds thumbnail work for a long timeline", () => {
		const clips = Array.from({ length: 100 }, (_, index) => index * 120);
		const oldRequests = clips.length * 3;
		const visibleRequests =
			clips.filter((left) => framePreviewVisible(left, 120, 0, 800)).length * 3;
		expect(oldRequests).toBe(300);
		expect(visibleRequests).toBe(33);
		expect(visibleRequests / oldRequests).toBeLessThan(0.12);
	});
});
