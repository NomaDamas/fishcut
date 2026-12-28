import { describe, expect, test } from "bun:test";
import {
	kinds,
	PROJECT_ID,
	SHA,
	sampleDocument,
} from "../test/fixtures/sample-document.ts";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	DOCUMENT_SCHEMA,
	DOCUMENT_VERSION,
	deepFreeze,
	documentDuration,
	findSegment,
	hashDocument,
	parseDocument,
	serializeDocument,
	type ValidationError,
	validateDocument,
	visualTracksInDrawOrder,
} from "./index.ts";

/** Copy the sample and set one value by a dotted path ("tracks.0.segments.1.at_us"); `undefined` deletes. */
function variant(
	path: string,
	value: unknown,
	base: unknown = sampleDocument(),
): unknown {
	const doc = structuredClone(base) as Record<string, unknown>;
	const keys = path.split(".");
	const last = keys.pop() as string;
	let node: Record<string, unknown> = doc;
	for (const k of keys) node = node[k] as Record<string, unknown>;
	if (value === undefined) delete node[last];
	else node[last] = value;
	return doc;
}

function codes(errors: readonly ValidationError[]): string[] {
	return errors.map((e) => `${e.code} ${e.path}`);
}

function errorsOf(doc: unknown): string[] {
	return codes(validateDocument(doc, kinds));
}

describe("construction", () => {
	test("an empty document is valid and has a project UUID", () => {
		const doc = createDocument({ name: "empty" });
		expect(doc.schema).toBe(DOCUMENT_SCHEMA);
		expect(doc.version).toBe(DOCUMENT_VERSION);
		expect(doc.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(createDocument({ name: "other" }).id).not.toBe(doc.id);
		expect(doc.canvas).toEqual({
			width: 1080,
			height: 1920,
			fps: { num: 30, den: 1 },
		});
		expect(errorsOf(doc)).toEqual([]);
	});

	test("the sample document is valid", () => {
		expect(errorsOf(sampleDocument())).toEqual([]);
	});

	test("constructors fill kind defaults and only the fields they were given", () => {
		const seg = createSegment(kinds, {
			kind: "video",
			asset_id: "m",
			at_us: 0,
			duration_us: 1000,
		});
		expect(seg.timing).toBe("estimated");
		expect(seg.source).toEqual({ in_us: 0, out_us: 1000 });
		expect(seg.props).toEqual({
			x: 0,
			y: 0,
			scale_x: 1,
			scale_y: 1,
			rotation: 0,
			opacity: 1,
			volume: 1,
			fade_in_us: 0,
			fade_out_us: 0,
		});
		expect("anchors" in seg || "keyframes" in seg || "edited" in seg).toBe(
			false,
		);
		const text = createSegment(kinds, {
			kind: "text",
			asset_id: "m",
			at_us: 0,
			duration_us: 1,
		});
		expect("source" in text).toBe(false);
		const audio = createTrack({ type: "audio" });
		expect("layer" in audio).toBe(false);
		expect(() => createTrack({ type: "visual" })).toThrow(/layer/);
		expect(() => createAsset(kinds, { kind: "hologram" })).toThrow(
			/not registered/,
		);
	});

	test("queries read the derived duration, segments and draw order", () => {
		const doc = sampleDocument();
		expect(documentDuration(doc)).toBe(4_000_000);
		expect(findSegment(doc, "seg_clip_b")?.index).toBe(1);
		expect(findSegment(doc, "seg_title")?.track.id).toBe("trk_text");
		expect(findSegment(doc, "nope")).toBeUndefined();
		expect(visualTracksInDrawOrder(doc).map((t) => t.id)).toEqual([
			"trk_main",
			"trk_text",
		]);
	});

	test("a frozen document still validates (the data is plain and immutable by convention)", () => {
		const doc = deepFreeze(sampleDocument());
		expect(Object.isFrozen(doc.tracks[0]?.segments[0]?.props)).toBe(true);
		expect(errorsOf(doc)).toEqual([]);
	});
});

describe("JSON round trip", () => {
	test("serialize -> parse gives an equal document with an equal hash", () => {
		const doc = sampleDocument();
		const text = serializeDocument(doc);
		const parsed = parseDocument(text, { kinds });
		if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
		expect(parsed).toEqual({ ok: true, doc });
		expect(hashDocument(parsed.doc)).toBe(hashDocument(doc));
		expect(serializeDocument(parsed.doc)).toBe(text);
		expect(text.endsWith("\n")).toBe(true);
	});

	test("the hash ignores key order and changes with content", () => {
		const doc = sampleDocument();
		const reordered = Object.fromEntries(
			Object.entries(doc).reverse(),
		) as unknown as typeof doc;
		expect(Object.keys(reordered)[0]).toBe("script");
		expect(hashDocument(reordered)).toBe(hashDocument(doc));
		expect(hashDocument({ ...doc })).toBe(hashDocument(doc));
		expect(hashDocument({ ...doc, name: "renamed" })).not.toBe(
			hashDocument(doc),
		);
	});

	test("a document of another version is refused with one error naming its version and the version read (#1973)", () => {
		const read = (value: unknown) =>
			parseDocument(JSON.stringify(value), { kinds });
		const doc = sampleDocument();
		for (const version of [1, 14, DOCUMENT_VERSION - 1])
			expect(read({ ...doc, version })).toEqual({
				ok: false,
				errors: [
					{
						path: "version",
						code: "version",
						message: `document version ${version} is older than this build (${DOCUMENT_VERSION}); Fishcut no longer opens documents saved before version ${DOCUMENT_VERSION}`,
					},
				],
			});
		const newer = read({ ...doc, version: DOCUMENT_VERSION + 1 });
		expect(!newer.ok && newer.errors).toHaveLength(1);
		expect(!newer.ok && newer.errors[0]?.message).toMatch(
			/newer than this build/,
		);
		for (const version of ["1", 0, 1.5, undefined])
			expect(read({ ...doc, version })).toEqual({
				ok: false,
				errors: [
					{
						path: "version",
						code: "version",
						message: "version must be a positive integer",
					},
				],
			});
		expect(read("doc")).toMatchObject({
			ok: false,
			errors: [{ path: "", code: "bad_type" }],
		});
	});

	test("bad JSON and invalid documents are refused with structured errors", () => {
		const bad = parseDocument("{", { kinds });
		expect(bad.ok).toBe(false);
		if (!bad.ok) expect(bad.errors[0]?.code).toBe("bad_json");
		const invalid = parseDocument(
			JSON.stringify(variant("tracks.0.segments.0.at_us", -5)),
			{ kinds },
		);
		expect(invalid.ok).toBe(false);
		if (!invalid.ok)
			expect(invalid.errors[0]).toMatchObject({
				path: "tracks[0].segments[0].at_us",
				code: "bad_time",
			});
	});
});

describe("validation", () => {
	// #563, ffc681794: audio source windows stay bounded by the media file. The current document
	// uses one canvas frame of rounding tolerance, including non-integer frame rates.
	test("the permitted end of a narration source is exactly one rounded frame beyond its asset duration", () => {
		const sample = sampleDocument();
		for (const fps of [
			{ num: 24, den: 1 },
			{ num: 30, den: 1 },
			{ num: 60, den: 1 },
			{ num: 30000, den: 1001 },
		]) {
			const frame = Math.ceil((1_000_000 * fps.den) / fps.num);
			for (const extra of [-1, 0, 1, frame - 1, frame, frame + 1, 2 * frame]) {
				const doc = {
					...sample,
					canvas: { ...sample.canvas, fps },
					tracks: sample.tracks.map((t) => ({
						...t,
						segments: t.segments.map((s) =>
							s.id === "seg_voice"
								? {
										...s,
										source: { in_us: 500_000, out_us: 4_000_000 + extra },
									}
								: s,
						),
					})),
				};
				const failures = validateDocument(doc, kinds).map((x) => x.code);
				expect(failures, JSON.stringify({ fps, extra })).toEqual(
					extra > frame ? ["bad_source"] : [],
				);
			}
		}
	});

	test("times must be integer microseconds, positive durations, no overlap on a track", () => {
		expect(errorsOf(variant("tracks.0.segments.0.at_us", 1.5))).toEqual([
			"bad_time tracks[0].segments[0].at_us",
		]);
		expect(errorsOf(variant("tracks.0.segments.0.duration_us", 0))).toEqual([
			"bad_time tracks[0].segments[0].duration_us",
		]);
		expect(errorsOf(variant("tracks.0.segments.1.at_us", 1_999_999))).toEqual([
			"overlap tracks[0].segments[1]",
		]);
		// touching is fine
		expect(errorsOf(variant("tracks.0.segments.1.at_us", 2_000_000))).toEqual(
			[],
		);
		expect(
			errorsOf(
				variant("tracks.0.segments.0.source", {
					in_us: 9_000_000,
					out_us: 11_000_000,
				}),
			),
		).toEqual(["bad_source tracks[0].segments[0].source.out_us"]);
		expect(
			errorsOf(variant("tracks.0.segments.0.source", { in_us: 3, out_us: 3 })),
		).toEqual(["bad_source tracks[0].segments[0].source"]);
		// CapCut ends a source range up to one frame (canvas fps 30: 33,334 us) past the media length and draws it; one
		// frame past the end is valid, one microsecond more is not (#1330)
		expect(
			errorsOf(
				variant("tracks.0.segments.0.source", {
					in_us: 9_000_000,
					out_us: 10_033_334,
				}),
			),
		).toEqual([]);
		expect(
			errorsOf(
				variant("tracks.0.segments.0.source", {
					in_us: 9_000_000,
					out_us: 10_033_335,
				}),
			),
		).toEqual(["bad_source tracks[0].segments[0].source.out_us"]);
		expect(errorsOf(variant("tracks.0.segments.0.source", undefined))).toEqual([
			"missing_field tracks[0].segments[0].source",
		]);
		expect(
			errorsOf(variant("tracks.1.segments.0.source", { in_us: 0, out_us: 1 })),
		).toEqual(["bad_source tracks[1].segments[0].source"]);
	});

	// 283b51f90 (#1330): the tolerated source overrun belongs to the document's frame rate.
	test("source end tolerance follows the canvas even for fractional rates", () => {
		for (const fps of [
			{ num: 24, den: 1 },
			{ num: 25, den: 1 },
			{ num: 60, den: 1 },
			{ num: 24000, den: 1001 },
			{ num: 30000, den: 1001 },
			{ num: 60000, den: 1001 },
		]) {
			const base = variant("canvas.fps", fps);
			const oneFrame = Math.ceil((1_000_000 * fps.den) / fps.num);
			for (const extra of [
				0,
				1,
				Math.floor(oneFrame / 2),
				oneFrame - 1,
				oneFrame,
				oneFrame + 1,
				oneFrame * 2,
			]) {
				const errors = errorsOf(
					variant(
						"tracks.0.segments.0.source",
						{ in_us: 9_000_000, out_us: 10_000_000 + extra },
						base,
					),
				);
				expect(errors, JSON.stringify({ fps, extra })).toEqual(
					extra <= oneFrame
						? []
						: ["bad_source tracks[0].segments[0].source.out_us"],
				);
			}
		}
	});

	test("positions may leave the canvas up to 10 half sizes and the other declared ranges hold", () => {
		// CapCut drafts place pictures off the canvas (x = -1.8 in a real draft)
		expect(errorsOf(variant("tracks.0.segments.0.props.x", 1.8))).toEqual([]);
		expect(errorsOf(variant("tracks.0.segments.0.props.x", 10.5))).toEqual([
			"out_of_range tracks[0].segments[0].props.x",
		]);
		expect(errorsOf(variant("tracks.0.segments.0.props.scale_x", 0))).toEqual([
			"out_of_range tracks[0].segments[0].props.scale_x",
		]);
		expect(
			errorsOf(variant("tracks.0.segments.0.props.opacity", -0.1)),
		).toEqual(["out_of_range tracks[0].segments[0].props.opacity"]);
		expect(errorsOf(variant("tracks.0.segments.0.props.x", "left"))).toEqual([
			"bad_type tracks[0].segments[0].props.x",
		]);
		expect(errorsOf(variant("tracks.0.segments.0.props.x", undefined))).toEqual(
			["missing_field tracks[0].segments[0].props.x"],
		);
		expect(errorsOf(variant("tracks.0.segments.0.props.blur", 3))).toEqual([
			"unknown_field tracks[0].segments[0].props.blur",
		]);
		expect(
			errorsOf(variant("tracks.2.segments.0.props.fade_in_us", 3_900_000)),
		).toEqual(["bad_value tracks[2].segments[0].props"]);
	});

	test("visual tracks need a unique integer layer; audio tracks have none", () => {
		expect(errorsOf(variant("tracks.1.layer", 0))).toEqual([
			"duplicate_layer tracks[1].layer",
		]);
		expect(errorsOf(variant("tracks.1.layer", undefined))).toEqual([
			"missing_layer tracks[1].layer",
		]);
		expect(errorsOf(variant("tracks.1.layer", 0.5))).toEqual([
			"bad_value tracks[1].layer",
		]);
		expect(errorsOf(variant("tracks.2.layer", 3))).toEqual([
			"bad_value tracks[2].layer",
		]);
		// negative layers are fine (below layer 0)
		expect(errorsOf(variant("tracks.1.layer", -1))).toEqual([]);
	});

	test("kinds must be registered and fit the track and the asset", () => {
		expect(errorsOf(variant("tracks.0.segments.0.kind", "hologram"))).toEqual([
			"unknown_kind tracks[0].segments[0].kind",
		]);
		expect(errorsOf(variant("assets.1.kind", "hologram"))).toContain(
			"unknown_kind assets[1].kind",
		);
		expect(
			errorsOf(
				variant("tracks.2.type", "visual", variant("tracks.2.layer", 5)),
			),
		).toEqual(["wrong_track tracks[2].segments[0].kind"]);
		expect(
			errorsOf(variant("tracks.0.segments.0.asset_id", "asset_voice")),
		).toEqual(["kind_mismatch tracks[0].segments[0].asset_id"]);
	});

	test("references must point at existing nodes", () => {
		expect(
			errorsOf(variant("tracks.0.segments.0.asset_id", "asset_gone")),
		).toEqual(["dangling_ref tracks[0].segments[0].asset_id"]);
		expect(
			errorsOf(variant("tracks.1.segments.0.anchors.start.word_id", "w_9")),
		).toEqual(["dangling_ref tracks[1].segments[0].anchors.start.word_id"]);
		expect(
			errorsOf(variant("slots.0.targets.0.segment_id", "seg_gone")),
		).toEqual(["dangling_ref slots[0].targets[0].segment_id"]);
		expect(errorsOf(variant("slots.0.targets.0.field", "props.blur"))).toEqual([
			"bad_slot slots[0].targets[0].field",
		]);
		expect(errorsOf(variant("slots.0.targets", []))).toEqual([
			"bad_slot slots[0].targets",
		]);
	});

	test("a language version's language and source record (#682)", () => {
		const source = {
			document_id: PROJECT_ID,
			path: "/videos/ko",
			revision: 12,
			document_hash: SHA,
			language: "ko",
		};
		const doc = variant("derived_from", source, variant("language", "en"));
		expect(errorsOf(doc)).toEqual([]);
		expect(errorsOf(variant("language", "en-us"))).toEqual([]);
		expect(errorsOf(variant("language", "English"))).toEqual([
			"bad_value language",
		]);
		expect(
			errorsOf(variant("derived_from", { ...source, revision: -1 })),
		).toEqual(["bad_value derived_from.revision"]);
		expect(
			errorsOf(variant("derived_from", { ...source, document_hash: "x" })),
		).toEqual(["bad_locator derived_from.document_hash"]);
		expect(
			errorsOf(variant("derived_from", { ...source, document_id: "nope" })),
		).toEqual(["bad_id derived_from.document_id"]);
		expect(errorsOf(variant("derived_from", { ...source, extra: 1 }))).toEqual([
			"unknown_field derived_from.extra",
		]);
	});

	test("ids are unique across the whole document", () => {
		expect(errorsOf(variant("tracks.1.segments.0.id", "seg_clip_a"))).toContain(
			"duplicate_id tracks[1].segments[0].id",
		);
		// assets are read before tracks, so the later track is the duplicate
		expect(errorsOf(variant("assets.2.id", "trk_main"))).toContain(
			"duplicate_id tracks[0].id",
		);
		expect(errorsOf(variant("tracks.0.id", "has space"))).toEqual([
			"bad_id tracks[0].id",
		]);
		expect(errorsOf(variant("id", "not-a-uuid"))).toEqual(["bad_id id"]);
	});

	test("UI state and other unknown fields are refused at every level", () => {
		expect(errorsOf(variant("selection", ["seg_clip_a"]))).toEqual([
			"unknown_field selection",
		]);
		expect(errorsOf(variant("tracks.0.collapsed", true))).toEqual([
			"unknown_field tracks[0].collapsed",
		]);
		expect(errorsOf(variant("tracks.0.segments.0.selected", true))).toEqual([
			"unknown_field tracks[0].segments[0].selected",
		]);
		expect(errorsOf(variant("assets.0.thumbnail", "x.png"))).toEqual([
			"unknown_field assets[0].thumbnail",
		]);
	});

	test("assets keep a portable, pinned locator and a provenance", () => {
		expect(
			errorsOf(variant("assets.0.source.path", "/home/me/clip.mp4")),
		).toEqual(["bad_locator assets[0].source.path"]);
		expect(
			errorsOf(variant("assets.0.source.path", "media/../../clip.mp4")),
		).toEqual(["bad_locator assets[0].source.path"]);
		expect(errorsOf(variant("assets.0.source.path", "C:/clip.mp4"))).toEqual([
			"bad_locator assets[0].source.path",
		]);
		expect(errorsOf(variant("assets.0.source.sha256", "ABC"))).toEqual([
			"bad_locator assets[0].source.sha256",
		]);
		expect(errorsOf(variant("assets.0.source", undefined))).toEqual([
			"missing_field assets[0].source",
		]);
		expect(
			errorsOf(variant("assets.2.provenance.recipe_hash", "short")),
		).toEqual(["bad_value assets[2].provenance.recipe_hash"]);
		expect(errorsOf(variant("assets.0.props.duration_us", undefined))).toEqual([
			"missing_field assets[0].props.duration_us",
		]);
	});

	test("keyframes: animatable props only, increasing times inside the segment, declared value range", () => {
		const k = "tracks.1.segments.0.keyframes.opacity";
		expect(errorsOf(variant(`${k}.1.at_us`, 0))).toEqual([
			`bad_keyframe tracks[1].segments[0].keyframes.opacity[1].at_us`,
		]);
		expect(errorsOf(variant(`${k}.1.at_us`, 2_000_000))).toEqual([
			`bad_keyframe tracks[1].segments[0].keyframes.opacity[1].at_us`,
		]);
		expect(errorsOf(variant(`${k}.1.value`, 2))).toEqual([
			`out_of_range tracks[1].segments[0].keyframes.opacity[1].value`,
		]);
		expect(errorsOf(variant(`${k}.1.interp`, "ease"))).toEqual([
			`bad_keyframe tracks[1].segments[0].keyframes.opacity[1].interp`,
		]);
		expect(errorsOf(variant(`${k}.0.bezier`, [1.5, 0, 0, 1]))).toEqual([
			`bad_keyframe tracks[1].segments[0].keyframes.opacity[0].bezier`,
		]);
		expect(errorsOf(variant(`${k}.1.bezier`, [0, 0, 1, 1]))).toEqual([
			`bad_keyframe tracks[1].segments[0].keyframes.opacity[1].bezier`,
		]);
		expect(
			errorsOf(
				variant("tracks.1.segments.0.keyframes.volume", [
					{ at_us: 0, value: 1, interp: "linear" },
				]),
			),
		).toEqual(["bad_keyframe tracks[1].segments[0].keyframes.volume"]);
	});

	test("timing flag and edited markers", () => {
		const doc = sampleDocument();
		expect(doc.tracks[0]?.segments[0]?.timing).toBe("estimated");
		expect(doc.tracks[2]?.segments[0]?.timing).toBe("measured");
		expect(errorsOf(variant("tracks.0.segments.0.timing", "guessed"))).toEqual([
			"bad_value tracks[0].segments[0].timing",
		]);
		expect(errorsOf(variant("tracks.0.segments.0.timing", undefined))).toEqual([
			"missing_field tracks[0].segments[0].timing",
		]);
		expect(
			errorsOf(
				variant("tracks.0.segments.0.edited", {
					at_us: true,
					"props.volume": true,
					"keyframes.x": true,
				}),
			),
		).toEqual([]);
		expect(
			errorsOf(variant("tracks.1.segments.0.edited", { "props.volume": true })),
		).toEqual(["bad_edited tracks[1].segments[0].edited.props.volume"]);
		expect(
			errorsOf(variant("tracks.1.segments.0.edited", { "props.y": false })),
		).toEqual(["bad_edited tracks[1].segments[0].edited.props.y"]);
	});

	test("a non-object, wrong schema or wrong version is reported, never thrown", () => {
		expect(errorsOf(null)).toEqual(["bad_type "]);
		expect(errorsOf([])).toEqual(["bad_type "]);
		expect(errorsOf(variant("schema", "shorts-edit/1"))).toEqual([
			"schema schema",
		]);
		expect(errorsOf(variant("version", DOCUMENT_VERSION + 1))).toEqual([
			"version version",
		]);
		expect(errorsOf(variant("tracks", "none"))).toContain("bad_type tracks");
		expect(
			errorsOf({
				schema: DOCUMENT_SCHEMA,
				version: DOCUMENT_VERSION,
				id: PROJECT_ID,
			}),
		).toEqual([
			"missing_field name",
			"missing_field canvas",
			"missing_field script",
			"missing_field assets",
			"missing_field tracks",
			"missing_field slots",
		]);
	});

	test("a generated cut can show a placeholder in its own segment while it renders", () => {
		const base = sampleDocument();
		const placeholder = createAsset(kinds, {
			id: "asset_cut_pending",
			kind: "placeholder",
			props: {
				for_kind: "video",
				label: "shot_02",
				expected_duration_us: 3_000_000,
			},
			provenance: {
				provider: "3d.blender-unity",
				recipe_hash: SHA,
				job_id: "job_1",
			},
		});
		const withPlaceholder = {
			...base,
			assets: [...base.assets, placeholder],
		};
		// the existing video segment keeps its kind and edits and points at the placeholder
		expect(
			errorsOf(
				variant(
					"tracks.0.segments.0.asset_id",
					"asset_cut_pending",
					withPlaceholder,
				),
			),
		).toEqual([]);
		// source range is checked against the expected length
		expect(
			errorsOf(
				variant(
					"tracks.0.segments.1.asset_id",
					"asset_cut_pending",
					withPlaceholder,
				),
			),
		).toEqual(["bad_source tracks[0].segments[1].source.out_us"]);
		// a placeholder for video cannot stand in for audio
		expect(
			errorsOf(
				variant(
					"tracks.2.segments.0.asset_id",
					"asset_cut_pending",
					withPlaceholder,
				),
			),
		).toEqual(["kind_mismatch tracks[2].segments[0].asset_id"]);
		// a placeholder needs the job provenance
		expect(
			errorsOf(variant("assets.3.provenance", undefined, withPlaceholder)),
		).toEqual(["missing_field assets[3].provenance"]);
		// a new insert can be a placeholder segment on the matching track type
		const seg = createSegment(kinds, {
			id: "seg_pending",
			kind: "placeholder",
			asset_id: "asset_cut_pending",
			at_us: 0,
			duration_us: 1,
		});
		const onAudio = variant("tracks.2.segments", [seg], withPlaceholder);
		expect(errorsOf(onAudio)).toEqual([
			"wrong_track tracks[2].segments[0].kind",
		]);
		const onVisual = variant(
			"tracks",
			[
				...withPlaceholder.tracks,
				createTrack({
					id: "trk_3d",
					type: "visual",
					layer: 5,
					segments: [seg],
				}),
			],
			withPlaceholder,
		);
		expect(errorsOf(onVisual)).toEqual([]);
	});
});

test("a segment must have an exactly representable timeline end", () => {
	const lastSafe = Number.MAX_SAFE_INTEGER;
	const doc = variant("tracks.0.segments.1.duration_us", 2);
	const at = (n: number) =>
		JSON.stringify(variant("tracks.0.segments.1.at_us", n, doc));
	expect(parseDocument(at(lastSafe - 2), { kinds }).ok).toBe(true);
	const overflow = parseDocument(at(lastSafe), { kinds });
	expect(overflow.ok ? [] : codes(overflow.errors)).toEqual([
		"bad_time tracks[0].segments[1].duration_us",
	]);
});

describe("persisted source clock", () => {
	const field = "tracks.0.segments.0.source_clock";
	const parent = {
		source: { in_us: 0, out_us: 4_000_000 },
		duration_us: 4_000_000,
		offset_us: 1_000_000,
	};
	const constantColumn = [
		{ at_us: 0, value: 1, interp: "linear" },
		{ at_us: 4_000_000, value: 1, interp: "linear" },
	] as const;
	test("a valid clock round-trips and outward trims may start before or finish after the parent", () => {
		for (const clock of [
			parent,
			{ ...parent, speed: constantColumn },
			{
				source: { in_us: 2_000_000, out_us: 3_000_000 },
				duration_us: 1_000_000,
				offset_us: -1_000_000,
			},
			{
				source: { in_us: 0, out_us: 1_000_000 },
				duration_us: 1_000_000,
				offset_us: 1_000_000,
			},
		]) {
			const doc = variant(field, clock);
			const parsed = parseDocument(JSON.stringify(doc), { kinds });
			if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
			expect(parsed.doc.tracks[0]?.segments[0]?.source_clock).toEqual(clock);
			expect(parseDocument(serializeDocument(parsed.doc), { kinds })).toEqual(
				parsed,
			);
		}
	});
	test("the asset end and canvas frame tolerance apply to the played slice", () => {
		const doc = createDocument({ name: "trimmed native tail" });
		const asset = createAsset(kinds, {
			id: "video",
			kind: "video",
			source: { root: "project", path: "media/video.mp4", sha256: SHA },
			props: { duration_us: 1_000_000, width: 100, height: 100 },
		});
		const segment = createSegment(kinds, {
			id: "first",
			kind: "video",
			asset_id: asset.id,
			at_us: 0,
			duration_us: 500_000,
			source: { in_us: 0, out_us: 512_500 },
			source_clock: {
				source: { in_us: 0, out_us: 1_025_000 },
				duration_us: 1_000_000,
				offset_us: 0,
			},
		});
		const sliced = {
			...doc,
			assets: [asset],
			tracks: [
				createTrack({
					id: "track",
					type: "visual",
					layer: 0,
					segments: [segment],
				}),
			],
		};
		expect(errorsOf(sliced)).toEqual([]);
		const higherFps = variant("canvas.fps.num", 120, sliced);
		expect(errorsOf(higherFps)).toEqual([]);
		expect(
			errorsOf(variant("assets.0.props.duration_us", 510_000, higherFps)),
		).toEqual([]);
		expect(
			errorsOf(variant("assets.0.props.duration_us", 500_000, higherFps)),
		).toEqual(["bad_source tracks[0].segments[0].source.out_us"]);
	});
	test("shape, integer domain, controls, key order and both source endpoints are checked on read", () => {
		for (const clock of [
			null,
			{},
			{ ...parent, extra: 1 },
			{ ...parent, duration_us: 0 },
			{ ...parent, source: { in_us: 1, out_us: 1 } },
			{ ...parent, source: { in_us: 0, out_us: 100_000_000 } },
			{ ...parent, offset_us: 0.5 },
			{ ...parent, offset_us: Number.MAX_SAFE_INTEGER },
			{ ...parent, offset_us: -Number.MAX_SAFE_INTEGER - 1 },
			{ ...parent, offset_us: 500_000 },
			{ ...parent, duration_us: 5_000_000 },
			{ ...parent, speed: [] },
			{ ...parent, speed: [null] },
			{ ...parent, speed: [constantColumn[0], constantColumn[0]] },
			{ ...parent, speed: [{ at_us: 4_000_001, value: 1, interp: "linear" }] },
			{ ...parent, speed: [{ at_us: 0, value: -1, interp: "hold" }] },
			{
				...parent,
				speed: [{ at_us: 0, value: 1, interp: "bezier", bezier: [2, 0, 0, 1] }],
			},
			{
				...parent,
				speed: [
					{
						at_us: 0,
						value: 1,
						interp: "bezier",
						bezier: [0.2, Number.MAX_VALUE, 0.8, 1],
					},
					{ at_us: 4_000_000, value: 4, interp: "linear" },
				],
			},
		]) {
			const read = parseDocument(JSON.stringify(variant(field, clock)), {
				kinds,
			});
			expect(read.ok, JSON.stringify(clock)).toBe(false);
			if (!read.ok)
				expect(read.errors.some((e) => e.path.includes("source_clock"))).toBe(
					true,
				);
		}
		expect(
			errorsOf(variant("tracks.1.segments.0.source_clock", parent)),
		).toContain("bad_source tracks[1].segments[0].source_clock");
	});
	test("a clock that names an algorithm is refused, never played on this build's own (#2681)", () => {
		expect(
			errorsOf(
				variant("tracks.0.segments.0.source_clock", {
					source: { in_us: 1_000_000, out_us: 3_000_000 },
					duration_us: 2_000_000,
					offset_us: 0,
					algorithm: "v14",
				}),
			),
		).toContain("unknown_field tracks[0].segments[0].source_clock.algorithm");
	});
});
