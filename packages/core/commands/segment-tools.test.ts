// The timeline menu's commands (glossary 타임라인 메뉴, #1168): each is one command the screen and the CLI send, and
// one history entry. 붙여넣기, 특성 붙여넣기, 조각 끄기 (document version 10, the planner leaves the segment out),
// 정지 화면, 거꾸로 재생, 오디오 추출, 틈 닫기, and 좌우 반전 through segment.set_transform.
import { describe, expect, test } from "bun:test";
import { type Canvas2DLike, drawPlan } from "../compositor/index.ts";
import {
	type Asset,
	DOCUMENT_VERSION,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { History } from "../history/index.ts";
import type { Json } from "../kernel/index.ts";
import { type FillOp, Planner } from "../planner/index.ts";
import {
	kinds,
	SHA,
	sampleDocument,
} from "../test/fixtures/sample-document.ts";
import {
	CommandRunner,
	createDefaultCommands,
	FREEZE_DEFAULT_US,
	REVERSE_PROVIDER,
} from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

function run(doc: VideoDocument, type: string, params: { [k: string]: Json }) {
	const r = runner.apply(doc, { type, params }, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

function refused(
	doc: VideoDocument,
	type: string,
	params: { [k: string]: Json },
) {
	const r = runner.apply(doc, { type, params }, { actor: "human" });
	expect(r.ok).toBe(false);
	return r.errors[0]?.message ?? "";
}

const seg = (doc: VideoDocument, id: string): Segment => {
	for (const t of doc.tracks)
		for (const s of t.segments) if (s.id === id) return s;
	throw new Error(`no segment ${id}`);
};
const trackOf = (doc: VideoDocument, id: string) =>
	doc.tracks.find((t) => t.segments.some((s) => s.id === id));

describe("segment.paste (붙여넣기)", () => {
	// covers(command): timeline-menu-clipboard
	test("a copy goes on the named track at at_us with a new id, props, keyframes and 조각 끄기 kept", () => {
		const doc = sampleDocument();
		const title = seg(doc, "seg_title");
		const pasted = run(doc, "segment.paste", {
			segment: {
				kind: title.kind,
				asset_id: title.asset_id,
				duration_us: title.duration_us,
				props: { ...title.props, x: 0.25 },
				keyframes: title.keyframes as unknown as Json,
				disabled: true,
			},
			to: "trk_text",
			at_us: 5_000_000,
			id: "seg_copy",
		});
		const copy = seg(pasted, "seg_copy");
		expect(trackOf(pasted, "seg_copy")?.id).toBe("trk_text");
		expect(copy.at_us).toBe(5_000_000);
		expect(copy.props.x).toBe(0.25);
		expect(copy.keyframes).toEqual(title.keyframes);
		expect(copy.disabled).toBe(true);
		expect(validateDocument(pasted, kinds)).toEqual([]);
	});

	// #1319, 827ba6d23. A paste at another time gives a fresh segment identity while carrying unknown CapCut fields.
	test("paste preserves nested CapCut fields regardless of record size or destination time", () => {
		const doc = sampleDocument();
		const title = seg(doc, "seg_title");
		for (let n = 0; n <= 8; n++) {
			const capcut = {
				frozen: n % 2 === 0,
				custom: Array.from({ length: n }, (_, i) => ({
					value: [i, null, "label"],
					extra: { key: `id-${i}` },
				})),
			};
			for (let offset = 0; offset < 4; offset++) {
				const id = `copy-${n}-${offset}`;
				const at = 5_000_000 + offset * 127;
				const pasted = run(doc, "segment.paste", {
					segment: {
						asset_id: title.asset_id,
						duration_us: title.duration_us,
						props: title.props,
						capcut,
					},
					to: "trk_text",
					at_us: at,
					id,
				});
				expect(seg(pasted, id)).toMatchObject({
					id,
					at_us: at,
					asset_id: title.asset_id,
					capcut,
				});
				expect(seg(pasted, "seg_title")).toBe(title);
			}
		}
	});

	test("the copy carries the CapCut field of the copied segment (and a segment without one gets none)", () => {
		const doc = sampleDocument();
		const title = seg(doc, "seg_title");
		const capcut = {
			speed: 1,
			owned_entries: [{ list: "speeds", value: { id: "FAKE-1" } }],
		};
		const base = {
			asset_id: title.asset_id,
			duration_us: title.duration_us,
			props: title.props,
		};
		const withField = run(doc, "segment.paste", {
			segment: { ...base, capcut },
			to: "trk_text",
			at_us: 5_000_000,
			id: "seg_copy",
		});
		expect(seg(withField, "seg_copy").capcut).toEqual(capcut);
		expect(validateDocument(withField, kinds)).toEqual([]);
		const without = run(doc, "segment.paste", {
			segment: base,
			to: "trk_text",
			at_us: 5_000_000,
			id: "seg_plain",
		});
		expect(seg(without, "seg_plain").capcut).toBeUndefined();
		const bad = runner.apply(
			doc,
			{
				type: "segment.paste",
				params: {
					segment: { ...base, capcut: "no" },
					to: "trk_text",
					at_us: 0,
				},
			},
			{ actor: "human" },
		);
		expect(bad.ok).toBe(false);
	});

	test("a busy overlay spot puts the copy on a new track right above; a sound copy goes on an audio track", () => {
		const doc = sampleDocument();
		const title = seg(doc, "seg_title");
		const pasted = run(doc, "segment.paste", {
			segment: {
				asset_id: title.asset_id,
				duration_us: title.duration_us,
				props: title.props,
			},
			to: "trk_text",
			at_us: 0,
			id: "seg_copy",
		});
		expect(trackOf(pasted, "seg_copy")?.id).not.toBe("trk_text");
		const voice = seg(doc, "seg_voice");
		const sound = run(doc, "segment.paste", {
			segment: {
				asset_id: voice.asset_id,
				duration_us: voice.duration_us,
				source: voice.source as unknown as Json,
				props: voice.props,
			},
			to: "audio",
			at_us: 0,
			id: "seg_sound",
		});
		expect(trackOf(sound, "seg_sound")?.type).toBe("audio");
		expect(trackOf(sound, "seg_sound")?.id).not.toBe("trk_voice");
	});
});

describe("segment.paste_attributes (특성 붙여넣기)", () => {
	// covers(command): timeline-menu-attributes
	test("props the target has and their keyframe columns land; time, length, asset and text content stay", () => {
		const doc = run(sampleDocument(), "segment.paste", {
			segment: {
				asset_id: "asset_clip",
				duration_us: 1_000_000,
				source: { in_us: 0, out_us: 1_000_000 },
			},
			to: "trk_main",
			at_us: 6_000_000,
			id: "seg_other",
		});
		const pasted = run(doc, "segment.paste_attributes", {
			segment_id: "seg_other",
			props: {
				x: -0.5,
				rotation: 90,
				flip_x: true,
				volume: 0.5,
				text_in: "fade",
			},
			keyframes: {
				opacity: [
					{ at_us: 0, value: 0, interp: "linear" },
					{ at_us: 2_000_000, value: 1, interp: "linear" },
				],
			},
		});
		const s = seg(pasted, "seg_other");
		expect(s.props).toMatchObject({
			x: -0.5,
			rotation: 90,
			flip_x: true,
			volume: 0.5,
		});
		expect(s.props.text_in).toBeUndefined();
		expect(s.at_us).toBe(6_000_000);
		expect(s.duration_us).toBe(1_000_000);
		// a column longer than the segment loses its tail
		expect(s.keyframes).toBeUndefined();
		expect(s.edited?.["props.flip_x"]).toBe(true);
	});

	test("a text's style lands on its asset, never its content; nothing fitting is refused", () => {
		const doc = sampleDocument();
		const styled = run(doc, "segment.paste_attributes", {
			segment_id: "seg_title",
			props: { y: 0.6 },
			asset_props: { text: "바뀌면 안 됨", color: "#FFCC00" },
		});
		const asset = styled.assets.find((a) => a.id === "asset_title") as Asset;
		expect(asset.props.text).toBe("안녕하세요");
		expect(asset.props.color).toBe("#FFCC00");
		expect(seg(styled, "seg_title").props.y).toBe(0.6);
		expect(
			refused(doc, "segment.paste_attributes", {
				segment_id: "seg_voice",
				props: { x: 0.1 },
			}),
		).toContain("none of the copied fields");
	});
});

describe("segment.set_disabled (조각 끄기)", () => {
	// covers(command): timeline-menu-disable
	test("off stores disabled: true, the planner neither draws nor hears it, on removes the field; one entry each", () => {
		const doc = sampleDocument();
		const history = new History(runner, doc);
		history.apply(
			{
				type: "segment.set_disabled",
				params: { segment_id: "seg_clip_a", disabled: true },
			},
			{ actor: "human", label: "조각 끄기" },
		);
		history.apply(
			{
				type: "segment.set_disabled",
				params: { segment_id: "seg_voice", disabled: true },
			},
			{ actor: "human", label: "조각 끄기" },
		);
		const off = history.doc;
		expect(seg(off, "seg_clip_a").disabled).toBe(true);
		expect(validateDocument(off, kinds)).toEqual([]);
		const planner = new Planner(off);
		expect(
			planner.frame(0).ops.some((o) => o.segment_id === "seg_clip_a"),
		).toBe(false);
		expect(
			new Planner(doc).frame(0).ops.some((o) => o.segment_id === "seg_clip_a"),
		).toBe(true);
		expect(
			planner
				.audioBlock(0, 1024)
				.voices.some((v) => v.segment_id === "seg_voice"),
		).toBe(false);
		expect(
			planner.prefetch(0, 10).some((i) => i.source === "asset_voice"),
		).toBe(false);
		const on = run(off, "segment.set_disabled", {
			segment_id: "seg_clip_a",
			disabled: false,
		});
		expect("disabled" in seg(on, "seg_clip_a")).toBe(false);
		history.undo();
		expect(seg(history.doc, "seg_voice").disabled).toBeUndefined();
		expect(seg(history.doc, "seg_clip_a").disabled).toBe(true);
	});

	test("version 10: only true is stored", () => {
		// disabled came with version 10; later versions keep the rule
		expect(DOCUMENT_VERSION).toBeGreaterThanOrEqual(10);
		const bad = {
			...sampleDocument(),
			tracks: sampleDocument().tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) => ({ ...s, disabled: false })),
			})),
		} as unknown as VideoDocument;
		expect(validateDocument(bad, kinds).map((e) => e.code)).toContain(
			"bad_value",
		);
	});
});

describe("좌우 반전 (flip_x)", () => {
	// covers(command): timeline-menu-transform
	test("segment.set_transform sets flip_x; the planner mirrors about the centre before the rotation", () => {
		const doc = run(sampleDocument(), "segment.set_transform", {
			segment_id: "seg_clip_a",
			props: { flip_x: true, rotation: 90 },
		});
		const op = new Planner(doc)
			.frame(0)
			.ops.find((o) => o.segment_id === "seg_clip_a");
		const [a, b, c, d] = op?.matrix ?? [];
		// mirror then 90° clockwise: x' = -cos·x - sin·y ... a = -cos 90 = 0, b = -sin 90 = -1, c = -sin 90 = -1, d = cos 90 = 0
		expect(
			[a, b, c, d].map((v) => Math.round((v ?? 9) * 1000) / 1000 + 0),
		).toEqual([0, -1, -1, 0]);
		const plain = new Planner(sampleDocument())
			.frame(0)
			.ops.find((o) => o.segment_id === "seg_clip_a");
		expect(plain?.matrix).toBeUndefined();
	});
});

const freezeImage = {
	id: "asset_still",
	kind: "image",
	name: "정지 화면",
	source: { root: "project", path: "media/freeze/still.png", sha256: SHA },
	provenance: {
		provider: "fishcut.freeze",
		recipe_hash: "c".repeat(64),
		params: { asset_id: "asset_clip", source_us: 1_000_000 },
	},
	props: { width: 1920, height: 1080 },
};

describe("segment.freeze (정지 화면)", () => {
	// covers(command): timeline-menu-freeze
	test("cuts the video at at_us, puts the picture there for 3 s and moves the later segments of the track", () => {
		const doc = sampleDocument();
		const frozen = run(doc, "segment.freeze", {
			segment_id: "seg_clip_a",
			at_us: 1_000_000,
			asset: freezeImage,
			id: "seg_still",
		});
		const main = frozen.tracks.find((t) => t.id === "trk_main");
		expect(main?.segments.map((s) => [s.kind, s.at_us, s.duration_us])).toEqual(
			[
				["video", 0, 1_000_000],
				["image", 1_000_000, FREEZE_DEFAULT_US],
				["video", 1_000_000 + FREEZE_DEFAULT_US, 1_000_000],
				["video", 2_000_000 + FREEZE_DEFAULT_US, 2_000_000],
			],
		);
		expect(validateDocument(frozen, kinds)).toEqual([]);
		expect(
			refused(doc, "segment.freeze", {
				segment_id: "seg_title",
				at_us: 0,
				asset: freezeImage,
			}),
		).toContain("video segment");
	});
});

describe("segment.reverse (거꾸로 재생)", () => {
	// covers(command): timeline-menu-reverse
	test("the range maps through the reversal and back; the reversed asset goes when nothing plays it", () => {
		const doc = sampleDocument();
		const a = seg(doc, "seg_clip_b");
		const reversed = run(doc, "segment.reverse", {
			segment_id: "seg_clip_b",
			asset: {
				id: "asset_rev",
				kind: "video",
				source: { root: "project", path: "media/reverse/rev.mp4", sha256: SHA },
				provenance: {
					provider: REVERSE_PROVIDER,
					recipe_hash: "d".repeat(64),
					params: {
						asset_id: "asset_clip",
						in_us: a.source?.in_us ?? 0,
						out_us: a.source?.out_us ?? 0,
					},
				},
				props: { duration_us: 2_000_000, width: 1920, height: 1080 },
			},
		});
		const r = seg(reversed, "seg_clip_b");
		expect(r.asset_id).toBe("asset_rev");
		expect(r.source).toEqual({
			in_us: 0,
			out_us: a.duration_us,
		});
		expect(validateDocument(reversed, kinds)).toEqual([]);
		const back = run(reversed, "segment.reverse", {
			segment_id: "seg_clip_b",
			asset_id: "asset_clip",
		});
		expect(seg(back, "seg_clip_b").source).toEqual(a.source);
		expect(back.assets.some((m) => m.id === "asset_rev")).toBe(false);
		expect(
			refused(doc, "segment.reverse", {
				segment_id: "seg_clip_b",
				asset_id: "asset_voice",
			}),
		).toContain("not the reversal");
	});
});

describe("segment.extract_audio (오디오 추출)", () => {
	// covers(command): timeline-menu-extract-audio
	test("the sound goes on an audio track at the same time and range; the video's volume goes to 0", () => {
		const doc = sampleDocument();
		const out = run(doc, "segment.extract_audio", {
			segment_id: "seg_clip_b",
			id: "seg_sound",
			asset_id: "asset_clip_audio",
		});
		const sound = seg(out, "seg_sound");
		const video = seg(out, "seg_clip_b");
		expect(trackOf(out, "seg_sound")?.type).toBe("audio");
		expect([sound.at_us, sound.duration_us, sound.source]).toEqual([
			video.at_us,
			video.duration_us,
			video.source,
		]);
		const audio = out.assets.find((m) => m.id === "asset_clip_audio");
		expect(audio?.kind).toBe("audio");
		expect(audio?.source?.path).toBe("media/clip.mp4");
		expect(video.props.volume).toBe(0);
		// a second extract reuses the audio asset of the same file
		const again = run(out, "segment.extract_audio", {
			segment_id: "seg_clip_a",
			id: "seg_sound_a",
		});
		expect(
			again.assets.filter(
				(m) => m.kind === "audio" && m.source?.path === "media/clip.mp4",
			).length,
		).toBe(1);
		expect(validateDocument(again, kinds)).toEqual([]);
	});
});

describe("track.close_gaps (틈 닫기, 모든 틈 닫기)", () => {
	// covers(command): timeline-menu-gaps
	test("closes the gap at at_us, or every gap; no gap is refused", () => {
		const base = sampleDocument();
		const gapped: VideoDocument = {
			...base,
			tracks: base.tracks.map((t) =>
				t.id === "trk_main"
					? {
							...t,
							segments: t.segments.map((s) =>
								s.id === "seg_clip_a"
									? { ...s, at_us: 1_000_000 }
									: { ...s, at_us: 5_000_000 },
							),
						}
					: t,
			),
		};
		const one = run(gapped, "track.close_gaps", {
			track_id: "trk_main",
			at_us: 4_000_000,
		});
		expect(one.tracks[0]?.segments.map((s) => s.at_us)).toEqual([
			1_000_000, 3_000_000,
		]);
		const all = run(gapped, "track.close_gaps", { track_id: "trk_main" });
		expect(all.tracks[0]?.segments.map((s) => s.at_us)).toEqual([0, 2_000_000]);
		expect(
			refused(all, "track.close_gaps", { track_id: "trk_main" }),
		).toContain("no gap");
		expect(
			refused(gapped, "track.close_gaps", {
				track_id: "trk_main",
				at_us: 2_000_000,
			}),
		).toContain("no gap");
	});
});

describe("segment.set_crop (화면 자르기)", () => {
	// covers(command): timeline-menu-crop
	test("crop edges make the plan's clip rect inside dst; the compositor clips before drawing", () => {
		const doc = run(sampleDocument(), "segment.set_crop", {
			segment_id: "seg_clip_a",
			props: { crop_left: 0.25, crop_bottom: 0.5 },
		});
		const op = new Planner(doc)
			.frame(0)
			.ops.find((o) => o.segment_id === "seg_clip_a");
		if (op?.kind !== "video") throw new Error("no video op");
		expect(op.clip).toEqual({
			x: op.dst.x + op.dst.w * 0.25,
			y: op.dst.y,
			w: op.dst.w * 0.75,
			h: op.dst.h * 0.5,
		});
		const calls: string[] = [];
		const ctx: Canvas2DLike<string> = {
			fillStyle: "",
			strokeStyle: "",
			lineWidth: 1,
			lineJoin: "miter",
			globalAlpha: 1,
			font: "",
			textBaseline: "",
			shadowColor: "",
			shadowBlur: 0,
			shadowOffsetX: 0,
			shadowOffsetY: 0,
			globalCompositeOperation: "source-over",
			filter: "none",
			save: () => calls.push("save"),
			restore: () => calls.push("restore"),
			transform: () => calls.push("transform"),
			fillRect: () => {},
			fillText: () => {},
			strokeText: () => {},
			drawImage: () => calls.push("image"),
			beginPath: () => calls.push("path"),
			rect: (x, y, w, h) => calls.push(`rect ${x},${y},${w},${h}`),
			clip: () => calls.push("clip"),
		};
		drawPlan(ctx, { ...new Planner(doc).frame(0), ops: [op] }, () => "img");
		expect(calls.slice(1, 6)).toEqual([
			"save",
			"path",
			`rect ${op.clip?.x},${op.clip?.y},${op.clip?.w},${op.clip?.h}`,
			"clip",
			"image",
		]);
		expect(
			refused(sampleDocument(), "segment.set_crop", {
				segment_id: "seg_title",
				props: { crop_left: 0.1 },
			}),
		).toContain("has no crop_left");
		const ownerClip: FillOp = {
			kind: "fill",
			layer: 1,
			segment_id: "shape-watermark",
			dst: { x: 30, y: 40, w: 80, h: 40 },
			color: "#fff",
			opacity: 1,
			world_clip: { x: 100, y: 200, w: 300, h: 150 },
			world_clip_matrix: [0, 1, -1, 0, 600, 0],
			matrix: [1, 0, 0, 1, 0, 0],
		};
		const clipCalls: string[] = [];
		const clipCtx: Canvas2DLike<string> = {
			...ctx,
			save: () => clipCalls.push("save"),
			restore: () => clipCalls.push("restore"),
			transform: () => clipCalls.push("transform"),
			beginPath: () => clipCalls.push("path"),
			rect: () => clipCalls.push("rect"),
			clip: () => clipCalls.push("clip"),
			fillRect: () => clipCalls.push("fill"),
		};
		drawPlan(
			clipCtx,
			{
				...new Planner(sampleDocument()).frame(0),
				ops: [ownerClip],
			},
			() => "img",
		);
		// the 도형's matrix lays out the clip path only and is undone before clip(); then the op's own matrix
		expect(clipCalls.slice(-9)).toEqual([
			"path",
			"transform",
			"rect",
			"transform",
			"clip",
			"transform",
			"fill",
			"restore",
			"restore",
		]);
	});
});
