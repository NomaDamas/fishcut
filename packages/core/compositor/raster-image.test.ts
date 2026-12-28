import { expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { isCapCutPhoto } from "../capcut/photo-source.ts";
import type { Asset } from "../document/index.ts";
import { decodeRasterImage } from "./raster-image.ts";

const rec709 = [1, 1, 0, 1];
type Chunk = readonly [string, readonly number[]];

function chunk(type: string, data: readonly number[]) {
	const bytes = Buffer.alloc(12 + data.length);
	bytes.writeUInt32BE(data.length);
	bytes.write(type, 4, "ascii");
	bytes.set(data, 8);
	bytes.writeUInt32BE(Bun.hash.crc32(bytes.subarray(4, -4)), bytes.length - 4);
	return bytes;
}

function png(metadata: readonly Chunk[], colorType = 2) {
	const body = colorType === 2 ? [0, 67, 35, 79] : [0, 67, 35, 79, 128];
	return Buffer.concat([
		Buffer.from("89504e470d0a1a0a", "hex"),
		chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, colorType, 0, 0, 0]),
		...metadata.map(([type, data]) => chunk(type, data)),
		chunk("IDAT", [...deflateSync(Buffer.from(body))]),
		chunk("IEND", []),
	]);
}

const capcutPhoto: Asset = {
	id: "photo",
	kind: "image",
	props: {},
	capcut: { list: "videos", type: "photo" },
};

async function decodedOptions(bytes: Uint8Array, asset: Asset) {
	let bytesInspected = 0;
	const blob = {
		size: bytes.length,
		slice(start: number, end: number) {
			bytesInspected += Math.min(end, bytes.length) - start;
			return {
				arrayBuffer: async () =>
					Uint8Array.from(bytes.subarray(start, end)).buffer,
			};
		},
	};
	let decodeCalls = 0;
	const options = await decodeRasterImage(
		blob,
		isCapCutPhoto(asset),
		async (input, options) => {
			expect(input).toBe(blob);
			decodeCalls++;
			return options;
		},
	);
	expect(decodeCalls).toBe(1);
	return { options, bytesInspected };
}

test("the same CapCut photo bytes enter the bitmap decoder without the Rec.709 transfer conversion", async () => {
	const bytes = png([
		["cICP", rec709],
		[
			"tEXt",
			[...Buffer.from("Comment\0"), ...new Array<number>(100_000).fill(32)],
		],
	]);
	const decoded = await decodedOptions(bytes, capcutPhoto);
	expect(decoded.options).toEqual({ colorSpaceConversion: "none" });
	expect(decoded.bytesInspected).toBeLessThan(100);
});

// #1446, da2a7f2e3. Text metadata may occur on either side of the color tag without changing the decoding policy.
test("the Rec.709 photo rule depends on the color profile, channel layout and asset kind", async () => {
	for (const transfer of [1, 13, 16]) {
		for (const colorType of [2, 6]) {
			for (const photo of [true, false]) {
				for (let position = 0; position <= 2; position++) {
					const tags: Chunk[] = [
						["tEXt", [...Buffer.from("A\0one")]],
						["tEXt", [...Buffer.from("B\0two")]],
					];
					tags.splice(position, 0, ["cICP", [1, transfer, 0, 1]]);
					const asset = photo
						? capcutPhoto
						: { id: "image", kind: "image", props: {} };
					const { options } = await decodedOptions(png(tags, colorType), asset);
					expect(
						options,
						JSON.stringify({ transfer, colorType, photo, position }),
					).toEqual(
						transfer === 1 && colorType === 2 && photo
							? { colorSpaceConversion: "none" }
							: undefined,
					);
				}
			}
		}
	}
});

test("ordinary Fishcut assets, CapCut stickers and freeze frames use the unchanged bitmap decoder", async () => {
	const bytes = png([["cICP", rec709]]);
	const assets: Asset[] = [
		{ id: "ordinary", kind: "image", props: {} },
		{ ...capcutPhoto, capcut: { list: "stickers", type: "photo" } },
		{
			...capcutPhoto,
			capcut: { list: "videos", type: "photo", freeze: { timestamp: 0 } },
		},
	];
	for (const asset of assets) {
		expect(await decodedOptions(bytes, asset)).toEqual({
			options: undefined,
			bytesInspected: 0,
		});
	}
});

test("indeterminate, transparent, ICC, sRGB and HDR images keep browser color management", async () => {
	const invalidCrc = png([["cICP", rec709]]);
	invalidCrc[48] = 0;
	const tagged = png([["cICP", rec709]]);
	const wrongLength = Buffer.from(tagged);
	wrongLength.writeUInt32BE(0x7fffffff, 33);
	for (const bytes of [
		Buffer.from("not a PNG"),
		tagged.subarray(0, 44),
		png([]),
		png([["sRGB", [0]]]),
		png([["cICP", [1, 13, 0, 1]]]),
		png([["cICP", [9, 16, 0, 1]]]),
		png([
			["cICP", rec709],
			["iCCP", [0, 0]],
		]),
		png([
			["sRGB", [0]],
			["cICP", rec709],
		]),
		png([["cICP", rec709]], 6),
		png([
			["cICP", rec709],
			["tRNS", [0, 67, 0, 35, 0, 79]],
		]),
		png([
			["cICP", rec709],
			["cICP", rec709],
		]),
		invalidCrc,
		wrongLength,
	]) {
		expect((await decodedOptions(bytes, capcutPhoto)).options).toBeUndefined();
	}
});
