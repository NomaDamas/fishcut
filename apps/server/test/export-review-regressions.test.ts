import { expect, test } from "bun:test";
import { type Canvas2DLike, drawPlan } from "@fishcut/core/compositor";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	type VideoDocument,
	validateDocument,
} from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { Planner } from "@fishcut/core/planner";
import { preparePictures, streamKey } from "../src/export/page/prepare.ts";
import { exportSources } from "../src/export/sources.ts";

const kinds = createDefaultKinds();
function fixture(secondSourceUs = 20_000): VideoDocument {
	const asset = createAsset(kinds, {
		id: "clip",
		kind: "video",
		source: { root: "project", path: "clip.mp4", sha256: "0".repeat(64) },
		props: { width: 320, height: 180, duration_us: 2000000, has_audio: true },
	});
	return {
		...createDocument({
			id: "00000000-0000-4000-8000-000000000001",
			name: "doc",
			canvas: { width: 320, height: 180, fps: { num: 30, den: 1 } },
		}),
		assets: [asset],
		tracks: [0, 1].map((i) =>
			createTrack({
				id: `t${i}`,
				type: "visual",
				layer: i,
				segments: [
					createSegment(kinds, {
						id: `s${i}`,
						kind: "video",
						asset_id: "clip",
						at_us: 0,
						duration_us: 1000000,
						source: {
							in_us: i * secondSourceUs,
							out_us: 1000000 + i * secondSourceUs,
						},
					}),
				],
			}),
		),
	};
}
// 4cf0126f1 (#1145): two segments displaying the same file have independent decoder streams at every source offset.
test("overlapping segments read their own decoder at their own source time", async () => {
	for (const shift of [1, 4000, 20_000, 33_333, 250_000, 700_000]) {
		const keys = ["s0", "s1"].map((id) => streamKey("clip", id));
		expect(new Set(keys).size).toBe(2);
		const planner = new Planner(fixture(shift));
		for (const frame of [0, 3, 15]) {
			const plan = planner.frame(frame);
			const sources = new Map(
				keys.map((key, owner) => [
					key,
					{
						release() {},
						async get(time: number) {
							return { owner, time };
						},
					},
				]),
			);
			const lookup = await preparePictures(plan, sources, streamKey);
			const drawn: { owner: number; time: number }[] = [];
			const ctx = {
				save() {},
				restore() {},
				transform() {},
				fillRect() {},
				drawImage(p: { owner: number; time: number }) {
					drawn.push(p);
				},
			} as unknown as Canvas2DLike<{ owner: number; time: number }>;
			drawPlan(ctx, plan, lookup);
			const time = (frame * 1e6) / 30;
			expect(drawn, JSON.stringify({ shift, frame })).toEqual([
				{ owner: 0, time },
				{ owner: 1, time: time + shift },
			]);
		}
	}
});
test("exact source times survive equal timeline frame keys and either decoder completion order", async () => {
	const plan = new Planner(fixture()).frame(0);
	for (const slow of ["s0", "s1"]) {
		const sources = new Map(
			[0, 1].map((i) => [
				streamKey("clip", `s${i}`),
				{
					release() {},
					async get(time: number) {
						if (slow === `s${i}`) await Bun.sleep(1);
						return { time };
					},
				},
			]),
		);
		const lookup = await preparePictures(plan, sources, streamKey);
		const drawn: number[] = [];
		const ctx = {
			save() {},
			restore() {},
			transform() {},
			fillRect() {},
			drawImage(p: { time: number }) {
				drawn.push(p.time);
			},
		} as unknown as Canvas2DLike<{ time: number }>;
		drawPlan(ctx, plan, lookup);
		expect(drawn).toEqual([0, 20000]);
	}
});
test("disabled segments never resolve visual or audio sources", () => {
	const base = fixture();
	const doc = {
		...base,
		tracks: base.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => ({ ...s, disabled: true as const })),
		})),
	};
	expect(validateDocument(doc, kinds)).toEqual([]);
	let calls = 0;
	const result = exportSources(doc, () => {
		calls++;
		throw new Error("disabled source must not be read");
	});
	expect(result).toEqual({ visual: {}, audio: {} });
	expect(calls).toBe(0);
});
test("sound-only collection does not resolve a visible image but keeps required video audio", () => {
	const base = fixture();
	const image = createAsset(kinds, {
		id: "image",
		kind: "image",
		source: { root: "project", path: "missing.png", sha256: "1".repeat(64) },
		props: { width: 320, height: 180 },
	});
	const doc = {
		...base,
		assets: [...base.assets, image],
		tracks: [
			...base.tracks,
			createTrack({
				id: "image-track",
				type: "visual",
				layer: 2,
				segments: [
					createSegment(kinds, {
						id: "image-seg",
						kind: "image",
						asset_id: "image",
						at_us: 0,
						duration_us: 1000000,
					}),
				],
			}),
		],
	};
	const paths: string[] = [];
	const result = exportSources(
		doc,
		(m) => {
			paths.push(m.id);
			if (m.id === "image") throw new Error("unused visual");
			return "clip.mp4";
		},
		{ video: false },
	);
	expect(result).toEqual({ visual: {}, audio: { clip: "clip.mp4" } });
	expect(paths).toEqual(["clip"]);
});

test("active image backdrops are resolved once for visible pictures and skipped for hidden, disabled and audio-only exports", () => {
	const base = fixture();
	const background = createAsset(kinds, {
		id: "constructor",
		kind: "image",
		props: { width: 320, height: 180 },
		source: { root: "project", path: "background.png", sha256: "1".repeat(64) },
	});
	const withBackdrop = (
		hidden: boolean,
		disabled: boolean,
		backdrop: string,
	): VideoDocument => ({
		...base,
		assets: [...base.assets, background],
		tracks: base.tracks.map((track) => ({
			...track,
			hidden,
			segments: track.segments.map((s) => ({
				...s,
				...(disabled ? { disabled: true as const } : {}),
				props: { ...s.props, backdrop, backdrop_asset: background.id },
			})),
		})),
	});
	const paths: string[] = [];
	const fileOf = (asset: typeof background) => {
		paths.push(asset.id);
		return asset.source?.path ?? "";
	};
	const visible = withBackdrop(false, false, "image");
	const result = exportSources(visible, fileOf);
	expect(result.visual[background.id]).toEqual({
		file: "background.png",
		kind: "image",
		alpha: false,
	});
	expect(paths.filter((id) => id === background.id)).toHaveLength(1);
	for (const [doc, video] of [
		[withBackdrop(true, false, "image"), true],
		[withBackdrop(false, true, "image"), true],
		[withBackdrop(false, false, "color"), true],
		[visible, false],
	] as const) {
		paths.length = 0;
		expect(
			Object.hasOwn(
				exportSources(doc, fileOf, { video }).visual,
				background.id,
			),
		).toBe(false);
		expect(paths).not.toContain(background.id);
	}
});

test("font preflight only checks enabled text on visible tracks", async () => {
	const { missingFonts: preflight } = await import(
		"../src/export/export-job.ts"
	);
	const missingFonts = (doc: VideoDocument, dirs: readonly string[]) => {
		expect(validateDocument(doc, kinds)).toEqual([]);
		return preflight(doc, dirs);
	};
	const base = fixture();
	const text = createAsset(kinds, {
		id: "text",
		kind: "text",
		props: { text: "Required", font_family: "AbsentRegressionFont" },
	});
	const segment = createSegment(kinds, {
		id: "caption",
		kind: "text",
		asset_id: "text",
		at_us: 0,
		duration_us: 1000000,
	});
	const doc = { ...base, assets: [...base.assets, text] };
	expect(validateDocument(doc, kinds)).toEqual([]);
	expect(missingFonts(doc, [])).toEqual([]);
	for (const track of [
		createTrack({
			id: "captions",
			type: "visual",
			layer: 3,
			segments: [{ ...segment, disabled: true as const }],
		}),
		{
			...createTrack({
				id: "captions",
				type: "visual",
				layer: 3,
				segments: [segment],
			}),
			hidden: true,
		},
	])
		expect(
			missingFonts({ ...doc, tracks: [...doc.tracks, track] }, []),
		).toEqual([]);
	expect(
		missingFonts(
			{
				...doc,
				tracks: [
					...doc.tracks,
					createTrack({
						id: "captions",
						type: "visual",
						layer: 3,
						segments: [segment],
					}),
				],
			},
			[],
		),
	).toEqual(["AbsentRegressionFont"]);
});
