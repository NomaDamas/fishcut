import { describe, expect, test } from "bun:test";
import {
	type AlphaCanvas,
	stackedAlphaAsync,
} from "../../compositor/alpha-stack.ts";

interface TestCanvas extends AlphaCanvas {
	data?: Uint8ClampedArray;
}

function makeCanvas() {
	const canvas: TestCanvas = {
		width: 0,
		height: 0,
		getContext: () => ({
			createImageData: (width: number, height: number) => ({
				data: new Uint8ClampedArray(width * height * 4),
			}),
			putImageData: (image: { data: Uint8ClampedArray }) => {
				canvas.data = image.data.slice(0, canvas.width * canvas.height * 4);
			},
			drawImage: () => {},
			getImageData: (
				_x: number,
				_y: number,
				width: number,
				height: number,
			) => ({
				data: new Uint8ClampedArray(width * height * 4),
			}),
			clearRect: () => {},
		}),
	};
	return canvas;
}

function makeFrame(overrides: Record<string, unknown> = {}) {
	const copyTo = async (
		destination: Uint8ClampedArray,
		options: Record<string, unknown>,
	) => {
		expect(options).toEqual({
			format: "RGBA",
			colorSpace: "srgb",
			layout: [{ offset: 0, stride: 8 }],
		});
		destination.set([
			50, 25, 0, 255, 80, 20, 4, 255, 128, 128, 128, 255, 0, 0, 0, 255,
		]);
		return [{ offset: 0, stride: 8 }];
	};
	const frame = {
		displayWidth: 2,
		displayHeight: 2,
		codedWidth: 16,
		codedHeight: 16,
		visibleRect: { x: 4, y: 6, width: 2, height: 2 },
		rotation: 0,
		flip: false,
		copyTo,
		clone: () => ({ copyTo, close: () => {} }),
		...overrides,
	};
	return frame;
}

describe("stackedAlphaAsync", () => {
	test("copies an sRGB RGBA visible rect once and restores straight alpha exactly", async () => {
		const canvas = makeCanvas();
		const out = await stackedAlphaAsync(makeFrame() as never, (w, h) => {
			canvas.width = w;
			canvas.height = h;
			return canvas;
		});
		expect(out.data).toEqual(
			new Uint8ClampedArray([100, 50, 0, 128, 0, 0, 0, 0]),
		);
	});

	test("falls back to canvas when decoded dimensions do not match the display geometry", async () => {
		let draws = 0;
		const canvas = makeCanvas();
		const frame = makeFrame({
			visibleRect: { x: 0, y: 0, width: 3, height: 2 },
			clone: () => {
				throw new Error("fast path should not clone incompatible geometry");
			},
		});
		canvas.getContext = () => ({
			createImageData: (w: number, h: number) => ({
				data: new Uint8ClampedArray(w * h * 4),
			}),
			drawImage: () => draws++,
			getImageData: (_x: number, _y: number, w: number, h: number) => ({
				data: new Uint8ClampedArray(w * h * 4).fill(255),
			}),
			clearRect: () => {},
			putImageData: () => {},
		});
		await stackedAlphaAsync(frame as never, (w, h) => {
			canvas.width = w;
			canvas.height = h;
			return canvas;
		});
		expect(draws).toBe(2);
	});

	test("propagates a closed clone failure instead of falling back", async () => {
		const frame = makeFrame({
			clone: () => {
				throw new Error("closed");
			},
		});
		await expect(
			stackedAlphaAsync(frame as never, () => makeCanvas()),
		).rejects.toThrow("closed");
	});

	test("falls back after an unsupported pixel encoding and closes the clone once", async () => {
		let draws = 0;
		let closes = 0;
		const canvas = makeCanvas();
		const frame = makeFrame({
			clone: () => ({
				copyTo: async () => {
					throw new TypeError("pixel encoding unsupported");
				},
				close: () => closes++,
			}),
		});
		canvas.getContext = () => ({
			createImageData: (w: number, h: number) => ({
				data: new Uint8ClampedArray(w * h * 4),
			}),
			drawImage: () => draws++,
			getImageData: (_x: number, _y: number, w: number, h: number) => ({
				data: new Uint8ClampedArray(w * h * 4).fill(255),
			}),
			clearRect: () => {},
			putImageData: () => {},
		});
		await stackedAlphaAsync(frame as never, (w, h) => {
			canvas.width = w;
			canvas.height = h;
			return canvas;
		});
		expect(draws).toBe(2);
		expect(closes).toBe(1);
	});
});
