// 복합 조각 (#1368) and the commands: what the planner cannot apply to the whole inner timeline alike in picture and
// sound is refused on the outer 조각 with a clear error, the inner timeline and the assets only it uses are read
// only (the CapCut writer keeps the inner draft as it is, so an edit there would be lost on write), and a dropped
// compound asset takes the assets only its inner timeline used with it.
import { describe, expect, test } from "bun:test";
import {
	COMPOUND_KIND,
	createTrack,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { compoundDocument } from "../test/fixtures/compound-document.ts";
import { dropUnusedAssets } from "./edit.ts";
import { CommandRunner, createDefaultCommands } from "./index.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const apply = (
	doc: VideoDocument,
	type: string,
	params: { [k: string]: Json },
) => runner.apply(doc, { type, params }, { actor: "human" });
const refusal = (r: ReturnType<typeof apply>) =>
	r.ok ? "accepted" : `${r.errors[0]?.code}: ${r.errors[0]?.message}`;

describe("the outer 조각 takes only what the whole inner timeline follows", () => {
	// #1309, ce55ec33f. Panning a compound cannot express the same placement for every inner channel.
	test("compound audio rejects each pan value atomically even when paired with a supported volume", () => {
		const doc = compoundDocument();
		for (let i = -8; i <= 8; i++) {
			for (const volume of [0, 0.5, 1]) {
				const r = apply(doc, "segment.set_audio", {
					segment_id: "outer",
					props: { pan: i / 8, volume },
				});
				expect(r.ok, JSON.stringify({ pan: i / 8, volume })).toBe(false);
				expect(r.errors[0]?.code).toBe("bad_params");
				expect(r.doc).toBe(doc);
			}
		}
	});

	test("a speed curve, a fade and volume keyframes are refused with a reason; a constant speed and the volume are not", () => {
		const doc = compoundDocument();
		expect(
			refusal(
				apply(doc, "segment.set_speed_curve", {
					segment_id: "outer",
					points: [
						{ x: 0, speed: 1 },
						{ x: 1, speed: 4 },
					],
				}),
			),
		).toBe(
			"bad_params: a compound segment plays at one constant speed (a curve would move its picture and its sound apart); use segment.set_speed",
		);
		expect(
			refusal(
				apply(doc, "segment.set_audio", {
					segment_id: "outer",
					props: { fade_in_us: 500_000 },
				}),
			),
		).toBe("bad_params: a compound segment has no fade_in_us");
		expect(
			refusal(
				apply(doc, "keyframe.set", {
					segment_id: "outer",
					prop: "volume",
					at_us: 0,
					value: 0.2,
				}),
			),
		).toBe("bad_params: volume is not animatable on a compound segment");
		expect(
			refusal(
				apply(doc, "segment.set_blend", {
					segment_id: "outer",
					props: { blend: "multiply" },
				}),
			),
		).toBe("bad_params: a compound segment has no blend");
		expect(
			refusal(
				apply(doc, "segment.set_speed", { segment_id: "outer", speed: 1 }),
			),
		).toBe("accepted");
		expect(
			refusal(
				apply(doc, "segment.set_audio", {
					segment_id: "outer",
					props: { volume: 0.25 },
				}),
			),
		).toBe("accepted");
	});

	test("특성 붙여넣기 leaves the compound asset's size and length alone (they are its inner timeline's)", () => {
		const doc = compoundDocument();
		const before = doc.assets.find((a) => a.kind === COMPOUND_KIND)?.props;
		const r = apply(doc, "segment.paste_attributes", {
			segment_id: "outer",
			props: { opacity: 0.3 },
			asset_props: { width: 1080, height: 1920, duration_us: 3_600_000 },
		});
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		expect(r.doc.assets.find((a) => a.kind === COMPOUND_KIND)?.props).toEqual(
			before as never,
		);
		expect(r.doc.tracks[0]?.segments[0]?.props.opacity).toBe(0.3);
	});
});

describe("the inner timeline is read only", () => {
	test("an asset only the inner timeline uses cannot be changed or deleted", () => {
		const doc = compoundDocument();
		expect(
			refusal(
				apply(doc, "asset.refresh_props", {
					asset_id: "asset-inner-a",
					props: { width: 360, height: 640 },
				}),
			),
		).toBe(
			'conflict: asset "asset-inner-a" is used only inside the 복합 조각 asset "asset-compound", whose inner timeline is read only',
		);
		expect(
			refusal(apply(doc, "asset.delete", { asset_id: "asset-inner-sound" })),
		).toBe(
			'conflict: asset "asset-inner-sound" is used inside the 복합 조각 asset "asset-compound", whose inner timeline is read only; delete the 조각 that use the compound instead',
		);
	});

	// #1368, 884d8a8c0. Removing a compound keeps exactly the media still referenced by outer tracks.
	test("removing a compound with any subset of its assets shared leaves all and only the shared assets", () => {
		const doc = compoundDocument();
		const owner = doc.assets.find((a) => a.timeline);
		if (!owner?.timeline) throw Error("missing inner timeline");
		const inner = owner.timeline.tracks.flatMap((t) => t.segments);
		for (let mask = 0; mask < 1 << inner.length; mask++) {
			const ids = new Set(
				inner.filter((_, i) => mask & (1 << i)).map((s) => s.asset_id),
			);
			const tracks = owner.timeline.tracks.map((t) => ({
				...t,
				id: `outer-${t.id}`,
				segments: t.segments
					.filter((s) => ids.has(s.asset_id))
					.map((s) => ({ ...s, id: `outside-${s.id}` })),
			}));
			const result = dropUnusedAssets({ ...doc, tracks }, [owner.id], {
				keepFiles: false,
			});
			expect(result.assets.map((a) => a.id).sort(), `mask ${mask}`).toEqual(
				[...ids].sort(),
			);
			expect(result.tracks).toEqual(tracks);
		}
	});

	test("inner 조각 are not reachable by id", () => {
		expect(
			refusal(
				apply(compoundDocument(), "segment.delete", { segment_id: "inner-a" }),
			),
		).toBe('not_found: segment "inner-a" does not exist');
	});

	test("a dropped compound asset takes the assets only its inner timeline used", () => {
		const doc = compoundDocument();
		const bare = { ...doc, tracks: [] };
		expect(
			dropUnusedAssets(bare, ["asset-compound"], { keepFiles: false }).assets,
		).toEqual([]);
		// imported files stay in the media bin as they do for any 조각 (KEEP_IMPORTED_FILES); the made text goes
		expect(
			dropUnusedAssets(bare, ["asset-compound"]).assets.map((a) => a.id),
		).toEqual(["asset-inner-a", "asset-inner-b", "asset-inner-sound"]);
		// an inner asset the document's own tracks use too stays
		const shared = {
			...bare,
			tracks: [
				{
					...(doc.tracks[0] as VideoDocument["tracks"][number]),
					segments: [
						{
							...(doc.tracks[0]
								?.segments[0] as VideoDocument["tracks"][number]["segments"][number]),
							kind: "video",
							asset_id: "asset-inner-a",
							props: {},
						},
					],
				},
			],
		};
		expect(
			dropUnusedAssets(shared, ["asset-compound"], {
				keepFiles: false,
			}).assets.map((a) => a.id),
		).toEqual(["asset-inner-a"]);
	});
});

test("a locked outer compound protects a text asset shared across nested timelines", () => {
	const doc = compoundDocument();
	const outer = doc.tracks[0]?.segments[0];
	const compound = doc.assets.find((a) => a.kind === COMPOUND_KIND);
	const innerText = compound?.timeline?.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.kind === "text");
	if (!outer || !compound || !innerText)
		throw new Error("invalid compound fixture");

	const nested = {
		...compound,
		id: "wrapper",
		timeline: { tracks: doc.tracks },
	};
	const locked = {
		...doc,
		assets: [...doc.assets, nested],
		tracks: [
			{
				...createTrack({
					id: "locked-track",
					type: "visual",
					layer: 0,
					segments: [
						{
							...outer,
							id: "wrapped",
							asset_id: nested.id,
							source: { in_us: 0, out_us: outer.duration_us },
						},
					],
				}),
				locked: true,
			},
			createTrack({
				id: "unlocked-track",
				type: "visual",
				layer: 1,
				segments: [{ ...innerText, id: "shared-text" }],
			}),
		],
	};
	expect(validateDocument(locked, runner.kinds)).toEqual([]);
	const edit = {
		type: "text.set_content",
		params: { segment_id: "shared-text", text: "changed" },
	};
	for (const actor of ["human", "ai"] as const) {
		const result = runner.apply(locked, edit, { actor });
		expect(result.errors[0]?.code).toBe("conflict");
		expect(result.doc).toBe(locked);
		expect(
			runner.apply(
				locked,
				[
					{
						type: "track.set",
						params: { track_id: "locked-track", locked: false },
					},
					edit,
				],
				{ actor },
			).ok,
		).toBe(true);
	}
});
