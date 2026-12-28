import { describe, expect, test } from "bun:test";
import { readImageSize } from "./image-size.ts";

const bytes = (...n: number[]) => new Uint8Array(n);
const be32 = (n: number) => [
	(n >>> 24) & 255,
	(n >>> 16) & 255,
	(n >>> 8) & 255,
	n & 255,
];

describe("readImageSize", () => {
	test("PNG: the IHDR size", () => {
		const png = bytes(
			0x89,
			0x50,
			0x4e,
			0x47,
			0x0d,
			0x0a,
			0x1a,
			0x0a,
			0,
			0,
			0,
			13,
			0x49,
			0x48,
			0x44,
			0x52,
			...be32(640),
			...be32(360),
			8,
			6,
			0,
			0,
			0,
		);
		expect(readImageSize(png)).toEqual({ width: 640, height: 360 });
	});

	test("JPEG: the first start-of-frame after other segments", () => {
		const jpg = bytes(
			0xff,
			0xd8,
			0xff,
			0xe0,
			0,
			4,
			0,
			0,
			0xff,
			0xc0,
			0,
			11,
			8,
			0x01,
			0x68,
			0x02,
			0x80,
			3,
			1,
			0x22,
			0,
		);
		expect(readImageSize(jpg)).toEqual({ width: 640, height: 360 });
	});

	test("WebP: lossy, lossless and extended headers", () => {
		const riff = (kind: string, body: number[]) =>
			bytes(
				0x52,
				0x49,
				0x46,
				0x46,
				0,
				0,
				0,
				0,
				0x57,
				0x45,
				0x42,
				0x50,
				...[...kind].map((c) => c.charCodeAt(0)),
				0,
				0,
				0,
				0,
				...body,
			);
		const lossy = riff(
			"VP8 ",
			[0, 0, 0, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0x68, 0x01, 0, 0, 0, 0],
		);
		expect(readImageSize(lossy)).toEqual({ width: 640, height: 360 });
		const w = 640 - 1;
		const h = 360 - 1;
		const bits = (w & 0x3fff) | ((h & 0x3fff) << 14);
		const lossless = riff("VP8L", [
			0x2f,
			bits & 255,
			(bits >> 8) & 255,
			(bits >> 16) & 255,
			(bits >> 24) & 255,
			0,
			0,
			0,
			0,
			0,
		]);
		expect(readImageSize(lossless)).toEqual({ width: 640, height: 360 });
		const ext = riff("VP8X", [
			0,
			0,
			0,
			0,
			w & 255,
			(w >> 8) & 255,
			(w >> 16) & 255,
			h & 255,
			(h >> 8) & 255,
			(h >> 16) & 255,
		]);
		expect(readImageSize(ext)).toEqual({ width: 640, height: 360 });
	});

	test("anything else, a cut header and a zero size are undefined", () => {
		expect(readImageSize(bytes(1, 2, 3))).toBeUndefined();
		expect(
			readImageSize(new TextEncoder().encode("plain text, not a picture file")),
		).toBeUndefined();
		expect(
			readImageSize(
				bytes(
					0x89,
					0x50,
					0x4e,
					0x47,
					0,
					0,
					0,
					0,
					0,
					0,
					0,
					13,
					0x49,
					0x48,
					0x44,
					0x52,
					...be32(0),
					...be32(5),
				),
			),
		).toBeUndefined();
	});
});
