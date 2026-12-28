// The inspector takes the document's own limits (packages/core/kinds): a value an imported CapCut draft holds beyond
// the old screen range (a picture off the canvas, a sound louder than +12 dB) shows as it is and is not cut back by
// an edit (#1417).
import { expect, test } from "bun:test";
import type { VideoDocument } from "@fishcut/core/document";
import { POSITION_LIMIT, VOLUME_MAX } from "@fishcut/core/kinds";
import { dbToVolume, volumeToDb } from "../src/features/edit/lib/audio.ts";
import {
	positionDisplay,
	toStored,
} from "../src/widgets/inspector/ui/Inspector.tsx";

const doc = {
	canvas: { width: 1080, height: 1920, fps: { num: 30, den: 1 } },
} as VideoDocument;

test("a picture off the canvas keeps its place when its position is typed", () => {
	const x = positionDisplay("x", doc);
	// x = -1.8 shows as -972 px; typing -971 px moves it one pixel, not to the canvas edge
	expect(toStored(x, -971)).toBeCloseTo(-971 / 540, 6);
	expect(toStored(x, -540 * (POSITION_LIMIT + 1))).toBe(-POSITION_LIMIT);
	const y = positionDisplay("y", doc);
	expect(toStored(y, 1920)).toBeCloseTo(-2, 6);
});

test("a sound louder than +12 dB reads and writes its own dB, up to the document's limit", () => {
	const loud = 5; // about +14 dB, as a CapCut draft may hold
	expect(volumeToDb(loud)).toBeCloseTo(14, 1);
	// the field shows 0.1 dB steps: 14.0 dB is 5.01
	expect(dbToVolume(volumeToDb(loud))).toBeCloseTo(loud, 1);
	expect(dbToVolume(40)).toBe(VOLUME_MAX);
});
