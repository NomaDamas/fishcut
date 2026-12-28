import { describe, expect, test } from "bun:test";
import {
	type Asset,
	createAsset,
	createSegment,
	createTrack,
	ErrorSink,
	type Segment,
	type TrackType,
	type ValidationError,
	validateDocument,
} from "../document/index.ts";
import { sampleDocument } from "../test/fixtures/sample-document.ts";
import {
	checkProps,
	createDefaultKinds,
	type Field,
	type FieldSchema,
	Kind,
	KindRegistry,
	VISUAL_FIELDS,
} from "./index.ts";

test("field validation keeps schema and error order across edits to a custom declaration", () => {
	const fields: Record<string, Field> = {
		count: { type: "number", integer: true, max: 1, description: "Count" },
	};
	const props = { extra: true, count: 2.5 };
	const errors = () =>
		checkProps(fields, props, "props").map((e) => [e.path, e.code]);
	expect(errors()).toEqual([
		["props.extra", "unknown_field"],
		["props.count", "bad_value"],
		["props.count", "out_of_range"],
	]);
	fields.extra = { type: "boolean", description: "Extra" };
	fields.count = { type: "number", description: "Count" };
	fields.name = { type: "string", description: "Name" };
	expect(errors()).toEqual([["props.name", "missing_field"]]);
});

/** A kind defined outside the package: registering it is the whole change. */
class ShapeKind extends Kind {
	readonly id: string = "shape";
	readonly label = "Shape";
	readonly tracks: readonly TrackType[] = ["visual"];
	readonly segmentFields: FieldSchema = {
		...VISUAL_FIELDS,
		corner: {
			type: "number",
			default: 0,
			min: 0,
			max: 1,
			animatable: true,
			description: "Corner radius",
		},
	};
	readonly assetFields: FieldSchema = {
		shape: {
			type: "enum",
			values: ["rect", "ellipse"],
			default: "rect",
			description: "Outline",
		},
		color: {
			type: "string",
			default: "#000000",
			pattern: "#[0-9A-F]{6}",
			description: "Fill",
		},
	};

	protected override checkSegment(
		segment: Segment,
		asset: Asset,
		_t: TrackType,
		path: string,
	): ValidationError[] {
		const sink = new ErrorSink();
		if (asset.props.shape === "ellipse" && segment.props.corner !== 0)
			sink.add(`${path}.props.corner`, "bad_value", "ellipses have no corners");
		return sink.errors;
	}
}

describe("kind registry", () => {
	test("ships video, image, audio, text, solid, adjustment, placeholder, reference, capcut and compound", () => {
		expect(
			createDefaultKinds()
				.list()
				.map((k) => k.id),
		).toEqual([
			"video",
			"image",
			"audio",
			"text",
			"solid",
			"adjustment",
			"placeholder",
			"reference",
			"capcut",
			"compound",
		]);
	});

	test("refuses duplicate and malformed ids", () => {
		const r = createDefaultKinds();
		expect(() => r.register(new ShapeKind())).not.toThrow();
		expect(() => r.register(new ShapeKind())).toThrow(/already registered/);
		class Bad extends ShapeKind {
			override readonly id = "Bad Kind";
		}
		expect(() => new KindRegistry().register(new Bad())).toThrow(/must match/);
	});

	test("a registered kind is validated by the unchanged document validator", () => {
		const kinds = createDefaultKinds().register(new ShapeKind());
		const base = sampleDocument();
		const mat = createAsset(kinds, {
			id: "asset_box",
			kind: "shape",
			props: { shape: "ellipse" },
		});
		const seg = createSegment(kinds, {
			id: "seg_box",
			kind: "shape",
			asset_id: "asset_box",
			at_us: 0,
			duration_us: 1000,
		});
		const doc = {
			...base,
			assets: [...base.assets, mat],
			tracks: [
				...base.tracks,
				createTrack({
					id: "trk_box",
					type: "visual",
					layer: 3,
					segments: [seg],
				}),
			],
		};
		expect(validateDocument(doc, kinds)).toEqual([]);
		// without the registration the same document has an unknown kind
		expect(
			validateDocument(doc, createDefaultKinds()).map((e) => e.code),
		).toEqual(["unknown_kind", "unknown_kind"]);
		// the kind's own rule runs after its declared fields pass
		const cornered = {
			...doc,
			tracks: [
				...base.tracks,
				createTrack({
					id: "trk_box",
					type: "visual",
					layer: 3,
					segments: [{ ...seg, props: { ...seg.props, corner: 0.5 } }],
				}),
			],
		};
		expect(
			validateDocument(cornered, kinds).map((e) => `${e.code} ${e.path}`),
		).toEqual(["bad_value tracks[3].segments[0].props.corner"]);
		// declared fields drive keyframes and edited markers too
		const animated = {
			...doc,
			tracks: [
				...base.tracks,
				createTrack({
					id: "trk_box",
					type: "visual",
					layer: 3,
					segments: [
						{
							...seg,
							keyframes: {
								corner: [{ at_us: 0, value: 0, interp: "linear" as const }],
							},
							edited: { "props.corner": true as const },
						},
					],
				}),
			],
		};
		expect(validateDocument(animated, kinds)).toEqual([]);
	});
});

describe("kind classes", () => {
	const kinds = createDefaultKinds();

	test("own their defaults and declarations", () => {
		const text = kinds.get("text");
		expect(text?.assetDefaults()).toMatchObject({
			text: "",
			font_family: "Pretendard",
			align: "center",
			stroke_width: 0,
		});
		expect(text?.isAnimatable("opacity")).toBe(true);
		expect(kinds.get("audio")?.isAnimatable("volume")).toBe(true);
		expect(kinds.get("audio")?.isAnimatable("x")).toBe(false);
		expect(kinds.get("video")?.hasField("fade_in_us")).toBe(true);
		expect(kinds.get("video")?.isAnimatable("fade_in_us")).toBe(false);
		expect(kinds.get("image")?.hasField("volume")).toBe(false);
		expect(kinds.get("text")?.hasField("toString")).toBe(false);
	});

	test("describe their fields as plain JSON for the inspector and the AI", () => {
		const described = kinds.describe();
		expect(JSON.parse(JSON.stringify(described))).toEqual(described);
		const video = kinds.get("video")?.describe() as {
			segmentFields: Record<string, unknown>;
			timed: boolean;
		};
		expect(video.timed).toBe(true);
		expect(video.segmentFields.x).toMatchObject({
			type: "number",
			min: -10,
			max: 10,
			animatable: true,
		});
	});

	test("text needs a stroke colour when it has a stroke", () => {
		const base = sampleDocument();
		const title = base.assets[1] as Asset;
		const doc = {
			...base,
			assets: [
				base.assets[0],
				{ ...title, props: { ...title.props, stroke_width: 4 } },
				base.assets[2],
			],
		};
		expect(
			validateDocument(doc, kinds).map((e) => `${e.code} ${e.path}`),
		).toEqual(["missing_field assets[1].props.stroke_color"]);
		const colored = {
			...doc,
			assets: [
				base.assets[0],
				{
					...title,
					props: { ...title.props, stroke_width: 4, stroke_color: "#000000" },
				},
				base.assets[2],
			],
		};
		expect(validateDocument(colored, kinds)).toEqual([]);
		const badColor = {
			...doc,
			assets: [
				base.assets[0],
				{ ...title, props: { ...title.props, color: "white" } },
				base.assets[2],
			],
		};
		expect(validateDocument(badColor, kinds).map((e) => e.code)).toEqual([
			"bad_value",
		]);
	});
});
