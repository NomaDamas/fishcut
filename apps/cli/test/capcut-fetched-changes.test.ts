// describeFetchedChanges (#1807): `capcut undo|redo` and `capcut caption generate` compare two documents fetched from
// the daemon one after the other. They share no object, so the core diff's reference comparison marks every segment as
// an update; only the updates whose segment or listed facts differ are kept. All values plainly fake.
import { describe, expect, test } from "bun:test";
import {
	type Asset,
	createDocument,
	type Segment,
	type Track,
	type VideoDocument,
} from "@fishcut/core/document";
import {
	describeChanges,
	describeFetchedChanges,
} from "../src/capcut-edit/engine.ts";

const asset = (id: string, text: string): Asset => ({
	id,
	kind: "text",
	name: `${id}.txt`,
	props: { text },
});
const segment = (id: string, assetId: string, at: number): Segment => ({
	id,
	kind: "text",
	asset_id: assetId,
	at_us: at,
	duration_us: 1_000_000,
	timing: "estimated",
	props: { font_size: 40 },
});
const track = (id: string, segments: Segment[]): Track => ({
	id,
	type: "visual",
	name: "",
	layer: 1,
	muted: false,
	hidden: false,
	locked: false,
	segments,
});
const doc = (): VideoDocument => ({
	...createDocument({ name: "fake fetched" }),
	assets: [asset("ast_a", "Fake A"), asset("ast_b", "Fake B")],
	tracks: [
		track("trk_1", [
			segment("seg_a", "ast_a", 0),
			segment("seg_b", "ast_b", 2_000_000),
		]),
	],
});
/** The document as a second fetch from the daemon gives it: the same values, no shared object. */
const fetched = (d: VideoDocument): VideoDocument =>
	JSON.parse(JSON.stringify(d)) as VideoDocument;
const kinds = (changes: { id: string; change: string }[]) =>
	changes.map((c) => `${c.id}:${c.change}`).sort();

describe("describeFetchedChanges (#1807)", () => {
	// 13662228d: generated placements include an unused asset and several clips sharing the same asset.
	for (const width of [1, 2, 5, 8]) {
		test(`only segments using an edited text asset change across fetches (width ${width})`, () => {
			const assets = Array.from({ length: width + 1 }, (_, i) =>
				asset(`asset-${i}`, `word ${i}`),
			);
			const before = {
				...doc(),
				assets,
				tracks: Array.from({ length: 3 }, (_, row) =>
					track(
						`track-${row}`,
						Array.from({ length: width }, (_, col) =>
							segment(
								`segment-${row}-${col}`,
								`asset-${(row + col) % width}`,
								col * 1_000_000,
							),
						),
					),
				),
			};
			expect(describeFetchedChanges(before, fetched(before))).toEqual([]);
			for (const changed of assets) {
				const after = fetched(before);
				const edited = {
					...after,
					assets: after.assets.map((a) =>
						a.id === changed.id
							? { ...a, props: { ...a.props, text: "edited" } }
							: a,
					),
				};
				const expected = before.tracks.flatMap((t) =>
					t.segments
						.filter((s) => s.asset_id === changed.id)
						.map((s) => `${s.id}:update`),
				);
				expect(kinds(describeFetchedChanges(before, edited))).toEqual(
					expected.sort(),
				);
			}
		});
	}

	test("two fetches of the same document: the core diff marks every segment, nothing is left", () => {
		const a = doc();
		const b = fetched(a);
		expect(kinds(describeChanges(a, b))).toEqual([
			"seg_a:update",
			"seg_b:update",
		]);
		expect(describeFetchedChanges(a, b)).toEqual([]);
	});

	test("a segment whose own value changed is kept, with its facts before and after", () => {
		const a = doc();
		const b = fetched(a);
		const [t] = b.tracks;
		if (!t) throw new Error("no track");
		const moved = {
			...b,
			tracks: [
				{
					...t,
					segments: [
						t.segments[0] as Segment,
						{ ...(t.segments[1] as Segment), at_us: 3_000_000 },
					],
				},
			],
		};
		const changes = describeFetchedChanges(a, moved);
		expect(kinds(changes)).toEqual(["seg_b:update"]);
		expect(changes[0]).toMatchObject({
			before: { at_us: 2_000_000 },
			after: { at_us: 3_000_000 },
		});
		// a change the facts do not list (조각 끄기) is still a change of the segment
		const off = {
			...b,
			tracks: [
				{
					...t,
					segments: [
						{ ...(t.segments[0] as Segment), disabled: true as const },
						t.segments[1] as Segment,
					],
				},
			],
		};
		expect(kinds(describeFetchedChanges(a, off))).toEqual(["seg_a:update"]);
	});

	test("a segment whose asset changed (its words) is kept", () => {
		const a = doc();
		const b = fetched(a);
		const words = {
			...b,
			assets: b.assets.map((x) =>
				x.id === "ast_a" ? { ...x, props: { text: "Fake A again" } } : x,
			),
		};
		const changes = describeFetchedChanges(a, words);
		expect(kinds(changes)).toEqual(["seg_a:update"]);
		expect(changes[0]).toMatchObject({
			before: { text: "Fake A" },
			after: { text: "Fake A again" },
		});
	});

	test("an asset change the listed facts do not show (a colour) is left out, as the edit's own diff leaves it out", () => {
		const a = doc();
		const b = fetched(a);
		const look = {
			...b,
			assets: b.assets.map((x) =>
				x.id === "ast_a"
					? { ...x, props: { ...x.props, color: "#FF0000" } }
					: x,
			),
		};
		expect(describeFetchedChanges(a, look)).toEqual([]);
	});

	test("adds, removes, a new track and a track's own fields stay", () => {
		const a = doc();
		const b = fetched(a);
		const [t] = b.tracks;
		if (!t) throw new Error("no track");
		const edited: VideoDocument = {
			...b,
			assets: [...b.assets, asset("ast_c", "Fake C")],
			tracks: [
				{ ...t, name: "Fake named", segments: [t.segments[0] as Segment] },
				track("trk_2", [segment("seg_c", "ast_c", 0)]),
			],
		};
		expect(kinds(describeFetchedChanges(a, edited))).toEqual([
			"seg_b:remove",
			"seg_c:add",
			"trk_1:update",
			"trk_2:add",
		]);
	});

	test("a segment moved to another track is a move", () => {
		const a = doc();
		const b = fetched(a);
		const [t] = b.tracks;
		if (!t) throw new Error("no track");
		const moved: VideoDocument = {
			...b,
			tracks: [
				{ ...t, segments: [t.segments[0] as Segment] },
				track("trk_2", [t.segments[1] as Segment]),
			],
		};
		expect(kinds(describeFetchedChanges(a, moved))).toEqual([
			"seg_b:move",
			"trk_2:add",
		]);
	});
});
