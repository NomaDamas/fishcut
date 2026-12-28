// The pixel size of a PNG, JPEG or WebP file from its first bytes (goal capcut-render row 10: a sticker's entry has no
// size, the file does). Pure bytes in; undefined for anything else.

/** `{width, height}` of the picture in `b`, or undefined when it is not a readable PNG, JPEG or WebP header. */
export function readImageSize(
	b: Uint8Array,
): { width: number; height: number } | undefined {
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
	const ok = (w: number, h: number) =>
		w >= 1 && h >= 1 && w <= 65535 && h <= 65535
			? { width: w, height: h }
			: undefined;
	const u24 = (at: number) =>
		v.getUint16(at, true) | (v.getUint8(at + 2) << 16);
	// PNG: signature, then IHDR (width, height as 32-bit big endian)
	if (b.length >= 24 && v.getUint32(0) === 0x89504e47)
		return ok(v.getUint32(16), v.getUint32(20));
	// JPEG: walk the markers to the first start-of-frame
	if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
		let at = 2;
		while (at + 9 < b.length) {
			if (b[at] !== 0xff) {
				at++;
				continue;
			}
			const marker = b[at + 1] as number;
			if (marker === 0xff) {
				at++;
				continue;
			}
			if (
				marker >= 0xc0 &&
				marker <= 0xcf &&
				marker !== 0xc4 &&
				marker !== 0xc8 &&
				marker !== 0xcc
			)
				return ok(v.getUint16(at + 7), v.getUint16(at + 5));
			if (
				marker === 0xd8 ||
				(marker >= 0xd0 && marker <= 0xd7) ||
				marker === 0x01
			) {
				at += 2;
				continue;
			}
			at += 2 + v.getUint16(at + 2);
		}
		return undefined;
	}
	// WebP: RIFF....WEBP, then VP8 (lossy), VP8L (lossless) or VP8X (extended)
	const tag = (at: number) => String.fromCharCode(...b.subarray(at, at + 4));
	if (b.length >= 30 && tag(0) === "RIFF" && tag(8) === "WEBP") {
		const kind = tag(12);
		if (kind === "VP8 ")
			return ok(v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
		if (kind === "VP8L") {
			const bits = v.getUint32(21, true);
			return ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
		}
		if (kind === "VP8X") return ok(u24(24) + 1, u24(27) + 1);
	}
	return undefined;
}
