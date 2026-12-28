// The turn a video file's display matrix asks for, read from one ffprobe picture stream, and the picture size as it is
// SHOWN (#1882). A phone clip stores 3840x2160 pixels sideways and a matrix turns them upright: CapCut records the
// shown 2160x3840 for it, so every reader of a file's size takes it from here. The server's media probe, `capcut
// asset add` and `capcut insert` share this one rule. Node and browser safe (no file access).

/** The fields of an ffprobe picture stream (`-show_streams`, JSON) the turn is read from. */
export interface TurnedStream {
	readonly width?: number | undefined;
	readonly height?: number | undefined;
	readonly tags?: { readonly [name: string]: string | undefined } | undefined;
	readonly side_data_list?:
		| readonly {
				readonly side_data_type?: string | undefined;
				readonly rotation?: number | undefined;
		  }[]
		| undefined;
}

/**
 * Degrees clockwise that turn a stream's stored picture upright: 0, 90, 180 or 270. ffprobe reports the display
 * matrix as `rotation` counterclockwise (-90 for a phone held upright, +90 for the iPhone sample of #1882); an old
 * `rotate` tag is clockwise.
 */
export function displayRotation(stream: TurnedStream): number {
	const matrix = stream.side_data_list?.find(
		(d) => d.side_data_type === "Display Matrix" && Number.isFinite(d.rotation),
	);
	const clockwise = matrix
		? -(matrix.rotation as number)
		: Number(stream.tags?.rotate ?? 0);
	if (!Number.isFinite(clockwise)) return 0;
	const turns = Math.round(clockwise / 90);
	return (((turns * 90) % 360) + 360) % 360;
}

/**
 * The picture size as shown: the stored size, swapped when the matrix turns the picture a quarter (90 or 270).
 * Undefined when the stream has no size.
 */
export function shownSize(
	stream: TurnedStream,
): { width: number; height: number } | undefined {
	const { width, height } = stream;
	if (!width || !height) return undefined;
	const turn = displayRotation(stream);
	return turn === 90 || turn === 270
		? { width: height, height: width }
		: { width, height };
}
