// Small PNG helpers for the flow comparison tools: read a PNG's pixel size from its header, and write a plain
// one-colour PNG (the committed sample captures and the tests use it; no screen content).
import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

export interface PngSize {
	width: number;
	height: number;
}

/** Width and height from the IHDR chunk, or null when the bytes are not a PNG. */
export function pngSizeOf(bytes: Uint8Array): PngSize | null {
	if (bytes.length < 24) return null;
	for (let i = 0; i < SIGNATURE.length; i++)
		if (bytes[i] !== SIGNATURE[i]) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR") return null;
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function pngSize(file: string): PngSize | null {
	try {
		return pngSizeOf(readFileSync(file));
	} catch {
		return null;
	}
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.length);
	const view = new DataView(out.buffer);
	view.setUint32(0, data.length);
	out.set(new TextEncoder().encode(type), 4);
	out.set(data, 8);
	view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
	return out;
}

/** An RGB PNG of one colour. */
export function solidPng(
	width: number,
	height: number,
	rgb: [number, number, number],
): Uint8Array {
	const ihdr = new Uint8Array(13);
	const view = new DataView(ihdr.buffer);
	view.setUint32(0, width);
	view.setUint32(4, height);
	ihdr.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB, deflate, no filter, no interlace
	const row = new Uint8Array(1 + width * 3);
	for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
	const raw = new Uint8Array(row.length * height);
	for (let y = 0; y < height; y++) raw.set(row, y * row.length);
	const parts = [
		SIGNATURE,
		chunk("IHDR", ihdr),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", new Uint8Array()),
	];
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

export function writeSolidPng(
	file: string,
	width: number,
	height: number,
	rgb: [number, number, number],
): void {
	writeFileSync(file, solidPng(width, height, rgb));
}
