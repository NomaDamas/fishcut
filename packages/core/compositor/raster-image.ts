// CapCut preserves the source RGB codes of the observed opaque SDR Rec.709 PNG photo.
// Other raster images keep the browser's default profile handling.
function chunkType(view: DataView, offset: number): string {
	return String.fromCharCode(
		view.getUint8(offset),
		view.getUint8(offset + 1),
		view.getUint8(offset + 2),
		view.getUint8(offset + 3),
	);
}

interface BitmapInput {
	readonly size: number;
	slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

async function isOpaqueBt709Png(blob: BitmapInput): Promise<boolean> {
	// Read the signature and IHDR, then only chunk headers up to the first IDAT.
	// Large ancillary chunks can be skipped without copying the image data.
	const header = new DataView(await blob.slice(0, 33).arrayBuffer());
	if (
		header.byteLength !== 33 ||
		header.getBigUint64(0) !== 0x89504e470d0a1a0an ||
		header.getUint32(8) !== 13 ||
		chunkType(header, 12) !== "IHDR" ||
		header.getUint32(16) === 0 ||
		header.getUint32(16) > 0x7fffffff ||
		header.getUint32(20) === 0 ||
		header.getUint32(20) > 0x7fffffff ||
		header.getUint8(24) !== 8 ||
		header.getUint8(25) !== 2 ||
		header.getUint8(26) !== 0 ||
		header.getUint8(27) !== 0 ||
		header.getUint8(28) !== 0
	)
		return false;

	let found = false;
	for (let offset = 33; offset + 12 <= blob.size; ) {
		const chunk = new DataView(
			await blob.slice(offset, offset + 16).arrayBuffer(),
		);
		const length = chunk.getUint32(0);
		const end = offset + 12 + length;
		if (length > 0x7fffffff || end > blob.size) return false;
		const type = chunkType(chunk, 4);
		if (type === "IDAT") return found;
		if (type === "PLTE" && !found) return false;
		if (
			type === "IEND" ||
			type === "IHDR" ||
			type === "iCCP" ||
			type === "sRGB" ||
			type === "tRNS"
		)
			return false;
		if (type === "cICP") {
			// Primaries 1, transfer 1, identity matrix 0, full-range 1 and the CRC of that chunk.
			if (
				found ||
				length !== 4 ||
				chunk.getUint32(8) !== 0x01010001 ||
				chunk.getUint32(12) !== 0x9573c256
			)
				return false;
			found = true;
		}
		offset = end;
	}
	return false;
}

type BitmapDecoder<Input, Bitmap> = (
	blob: Input,
	options?: { colorSpaceConversion: "none" },
) => Promise<Bitmap>;

export async function decodeRasterImage<Input extends BitmapInput, Bitmap>(
	blob: Input,
	preserveBt709PngCodes: boolean,
	decode: BitmapDecoder<Input, Bitmap>,
): Promise<Bitmap> {
	if (
		preserveBt709PngCodes &&
		(await isOpaqueBt709Png(blob).catch(() => false))
	)
		return decode(blob, { colorSpaceConversion: "none" });
	return decode(blob);
}
