import { expect, test } from "bun:test";
import type { FramePlan, VideoOp } from "@fishcut/core/planner";
import {
	type PictureSource,
	preparePictures,
	streamKey,
} from "../src/export/page/prepare.ts";

function plan(requests: [string, number, number][]): FramePlan {
	return {
		width: 320,
		height: 180,
		frame: 0,
		time_us: 0,
		fps: { num: 30, den: 1 },
		background: "#000",
		ops: requests.map(
			([source, frame, source_us], layer): VideoOp => ({
				kind: "video",
				source,
				frame,
				source_us,
				layer,
				segment_id: `s${layer}`,
				opacity: 1,
				dst: { x: 0, y: 0, w: 320, h: 180 },
				alpha: false,
			}),
		),
	};
}
/** Frozen pre-optimization decoder request order and lookup semantics. */
async function legacy<Image>(
	plan: FramePlan,
	sources: ReadonlyMap<string, PictureSource<Image>>,
) {
	const images = new Map<string, Image>(),
		need = new Map<string, number[]>(),
		keys: [string, number, number][] = [];
	for (const op of plan.ops) {
		if (op.kind !== "video" && op.kind !== "image") continue;
		const t = op.kind === "video" ? op.source_us : 0,
			frame = op.kind === "video" ? op.frame : 0,
			list = need.get(op.source) ?? [];
		list.push(t);
		need.set(op.source, list);
		keys.push([op.source, frame, t]);
	}
	for (const [id, times] of need) {
		const src = sources.get(id);
		if (!src) throw new Error(`no source for asset ${id}`);
		src.release(Math.min(...times));
	}
	await Promise.all(
		[...need].map(async ([id, times]) => {
			const src = sources.get(id) as PictureSource<Image>;
			for (const t of [...new Set(times)].sort((a, b) => a - b))
				for (const [s, frame, kt] of keys)
					if (s === id && kt === t)
						images.set(`${s}#${frame}`, await src.get(t));
		}),
	);
	return (source: string, frame: number) => {
		const image = images.get(`${source}#${frame}`);
		if (image === undefined) throw new Error("no reference image");
		return image;
	};
}

test("duplicate layers decode once per source time; release precedes sorted gets", async () => {
	const events: string[] = [];
	const source = {
		release: (t: number) => events.push(`release:${t}`),
		async get(t: number) {
			events.push(`get:${t}`);
			return { t };
		},
	};
	const requests: [string, number, number][] = [
		...Array.from({ length: 64 }, (): [string, number, number] => [
			"clip",
			9,
			300000,
		]),
		["clip", 1, 33333],
		["clip", 2, 33333],
	];
	const lookup = await preparePictures(
		plan(requests),
		new Map([["clip", source]]),
	);
	expect(events).toEqual(["release:33333", "get:33333", "get:300000"]);
	expect(lookup("clip", 1, "s64", 33333)).toBe(lookup("clip", 2, "s65", 33333));
	expect(lookup("clip", 9, "s0", 300000)).toEqual({ t: 300000 });
});

test("lookup preserves exact time for arbitrary order and no longer aliases same-frame rounding collisions", async () => {
	const p = plan([
		["a", 5, 170001],
		["b", 7, 230000],
		["a", 5, 170000],
		["a", 1, 33000],
		["a", 2, 33000],
		["b", 7, 230000],
	]);
	const sources = () =>
		new Map(
			["a", "b"].map((id) => [
				id,
				{
					release() {},
					async get(t: number) {
						return { id, t };
					},
				},
			]),
		);
	const a = await legacy(p, sources()),
		b = await preparePictures(p, sources());
	for (const op of p.ops)
		if (op.kind === "video")
			expect(b(op.source, op.frame, op.segment_id, op.source_us)).toEqual({
				id: op.source,
				t: op.source_us,
			});
	expect(a("a", 5)).toEqual({ id: "a", t: 170001 });
	expect(b("a", 5, "s0", 170001)).toEqual({ id: "a", t: 170001 });
	expect(b("a", 5, "s2", 170000)).toEqual({ id: "a", t: 170000 });
	expect(() => b("absent", 0, "absent", 0)).toThrow(
		"no picture for absent frame 0",
	);
});

test("existing mutable-source lookup semantics are unchanged across multiple times", async () => {
	const p = plan([
		["clip", 0, 0],
		["clip", 10, 333333],
		["clip", 0, 0],
	]);
	const sources = () => {
		const image = { at: -1 };
		return new Map([
			[
				"clip",
				{
					release() {},
					async get(t: number) {
						image.at = t;
						return image;
					},
				},
			],
		]);
	};
	const a = await legacy(p, sources()),
		b = await preparePictures(p, sources());
	expect(b("clip", 0, "s0", 0)).toEqual(a("clip", 0));
	expect(b("clip", 10, "s1", 333333)).toEqual(a("clip", 10));
	// The video-element backend currently returns one mutable element. This optimization doesn't silently fix that separate behavior.
	expect(b("clip", 0, "s0", 0)).toBe(b("clip", 10, "s1", 333333));
});

test("missing sources fail before decoding and decoder failures propagate", async () => {
	const events: string[] = [];
	const source = {
		release: (t: number) => events.push(`release:${t}`),
		async get() {
			events.push("get");
			throw new Error("decode failure");
		},
	};
	await expect(
		preparePictures(
			plan([
				["ok", 0, 0],
				["absent", 0, 0],
			]),
			new Map([["ok", source]]),
		),
	).rejects.toThrow("no source for asset absent");
	expect(events).toEqual(["release:0"]);
	await expect(
		preparePictures(plan([["ok", 0, 0]]), new Map([["ok", source]])),
	).rejects.toThrow("decode failure");
});

test("grouped by (asset, segment): two segments of one file each read their own stream (#1145)", async () => {
	const events: string[] = [];
	const stream = (name: string) => ({
		release: (t: number) => events.push(`${name}:release:${t}`),
		async get(t: number) {
			events.push(`${name}:get:${t}`);
			return { name, t };
		},
	});
	// plan() gives layer i the segment "s<i>": layers 0 and 1 are two segments of "clip" six seconds apart
	const p = plan([
		["clip", 180, 6000000],
		["clip", 30, 1000000],
	]);
	const lookup = await preparePictures(
		p,
		new Map([
			[streamKey("clip", "s0"), stream("s0")],
			[streamKey("clip", "s1"), stream("s1")],
		]),
		streamKey,
	);
	expect(events).toEqual([
		"s0:release:6000000",
		"s1:release:1000000",
		"s0:get:6000000",
		"s1:get:1000000",
	]);
	expect(lookup("clip", 180, "s0", 6000000)).toEqual({
		name: "s0",
		t: 6000000,
	});
	expect(lookup("clip", 30, "s1", 1000000)).toEqual({ name: "s1", t: 1000000 });
	await expect(
		preparePictures(
			p,
			new Map([[streamKey("clip", "s0"), stream("s0")]]),
			streamKey,
		),
	).rejects.toThrow("no source for asset clip");
});
