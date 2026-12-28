// The one lookup policy of the preview and the export page (goal capcut-render row 51, #1307): a CapCut filter's
// document path is an effect folder without an extension, so the kind comes from the bytes; a table that is missing
// or unreadable is reported, never thrown.
import { describe, expect, test } from "bun:test";
import { COMPOUND_KIND, type VideoDocument } from "../document/index.ts";
import { layoutBlock, Planner } from "../planner/index.ts";
import { compoundDocument } from "../test/fixtures/compound-document.ts";
import { lutPaths } from "./draw.ts";
import { decodeLut, documentLutPaths, loadLut, lutBytesKind } from "./lut.ts";

function vf(size: number): Uint8Array {
	const bytes = new Uint8Array(10 + size ** 3 * 12);
	bytes.set([0x56, 0x46, 0x5f, 0x56]);
	const dv = new DataView(bytes.buffer);
	for (const at of [4, 6, 8]) dv.setUint16(at, size, true);
	return bytes;
}

describe("a lookup path with no extension", () => {
	// #1307, 158cc8ce2. The same bytes have the same decoded table for each bare effect path.
	test("a lookup folder name never changes a table's type or size", async () => {
		for (let size = 2; size <= 7; size++) {
			const cube = new TextEncoder().encode(
				[`LUT_3D_SIZE ${size}`, ...Array<string>(size ** 3).fill("0 0 0")].join(
					"\n",
				),
			);
			for (const bytes of [vf(size), cube]) {
				for (const folder of [
					`Cache/effect/${size}/abc`,
					`Resources/Lut/${size}/packed`,
				]) {
					const result = await loadLut(folder, async () => bytes);
					expect("lut" in result && result.lut.size, folder).toBe(size);
				}
			}
		}
	});

	test("the kind comes from the bytes", async () => {
		const folder = "Cache/effect/123/abc";
		expect(lutBytesKind(vf(2))).toBe("vf");
		expect(lutBytesKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("png");
		expect(lutBytesKind(new TextEncoder().encode("LUT_3D_SIZE 2"))).toBe(
			"cube",
		);
		expect((await decodeLut(folder, vf(2))).size).toBe(2);
		const cube = ["LUT_3D_SIZE 2"];
		for (let i = 0; i < 8; i++) cube.push("0 0 0");
		expect(
			(await decodeLut(folder, new TextEncoder().encode(cube.join("\n")))).size,
		).toBe(2);
	});
});

describe("loadLut", () => {
	test("gives the table", async () => {
		const loaded = await loadLut("Cache/effect/1/h", async () => vf(2));
		expect("lut" in loaded && loaded.lut.size).toBe(2);
	});
	test("a file the host does not have is reported, not thrown", async () => {
		const loaded = await loadLut("Cache/effect/1/h", async () => undefined);
		expect(loaded).toEqual({
			missing: "Cache/effect/1/h",
			reason: "no such lookup file",
		});
	});
	test("an unreadable table is reported, not thrown", async () => {
		const wrongSize = vf(2).subarray(0, 20);
		const a = await loadLut("Cache/effect/2/h", async () => wrongSize);
		expect("missing" in a && a.missing).toBe("Cache/effect/2/h");
		const b = await loadLut("Resources/Lut/x/x.cube", async () =>
			new TextEncoder().encode("LUT_3D_SIZE 2\n1 1\n"),
		);
		expect("missing" in b && b.reason).toContain(".cube");
		const c = await loadLut("Cache/effect/3/h", async () => {
			throw new Error("read failed");
		});
		expect("missing" in c && c.reason).toBe("read failed");
	});
});

describe("documentLutPaths", () => {
	// #1417, 76cf0b99e. Placing a track inside any compound or in the outer timeline preserves its required LUTs.
	test("moving tracks between compound assets and the root never changes the distinct lookup files", () => {
		for (let layout = 0; layout < 32; layout++) {
			const tracks = Array.from({ length: 5 }, (_, i) => ({
				segments: [
					{ props: { lut: `Resources/Lut/${i % 3}.cube` } },
					{ props: { lut: "" } },
				],
			}));
			const outer = tracks.filter((_, i) => (layout & (1 << i)) === 0);
			const inner = tracks.filter((_, i) => (layout & (1 << i)) !== 0);
			const doc = {
				tracks: outer,
				assets: inner.map((track) => ({ timeline: { tracks: [track] } })),
			};
			expect(documentLutPaths(doc).sort(), `layout ${layout}`).toEqual([
				"Resources/Lut/0.cube",
				"Resources/Lut/1.cube",
				"Resources/Lut/2.cube",
			]);
		}
	});

	test("names the lookups inside a 복합 조각 too, as the plan the preview draws does", () => {
		const lut = "Resources/Lut/fake/fake.cube";
		const base = compoundDocument();
		const doc: VideoDocument = {
			...base,
			assets: base.assets.map((a) =>
				a.kind === COMPOUND_KIND && a.timeline
					? {
							...a,
							timeline: {
								tracks: a.timeline.tracks.map((t) => ({
									...t,
									segments: t.segments.map((s) =>
										s.id === "inner-a"
											? { ...s, props: { ...s.props, lut } }
											: s,
									),
								})),
							},
						}
					: a,
			),
		};
		const plan = new Planner(doc, {
			text: (r) =>
				layoutBlock(r, (t) => r.size * Array.from(t).length, {
					ascent: r.size * 0.95,
					descent: r.size * 0.24,
				}),
		}).frame(0);
		expect(lutPaths(plan)).toEqual([lut]);
		expect(documentLutPaths(doc)).toEqual([lut]);
	});
});
