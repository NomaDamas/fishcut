// Upright pictures. A phone clip stores its pixels sideways and a display matrix says how to turn them. A
// <video> element applies that turn itself; WebCodecs frames do not, so the sources that decode with WebCodecs
// turn each frame with this helper (one owner of the turn, the file's matrix read by `demuxMp4`).

/** What the helper needs of a decoded picture. VideoFrame and ImageBitmap fit. */
export interface TurnableFrame {
	readonly displayWidth: number;
	readonly displayHeight: number;
}

/** A canvas that can be drawn on and used as a picture. OffscreenCanvas and HTMLCanvasElement fit. */
export interface TurnTarget<Canvas> {
	width: number;
	height: number;
	getContext(kind: "2d"): TurnContext | null;
	readonly canvas?: Canvas;
}

export interface TurnContext {
	translate(x: number, y: number): void;
	rotate(angle: number): void;
	drawImage(image: never, dx: number, dy: number): void;
}

/** Quarter turns clockwise (0..3) that show a clip of `degrees` display rotation upright. */
export function quarterTurns(degrees: number): number {
	return ((Math.round(degrees / 90) % 4) + 4) % 4;
}

/** The picture size after `turns` clockwise quarter turns. */
export function turnedSize(
	width: number,
	height: number,
	turns: number,
): [number, number] {
	return turns % 2 === 1 ? [height, width] : [width, height];
}

/**
 * Draws `frame` turned by `turns` clockwise quarter turns onto a new canvas from `make`, and returns it.
 * The caller closes the frame when it is done with it.
 */
export function turnFrame<
	Frame extends TurnableFrame,
	Canvas extends TurnTarget<unknown>,
>(
	frame: Frame,
	turns: number,
	make: (width: number, height: number) => Canvas,
): Canvas {
	const [w, h] = turnedSize(frame.displayWidth, frame.displayHeight, turns);
	const canvas = make(w, h);
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("no 2d context to turn a picture on");
	ctx.translate(w / 2, h / 2);
	ctx.rotate((turns * Math.PI) / 2);
	ctx.drawImage(
		frame as never,
		-frame.displayWidth / 2,
		-frame.displayHeight / 2,
	);
	return canvas;
}
