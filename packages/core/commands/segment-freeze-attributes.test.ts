import { expect, test } from "bun:test";
import {
	createDocument,
	findAsset,
	findSegment,
	type VideoDocument,
} from "../document/index.ts";
import { type DrawOp, Planner } from "../planner/index.ts";
import { comboPlacement } from "../templates/index.ts";
import {
	kinds,
	SHA,
	sampleDocument,
} from "../test/fixtures/sample-document.ts";
import { type Command, CommandRunner, createDefaultCommands } from "./index.ts";

function required<T>(value: T | undefined): T {
	if (value === undefined) throw new Error("fixture value missing");
	return value;
}

const runner = new CommandRunner(kinds, createDefaultCommands());
function apply(doc: VideoDocument, command: Command): VideoDocument {
	const result = runner.apply(doc, command);
	expect(result.errors).toEqual([]);
	if (!result.ok) throw new Error(JSON.stringify(result.errors));
	return result.doc;
}
test("attribute paste preserves each combo placement and paragraph identity", () => {
	let doc = createDocument({ name: "two combos" });
	for (const [at, ids] of [
		[0, ["a1", "a2"]],
		[4_000_000, ["b1", "b2"]],
	] as const)
		doc = apply(doc, {
			type: "text.insert_combo",
			params: { combo_id: "combo.headline", at_us: at, segment_ids: [...ids] },
		});
	const source = required(findSegment(doc, "a1")).segment;
	const before = comboPlacement(doc, "b1");
	doc = apply(doc, {
		type: "segment.paste_attributes",
		params: {
			segment_id: "b1",
			props: source.props,
			asset_props: required(findAsset(doc, source.asset_id)).props,
		},
	});
	expect(comboPlacement(doc, "b1")).toEqual(before);
	expect(
		required(comboPlacement(doc, "a1")).paragraphs.map((p) => p.segment_id),
	).toEqual(["a1", "a2"]);
});
for (const animation of [false, true])
	test(`freeze keeps evaluated frame and crop, animation=${animation}`, () => {
		const base = sampleDocument();
		const track = required(base.tracks[0]);
		const original = required(track.segments[0]);
		const doc: VideoDocument = {
			...base,
			slots: [],
			tracks: [
				{
					...track,
					segments: [
						{
							...original,
							props: {
								...original.props,
								crop_left: 0.25,
								flip_x: true,
								...(animation ? { animation_combo: "pulse" } : {}),
							},
							keyframes: {
								opacity: [
									{ at_us: 0, value: 0.2, interp: "linear" },
									{ at_us: 2_000_000, value: 1, interp: "linear" },
								],
								scale_y: [
									{ at_us: 0, value: 1, interp: "linear" },
									{ at_us: 2_000_000, value: 2, interp: "linear" },
								],
								x: [
									{ at_us: 0, value: 0, interp: "linear" },
									{ at_us: 2_000_000, value: 1, interp: "linear" },
								],
								rotation: [
									{ at_us: 0, value: 0, interp: "linear" },
									{ at_us: 2_000_000, value: 90, interp: "linear" },
								],
							},
						},
					],
				},
			],
		};
		const before = required(new Planner(doc).frame(15).ops[0]);
		const next = apply(doc, {
			type: "segment.freeze",
			params: {
				segment_id: original.id,
				at_us: 500_000,
				id: "still",
				asset: {
					id: "stillasset",
					kind: "image",
					source: { root: "project", path: "frame.png", sha256: SHA },
					props: { width: 1920, height: 1080 },
				},
			},
		});
		const view = (op: DrawOp | undefined) => {
			if (!op || (op.kind !== "video" && op.kind !== "image"))
				throw new Error("expected picture");
			return {
				dst: op.dst,
				clip: op.clip,
				matrix: op.matrix,
				opacity: op.opacity,
			};
		};
		expect(view(new Planner(next).frame(15).ops[0])).toEqual(view(before));
		expect(view(new Planner(next).frame(60).ops[0])).toEqual(view(before));
	});

// V1 ac2fc0a07: a held picture's display duration remains independent of source trim when the appearance changes.
test("appearance edits to a generated freeze preserve its chosen hold length and the original video's source window", () => {
	const sample = sampleDocument();
	const track = required(sample.tracks[0]);
	const clip = required(track.segments[0]);
	const base = {
		...sample,
		slots: [],
		tracks: [{ ...track, segments: [clip] }],
	};
	for (const at of [200_000, 500_000, 1_700_000]) {
		for (const duration of [1, 101_001, 2_800_000]) {
			const frozen = apply(base, {
				type: "segment.freeze",
				params: {
					segment_id: clip.id,
					at_us: at,
					id: "still",
					new_id: "rest",
					duration_us: duration,
					asset: {
						id: "frame",
						kind: "image",
						source: { root: "project", path: "frame.png", sha256: SHA },
						props: { width: 1920, height: 1080 },
					},
				},
			});
			const changed = apply(frozen, {
				type: "segment.set_transform",
				params: { segment_id: "still", props: { opacity: 0.55, x: 0.2 } },
			});
			const still = required(findSegment(changed, "still")).segment;
			expect([still.at_us, still.duration_us]).toEqual([at, duration]);
			const right = required(findSegment(changed, "rest")).segment;
			expect(right.at_us).toBe(at + duration);
			expect(right.source?.out_us).toBe(clip.source?.out_us as number);
			expect(required(findSegment(changed, clip.id)).segment.source).toEqual(
				required(findSegment(frozen, clip.id)).segment.source,
			);
		}
	}
});

test("freeze refuses an animated position outside stored bounds without changing the document", () => {
	const base = sampleDocument();
	const track = required(base.tracks[0]);
	const original = required(track.segments[0]);
	const doc: VideoDocument = {
		...base,
		slots: [],
		tracks: [
			{
				...track,
				segments: [
					{
						...original,
						// at the far edge of the position range (kinds VISUAL_FIELDS), so the animation pushes it past
						props: { ...original.props, x: 10, animation_in: "from_right" },
					},
				],
			},
		],
	};
	const result = runner.apply(doc, {
		type: "segment.freeze",
		params: {
			segment_id: original.id,
			at_us: 100_000,
			id: "still",
			asset: {
				id: "stillasset",
				kind: "image",
				source: { root: "project", path: "frame.png", sha256: SHA },
				props: { width: 1920, height: 1080 },
			},
		},
	});
	expect(result.ok).toBe(false);
	expect(result.doc).toBe(doc);
	expect(result.errors[0]).toMatchObject({
		code: "conflict",
		path: "params.at_us",
	});
	expect(result.errors[0]?.message).toContain("animated x cannot be stored");
});
