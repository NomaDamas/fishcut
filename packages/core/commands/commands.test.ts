import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	PICTURE_LOOK_COMMANDS,
	SetBackdropCommand,
	SetChromaKeyCommand,
	SetMaskCommand,
	SetMotionBlurCommand,
	SplitSegmentCommand,
} from "@fishcut/core/commands";
import {
	CANVAS_RATIOS,
	type CanvasRatio,
	canvasSizeOf,
	deepFreeze,
	findAsset,
	findCanvasRatio,
	findSegment,
	hashDocument,
	originalCanvasSize,
	parseDocument,
	ratioOfCanvas,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import {
	kinds,
	SHA,
	sampleDocument,
} from "../test/fixtures/sample-document.ts";
import {
	type Actor,
	type Command,
	CommandHandler,
	CommandRunner,
	createDefaultCommands,
	diffDocuments,
	type Params,
} from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const start = (): VideoDocument => deepFreeze(sampleDocument());

function ok(
	doc: VideoDocument,
	input: Command | Command[],
	actor: Actor = "human",
) {
	const r = runner.apply(doc, input, { actor });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r;
}

function seg(doc: VideoDocument, id: string): Segment {
	const found = findSegment(doc, id);
	if (!found) throw new Error(`no ${id}`);
	return found.segment;
}

const video = (id: string, duration = 10_000_000) => ({
	id,
	kind: "video",
	source: { root: "project", path: `media/${id}.mp4`, sha256: SHA },
	props: { duration_us: duration, width: 1080, height: 1920 },
});

describe("commands: one execution point, atomic batches", () => {
	test("a batch with one bad result is rejected whole and the input document is returned", () => {
		const doc = start();
		const r = runner.apply(doc, [
			{
				type: "segment.set_transform",
				params: { segment_id: "seg_title", props: { x: 0.5 } },
			},
			// seg_clip_a would overlap seg_clip_b on the same track
			{
				type: "segment.move",
				params: { segment_id: "seg_clip_a", at_us: 1_000_000 },
			},
		]);
		expect(r.ok).toBe(false);
		expect(r.doc).toBe(doc);
		expect(r.changed_ids).toEqual([]);
		expect(r.errors.map((e) => e.code)).toContain("overlap");
		expect(r.errors[0]?.index).toBe(-1);
		expect(r.errors[0]?.path).toMatch(/^tracks\[0\]\.segments/);
	});

	test("a failed precondition names the command index, its params path and a code", () => {
		const doc = start();
		const r = runner.apply(doc, [
			{
				type: "segment.move",
				params: { segment_id: "seg_clip_b", at_us: 5_000_000 },
			},
			{ type: "segment.delete", params: { segment_id: "seg_missing" } },
		]);
		expect(r.ok).toBe(false);
		expect(r.doc).toBe(doc);
		expect(r.errors).toEqual([
			{
				index: 1,
				type: "segment.delete",
				path: "params.segment_id",
				code: "not_found",
				message: 'segment "seg_missing" does not exist',
			},
		]);
		expect(runner.apply(doc, { type: "segment.fly" }).errors[0]?.code).toBe(
			"unknown_command",
		);
		const extra = runner.apply(doc, {
			type: "segment.move",
			params: { segment_id: "seg_clip_b", at_us: 5_000_000, speed: 2 },
		});
		expect(extra.errors[0]).toMatchObject({
			code: "bad_params",
			path: "params.speed",
		});
		expect(runner.apply(doc, []).ok).toBe(false);
	});

	// covers(command): layer-order
	test("an intermediate state may be invalid as long as the batch result is valid (layer swap)", () => {
		const doc = start();
		const single = runner.apply(doc, {
			type: "track.set_layer",
			params: { track_id: "trk_main", layer: 10 },
		});
		expect(single.errors.map((e) => e.code)).toEqual(["duplicate_layer"]);
		const swap = ok(doc, [
			{ type: "track.set_layer", params: { track_id: "trk_main", layer: 10 } },
			{ type: "track.set_layer", params: { track_id: "trk_text", layer: 0 } },
		]);
		expect(swap.changes).toEqual({ trk_main: "update", trk_text: "update" });
	});

	test("dryRun returns the would-be result and the input is untouched", () => {
		const doc = start();
		const before = hashDocument(doc);
		const r = runner.dryRun(doc, {
			type: "segment.move",
			params: { segment_id: "seg_clip_b", at_us: 6_000_000 },
		});
		expect(r.ok).toBe(true);
		expect(seg(r.doc, "seg_clip_b").at_us).toBe(6_000_000);
		expect(hashDocument(doc)).toBe(before);
	});

	test("the registry is open: a new command class registers without touching the runner", () => {
		class RenameCommand extends CommandHandler {
			readonly type = "doc.rename";
			readonly description = "Rename the project";
			readonly params = { name: "New name" };
			run(doc: VideoDocument, p: Params): VideoDocument {
				const name = p.string("name");
				p.done();
				return { ...doc, name };
			}
		}
		const registry = createDefaultCommands().register(new RenameCommand());
		const r = new CommandRunner(kinds, registry).apply(start(), {
			type: "doc.rename",
			params: { name: "x" },
		});
		expect(r.changes).toEqual({ [start().id]: "update" });
		expect(() => registry.register(new RenameCommand())).toThrow();
		const types = (registry.describe() as { type: string }[]).map(
			(d) => d.type,
		);
		expect(types).toContain("asset.replace");
	});
});

describe("commands: changed ids by reference comparison", () => {
	test("only the changed path is copied; changed_ids lists the edited node", () => {
		const doc = start();
		const r = ok(doc, {
			type: "segment.move",
			params: { segment_id: "seg_clip_b", at_us: 5_000_000 },
		});
		expect(r.changes).toEqual({ seg_clip_b: "update" });
		expect(r.doc.tracks[1]).toBe(doc.tracks[1] as never);
		expect(r.doc.tracks[2]).toBe(doc.tracks[2] as never);
		expect(r.doc.assets).toBe(doc.assets);
		expect(seg(r.doc, "seg_clip_a")).toBe(seg(doc, "seg_clip_a"));
		expect(diffDocuments(doc, doc)).toEqual({});
	});

	// covers(command): segment-move
	test("moving to another track is a move; new nodes are adds", () => {
		const doc = start();
		const r = ok(doc, [
			{ type: "track.add", params: { id: "trk_broll", type: "visual" } },
			{
				type: "segment.move",
				params: {
					segment_id: "seg_clip_b",
					track_id: "trk_broll",
					at_us: 8_000_000,
				},
			},
		]);
		expect(r.changes).toEqual({ trk_broll: "add", seg_clip_b: "move" });
		expect(r.doc.tracks.find((t) => t.id === "trk_broll")?.layer).toBe(11);
	});
});

describe("commands: the basic-edit list at the data level", () => {
	test("insert asset + segment in one command", () => {
		const r = ok(start(), {
			type: "segment.add",
			params: {
				track_id: "trk_main",
				id: "seg_new",
				asset: video("asset_new", 3_000_000),
				at_us: 4_000_000,
				duration_us: 3_000_000,
			},
		});
		expect(r.changes).toEqual({ seg_new: "add", asset_new: "add" });
		expect(seg(r.doc, "seg_new").source).toEqual({
			in_us: 0,
			out_us: 3_000_000,
		});
	});

	// covers(command): segment-split
	test("split keeps speed, splits the source range, keyframes, fades and anchors", () => {
		const doc = ok(start(), {
			type: "segment.set_audio",
			params: {
				segment_id: "seg_clip_a",
				props: { fade_in_us: 100_000, fade_out_us: 100_000 },
			},
		}).doc;
		const r = ok(doc, {
			type: "segment.split",
			params: {
				segment_id: "seg_clip_a",
				at_us: 500_000,
				new_id: "seg_clip_a2",
			},
		});
		const left = seg(r.doc, "seg_clip_a");
		const right = seg(r.doc, "seg_clip_a2");
		expect([left.at_us, left.duration_us, left.source]).toEqual([
			0,
			500_000,
			{ in_us: 1_000_000, out_us: 1_500_000 },
		]);
		expect([right.at_us, right.duration_us, right.source]).toEqual([
			500_000,
			1_500_000,
			{ in_us: 1_500_000, out_us: 3_000_000 },
		]);
		expect([left.props.fade_in_us, left.props.fade_out_us]).toEqual([
			100_000, 0,
		]);
		expect([right.props.fade_in_us, right.props.fade_out_us]).toEqual([
			0, 100_000,
		]);
		expect(right.edited).toMatchObject({
			at_us: true,
			duration_us: true,
			source: true,
		});

		const title = ok(start(), {
			type: "segment.split",
			params: { segment_id: "seg_title", at_us: 200_000, new_id: "seg_title2" },
		}).doc;
		// the fade that crosses the cut is cut on it: both halves draw what the whole drew
		expect(
			seg(title, "seg_title").keyframes?.opacity?.map((k) => k.at_us),
		).toEqual([0, 200_000]);
		expect(
			seg(title, "seg_title2").keyframes?.opacity?.map((k) => k.at_us),
		).toEqual([0, 100_000]);
		expect(seg(title, "seg_title2").keyframes?.opacity?.[0]?.value).toBeCloseTo(
			seg(title, "seg_title").keyframes?.opacity?.[1]?.value as number,
			6,
		);
		expect(seg(title, "seg_title").anchors).toEqual({
			start: { word_id: "w_1", edge: "start", offset_us: 0 },
		});
		expect(seg(title, "seg_title2").anchors).toEqual({
			end: { word_id: "w_2", edge: "end", offset_us: 0 },
		});
		expect(
			runner.apply(start(), {
				type: "segment.split",
				params: { segment_id: "seg_clip_a", at_us: 0 },
			}).errors[0]?.code,
		).toBe("bad_params");
	});

	// covers(command): segment-trim, trim-follow
	test("trim edges and in/out points move the asset range at the same speed", () => {
		const doc = start();
		const startEdge = seg(
			ok(doc, {
				type: "segment.trim",
				params: { segment_id: "seg_clip_a", edge: "start", to_us: 400_000 },
			}).doc,
			"seg_clip_a",
		);
		expect([startEdge.at_us, startEdge.duration_us, startEdge.source]).toEqual([
			400_000,
			1_600_000,
			{ in_us: 1_400_000, out_us: 3_000_000 },
		]);
		const endEdge = seg(
			ok(doc, {
				type: "segment.trim",
				params: { segment_id: "seg_clip_b", edge: "end", to_us: 3_000_000 },
			}).doc,
			"seg_clip_b",
		);
		expect([endEdge.duration_us, endEdge.source]).toEqual([
			1_000_000,
			{ in_us: 5_000_000, out_us: 6_000_000 },
		]);
		const inOut = seg(
			ok(doc, {
				type: "segment.set_source",
				params: {
					segment_id: "seg_clip_b",
					in_us: 4_000_000,
					out_us: 5_000_000,
				},
			}).doc,
			"seg_clip_b",
		);
		expect([inOut.duration_us, inOut.edited]).toEqual([
			1_000_000,
			{ source: true, duration_us: true },
		]);
		// trimming past the asset start is caught by the document check
		const tooFar = runner.apply(doc, {
			type: "segment.trim",
			params: { segment_id: "seg_clip_a", edge: "start", to_us: -1_500_000 },
		});
		expect(tooFar.ok).toBe(false);
		// trimming the start of the title cuts the move that crosses the new start on it and shifts the rest
		const title = seg(
			ok(doc, {
				type: "segment.trim",
				params: { segment_id: "seg_title", edge: "start", to_us: 100_000 },
			}).doc,
			"seg_title",
		);
		expect(title.keyframes?.opacity?.map((k) => k.at_us)).toEqual([0, 200_000]);
	});

	// covers(command): segment-delete
	test("delete drops the segment and slot targets on it, the asset stays", () => {
		const r = ok(start(), {
			type: "segment.delete",
			params: { segment_id: "seg_title" },
		});
		expect(r.changes).toEqual({ seg_title: "remove", slot_title: "remove" });
		expect(findAsset(r.doc, "asset_title")).toBeDefined();
	});

	// covers(command): track-head-toggles
	test("track.set turns one track flag (hide, lock, mute) on and off and leaves the others", () => {
		const doc = start();
		const id = doc.tracks[0]?.id ?? "";
		const before = doc.tracks[0];
		for (const flag of ["hidden", "locked", "muted"] as const) {
			const on = ok(doc, {
				type: "track.set",
				params: { track_id: id, [flag]: true },
			});
			const t = on.doc.tracks.find((x) => x.id === id);
			expect(t?.[flag]).toBe(true);
			for (const other of ["hidden", "locked", "muted"] as const)
				if (other !== flag) expect(t?.[other]).toBe(before?.[other]);
			const off = ok(on.doc, {
				type: "track.set",
				params: { track_id: id, [flag]: false },
			});
			expect(hashDocument(off.doc)).toBe(hashDocument(doc));
		}
		expect(
			runner.apply(doc, {
				type: "track.set",
				params: { track_id: id, muted: "yes" },
			}).ok,
		).toBe(false);
	});

	// covers(command): text-style-preset
	test("track flags, text content and text style presets", () => {
		const doc = start();
		const r = ok(doc, [
			{
				type: "track.add",
				params: { id: "trk_music", type: "audio", name: "music" },
			},
			{ type: "track.set", params: { track_id: "trk_music", muted: true } },
			{
				type: "text.set_content",
				params: { segment_id: "seg_title", text: "반가워요" },
			},
			{
				type: "text.apply_style",
				params: {
					segment_id: "seg_title",
					preset_id: "dev-demo.caption",
					props: { font_size: 48, color: "#FFE600" },
				},
			},
		]);
		const title = findAsset(r.doc, "asset_title");
		expect(title?.props).toMatchObject({
			text: "반가워요",
			font_size: 48,
			color: "#FFE600",
			style_preset: "dev-demo.caption",
		});
		expect(r.doc.tracks.at(-1)).toMatchObject({ id: "trk_music", muted: true });
		expect(
			runner.apply(doc, {
				type: "text.set_content",
				params: { segment_id: "seg_clip_a", text: "x" },
			}).errors[0]?.code,
		).toBe("bad_params");
	});

	// covers(command): transform-position, transform-scale, transform-rotation, transform-opacity, audio-volume, transform-align
	test("transform props and volume/fade; human edits are marked, AI edits are not", () => {
		const doc = start();
		const human = seg(
			ok(doc, {
				type: "segment.set_transform",
				params: {
					segment_id: "seg_clip_a",
					props: { x: -0.5, scale_x: 1.5, rotation: 15, opacity: 0.8 },
				},
			}).doc,
			"seg_clip_a",
		);
		expect(human.props).toMatchObject({
			x: -0.5,
			scale_x: 1.5,
			rotation: 15,
			opacity: 0.8,
		});
		expect(human.edited).toEqual({
			"props.x": true,
			"props.scale_x": true,
			"props.rotation": true,
			"props.opacity": true,
		});
		const ai = seg(
			ok(
				doc,
				{
					type: "segment.set_audio",
					params: { segment_id: "seg_voice", props: { volume: 0.5 } },
				},
				"ai",
			).doc,
			"seg_voice",
		);
		expect([ai.props.volume, ai.edited]).toEqual([0.5, undefined]);
		expect(
			runner.apply(doc, {
				type: "segment.set_transform",
				params: { segment_id: "seg_clip_a", props: { volume: 1 } },
			}).errors[0]?.code,
		).toBe("bad_params");
		expect(
			runner.apply(doc, {
				type: "segment.set_transform",
				params: { segment_id: "seg_clip_a", props: { x: 11 } },
			}).errors[0]?.code,
		).toBe("out_of_range");
		const fades = runner.apply(doc, {
			type: "segment.set_audio",
			params: { segment_id: "seg_voice", props: { fade_in_us: 3_900_000 } },
		});
		expect(fades.errors[0]?.code).toBe("bad_value");
	});

	// covers(command): repeated-watermark
	test("segment.set_repeat sets a grid on a text segment and refuses a video one", () => {
		const doc = start();
		const repeated = ok(doc, {
			type: "segment.set_repeat",
			params: {
				segment_id: "seg_title",
				props: { repeat_mode: "grid", repeat_spacing: 360, repeat_angle: -18 },
			},
		});
		expect(seg(repeated.doc, "seg_title").props).toMatchObject({
			repeat_mode: "grid",
			repeat_spacing: 360,
			repeat_angle: -18,
		});
		const bad = runner.apply(doc, {
			type: "segment.set_repeat",
			params: {
				segment_id: "seg_clip_a",
				props: { repeat_mode: "grid" },
			},
		});
		expect(bad.ok).toBe(false);
		expect(bad.errors[0]?.code).toBe("bad_params");
	});

	// covers(command): keyframes
	test("keyframes set, replace at the same time, and remove", () => {
		let doc = start();
		doc = ok(doc, {
			type: "keyframe.set",
			params: {
				segment_id: "seg_clip_a",
				prop: "scale_x",
				at_us: 1_000_000,
				value: 1.2,
			},
		}).doc;
		doc = ok(doc, {
			type: "keyframe.set",
			params: {
				segment_id: "seg_clip_a",
				prop: "scale_x",
				at_us: 0,
				value: 1,
				interp: "bezier",
				bezier: [0.4, 0, 0.2, 1],
			},
		}).doc;
		doc = ok(doc, {
			type: "keyframe.set",
			params: {
				segment_id: "seg_clip_a",
				prop: "scale_x",
				at_us: 1_000_000,
				value: 1.4,
			},
		}).doc;
		expect(
			seg(doc, "seg_clip_a").keyframes?.scale_x?.map((k) => [k.at_us, k.value]),
		).toEqual([
			[0, 1],
			[1_000_000, 1.4],
		]);
		expect(seg(doc, "seg_clip_a").edited).toEqual({
			"keyframes.scale_x": true,
		});
		doc = ok(doc, {
			type: "keyframe.remove",
			params: { segment_id: "seg_clip_a", prop: "scale_x", at_us: 0 },
		}).doc;
		doc = ok(doc, {
			type: "keyframe.remove",
			params: { segment_id: "seg_clip_a", prop: "scale_x", at_us: 1_000_000 },
		}).doc;
		expect(seg(doc, "seg_clip_a").keyframes).toBeUndefined();
		expect(
			runner.apply(doc, {
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "fade_in_us",
					at_us: 0,
					value: 0,
				},
			}).errors[0]?.code,
		).toBe("bad_params");
	});
});

describe("commands: replacing assets keeps what a person edited (AC-8)", () => {
	function editedClip(): VideoDocument {
		return ok(start(), [
			{
				type: "segment.trim",
				params: { segment_id: "seg_clip_b", edge: "end", to_us: 3_500_000 },
			},
			{
				type: "segment.set_audio",
				params: { segment_id: "seg_clip_b", props: { volume: 0.3 } },
			},
			{
				type: "segment.move",
				params: { segment_id: "seg_clip_b", at_us: 2_200_000 },
			},
		]).doc;
	}

	test("replace into the same segment: edited fields win over the proposal, others take it", () => {
		const doc = editedClip();
		const before = seg(doc, "seg_clip_b");
		const r = ok(
			doc,
			{
				type: "asset.replace",
				params: {
					segment_id: "seg_clip_b",
					asset: video("asset_cut2_v2", 8_000_000),
					segment: {
						duration_us: 4_000_000,
						source: { in_us: 0, out_us: 4_000_000 },
						props: { volume: 1, opacity: 0.9 },
					},
				},
			},
			"ai",
		);
		const after = seg(r.doc, "seg_clip_b");
		expect(after.asset_id).toBe("asset_cut2_v2");
		expect([
			after.at_us,
			after.duration_us,
			after.source,
			after.props.volume,
		]).toEqual([before.at_us, before.duration_us, before.source, 0.3]);
		expect(after.props.opacity).toBe(0.9);
		expect(after.edited).toEqual(before.edited as never);
		// asset_clip is still used by seg_clip_a, so it stays
		expect(findAsset(r.doc, "asset_clip")).toBeDefined();
	});

	test("regenerate through a placeholder: the video segment keeps its edits, then the finished cut fills it", () => {
		const doc = editedClip();
		const placeholder = {
			id: "asset_cut2_job",
			kind: "placeholder",
			provenance: {
				provider: "3d.blender-unity",
				recipe_hash: "c".repeat(64),
				job_id: "job_7",
			},
			props: {
				for_kind: "video",
				label: "cut 2",
				expected_duration_us: 8_000_000,
			},
		};
		const pending = ok(
			doc,
			{
				type: "asset.replace",
				params: {
					segment_id: "seg_clip_b",
					asset: placeholder,
					keep_old: true,
				},
			},
			"ai",
		).doc;
		expect(seg(pending, "seg_clip_b").kind).toBe("video");
		const filled = ok(
			pending,
			{
				type: "asset.fill_placeholder",
				params: {
					placeholder_id: "asset_cut2_job",
					asset: video("asset_cut2_r2", 8_000_000),
					segment: { props: { volume: 1 } },
				},
			},
			"system",
		).doc;
		const s = seg(filled, "seg_clip_b");
		expect([s.asset_id, s.props.volume, s.duration_us]).toEqual([
			"asset_cut2_r2",
			0.3,
			seg(doc, "seg_clip_b").duration_us,
		]);
		expect(findAsset(filled, "asset_cut2_job")).toBeUndefined();
	});

	test("a new placeholder segment turns into a video segment with defaults and a full range", () => {
		const doc = ok(
			start(),
			{
				type: "segment.add",
				params: {
					track_id: "trk_main",
					id: "seg_cut3",
					asset: {
						id: "asset_cut3_job",
						kind: "placeholder",
						provenance: {
							provider: "3d.blender-unity",
							recipe_hash: "d".repeat(64),
						},
						props: { for_kind: "video" },
					},
					at_us: 4_000_000,
					duration_us: 2_000_000,
				},
			},
			"ai",
		).doc;
		expect(seg(doc, "seg_cut3").kind).toBe("placeholder");
		const filled = ok(doc, {
			type: "asset.fill_placeholder",
			params: {
				placeholder_id: "asset_cut3_job",
				asset: video("asset_cut3", 2_000_000),
			},
		}).doc;
		const s = seg(filled, "seg_cut3");
		expect([s.kind, s.source, s.props.volume, s.props.x]).toEqual([
			"video",
			{ in_us: 0, out_us: 2_000_000 },
			1,
			0,
		]);
		expect(
			runner.apply(filled, {
				type: "asset.fill_placeholder",
				params: { placeholder_id: "asset_cut3_job", asset: video("asset_x") },
			}).errors[0]?.code,
		).toBe("not_found");
	});
});

// The editor's own uses of the commands (F7): what the screen's buttons send, checked at the data level.
describe("commands: what the editor's buttons send", () => {
	// covers(command): insert-image, insert-audio
	test("segment.insert puts a picture on the main track without a source range and a sound on an audio track with one", () => {
		const r = ok(start(), [
			{
				type: "segment.insert",
				params: {
					id: "seg_pic",
					asset: {
						id: "asset_pic",
						kind: "image",
						source: { root: "project", path: "media/pic.png", sha256: SHA },
						props: { width: 640, height: 480 },
					},
					at_us: 4_000_000,
				},
			},
			{
				type: "segment.insert",
				params: {
					id: "seg_tone",
					asset: {
						id: "asset_tone",
						kind: "audio",
						source: { root: "project", path: "media/tone.wav", sha256: SHA },
						props: { duration_us: 1_500_000 },
					},
					at_us: 5_000_000,
				},
			},
		]);
		// the picture joins the sample's video track (it becomes the main track) at its end, 3 s long
		expect(r.doc.tracks.find((t) => t.main)?.id).toBe("trk_main");
		expect([
			seg(r.doc, "seg_pic").at_us,
			seg(r.doc, "seg_pic").duration_us,
		]).toEqual([4_000_000, 3_000_000]);
		// the sound is the file's length on the free audio track
		expect(
			r.doc.tracks.find((t) => t.segments.some((s) => s.id === "seg_tone"))?.id,
		).toBe("trk_voice");
		expect(seg(r.doc, "seg_pic").kind).toBe("image");
		expect(seg(r.doc, "seg_pic").source).toBeUndefined();
		expect(seg(r.doc, "seg_tone").source).toEqual({
			in_us: 0,
			out_us: 1_500_000,
		});
		expect(r.changes).toMatchObject({
			seg_pic: "add",
			asset_pic: "add",
			seg_tone: "add",
		});
		// an audio file cannot sit on a picture track
		const wrong = runner.apply(start(), {
			type: "segment.insert",
			params: {
				to: "trk_main",
				asset: {
					kind: "audio",
					source: { root: "project", path: "media/x.wav", sha256: SHA },
					props: { duration_us: 1_000_000 },
				},
				at_us: 9_000_000,
				duration_us: 1_000_000,
			},
		});
		expect(wrong.ok).toBe(false);
	});

	// covers(command): text-add, subtitle-add
	test("text and a subtitle are text segments with their own text asset; a subtitle gets its track and preset", () => {
		const subtitle = {
			font_size: 52,
			font_weight: 600,
			background: "#000000B3",
			style_preset: "sample.subtitle",
		};
		const r = ok(start(), [
			{
				type: "segment.insert",
				params: {
					id: "seg_note",
					asset: { id: "asset_note", kind: "text", props: { text: "텍스트" } },
					at_us: 2_000_000,
					duration_us: 3_000_000,
				},
			},
			{
				type: "track.add",
				params: { id: "trk_sub", type: "visual", name: "자막" },
			},
			{
				type: "segment.insert",
				params: {
					to: "trk_sub",
					id: "seg_sub",
					asset: {
						id: "asset_sub",
						kind: "text",
						props: { text: "자막 한 줄", ...subtitle },
					},
					at_us: 0,
					duration_us: 2_000_000,
					props: { y: 0.7 },
				},
			},
		]);
		expect(findAsset(r.doc, "asset_note")?.props.text).toBe("텍스트");
		// text needs no track: it lands on the free overlay track (the sample's text track is free after 1.5 s)
		expect(
			r.doc.tracks.find((t) => t.segments.some((s) => s.id === "seg_note"))?.id,
		).toBe("trk_text");
		expect(findAsset(r.doc, "asset_sub")?.props).toMatchObject({
			text: "자막 한 줄",
			...subtitle,
		});
		expect(seg(r.doc, "seg_sub").props.y).toBe(0.7);
		expect(r.doc.tracks.find((t) => t.id === "trk_sub")?.name).toBe("자막");
		// two text segments on one track may not overlap
		const clash = runner.apply(r.doc, {
			type: "segment.add",
			params: {
				track_id: "trk_sub",
				asset: { kind: "text", props: { text: "x" } },
				at_us: 1_000_000,
				duration_us: 2_000_000,
			},
		});
		expect(clash.ok).toBe(false);
	});

	// covers(command): audio-fade, audio-volume
	test("volume and fades set by a person are stored and marked; fades longer than the segment are refused", () => {
		const r = ok(start(), {
			type: "segment.set_audio",
			params: {
				segment_id: "seg_voice",
				props: { volume: 0.5, fade_in_us: 200_000, fade_out_us: 300_000 },
			},
		});
		const voice = seg(r.doc, "seg_voice");
		expect([
			voice.props.volume,
			voice.props.fade_in_us,
			voice.props.fade_out_us,
		]).toEqual([0.5, 200_000, 300_000]);
		expect(voice.edited).toMatchObject({
			"props.volume": true,
			"props.fade_in_us": true,
			"props.fade_out_us": true,
		});
		const tooLong = runner.apply(start(), {
			type: "segment.set_audio",
			params: {
				segment_id: "seg_voice",
				props: { fade_in_us: 3_000_000, fade_out_us: 2_000_000 },
			},
		});
		expect(tooLong.errors[0]?.code).toBe("bad_value");
	});
});

describe("asset.refresh_props", () => {
	test("writes probe facts over the stored ones and leaves the rest of the asset alone", () => {
		const doc = start();
		const id = doc.assets.find((a) => a.kind === "video")?.id ?? "";
		const before = doc.assets.find((a) => a.id === id);
		const r = ok(
			doc,
			{
				type: "asset.refresh_props",
				params: { asset_id: id, props: { width: 2160, height: 3840 } },
			},
			"system",
		);
		const after = r.doc.assets.find((a) => a.id === id);
		expect(after?.props).toEqual({
			...before?.props,
			width: 2160,
			height: 3840,
		});
		expect(after?.source).toEqual(before?.source);
		expect(r.doc.tracks).toEqual(doc.tracks);
	});

	test("refuses a prop that is not a probe fact, and a missing asset", () => {
		const doc = start();
		const id = doc.assets.find((a) => a.kind === "video")?.id ?? "";
		const bad = runner.apply(doc, {
			type: "asset.refresh_props",
			params: { asset_id: id, props: { font_size: 12 } },
		});
		expect(bad.ok).toBe(false);
		expect(bad.errors[0]?.path).toBe("params.props.font_size");
		const none = runner.apply(doc, {
			type: "asset.refresh_props",
			params: { asset_id: "asset_nope", props: { width: 1 } },
		});
		expect(none.errors[0]?.code).toBe("not_found");
	});
});

// covers(command): media-bin-add, media-bin-delete
describe("the media bin: asset.add alone, asset.delete, imported files stay (#1094 R5)", () => {
	test("asset.add puts an imported file in the list and leaves every track alone", () => {
		const doc = start();
		const r = ok(
			doc,
			{ type: "asset.add", params: video("asset_bin_new", 4_000_000) },
			"human",
		);
		expect(r.doc.assets.map((a) => a.id)).toContain("asset_bin_new");
		expect(r.doc.tracks).toEqual(doc.tracks);
	});

	test("asset.delete removes an unused asset and refuses one a segment points at (conflict, names the segment)", () => {
		const added = ok(start(), {
			type: "asset.add",
			params: video("asset_bin_new"),
		}).doc;
		const gone = ok(added, {
			type: "asset.delete",
			params: { asset_id: "asset_bin_new" },
		});
		expect(gone.doc.assets.some((a) => a.id === "asset_bin_new")).toBe(false);
		const used = start().tracks.flatMap((t) => t.segments)[0] as Segment;
		const r = runner.apply(start(), {
			type: "asset.delete",
			params: { asset_id: used.asset_id },
		});
		expect(r.ok).toBe(false);
		expect(r.errors[0]?.code).toBe("conflict");
		expect(r.errors[0]?.message).toContain("segment");
		expect(
			runner.apply(start(), {
				type: "asset.delete",
				params: { asset_id: "asset_nope" },
			}).errors[0]?.code,
		).toBe("not_found");
	});

	test("asset.replace keeps the imported file it swapped out in the list; the made asset it swapped out still goes", () => {
		const base = ok(start(), {
			type: "segment.insert",
			params: {
				id: "seg_bin_a",
				asset: video("asset_bin_a"),
				to: "main",
				at_us: 0,
			},
		}).doc;
		const swapped = ok(base, {
			type: "asset.replace",
			params: { segment_id: "seg_bin_a", asset: video("asset_bin_b") },
		});
		expect(swapped.doc.assets.some((a) => a.id === "asset_bin_a")).toBe(true);
		expect(swapped.doc.assets.some((a) => a.id === "asset_bin_b")).toBe(true);
		// deleting the segment leaves its asset in the list, then asset.delete takes it out
		const cut = ok(swapped.doc, {
			type: "segment.delete",
			params: { segment_id: "seg_bin_a" },
		});
		expect(cut.doc.assets.some((a) => a.id === "asset_bin_b")).toBe(true);
		const removed = ok(cut.doc, {
			type: "asset.delete",
			params: { asset_id: "asset_bin_b" },
		});
		expect(removed.doc.assets.some((a) => a.id === "asset_bin_b")).toBe(false);
	});
});

// covers(command): project-settings
describe("project settings: canvas.set and document.set_name (#1141, glossary 프로젝트 설정)", () => {
	test("canvas.set changes the size by a listed ratio and the frame rate, one entry; the same values change nothing", () => {
		const doc = start();
		const size = canvasSizeOf(findCanvasRatio("16:9") as CanvasRatio);
		expect(size).toEqual({ width: 1920, height: 1080 });
		const r = ok(doc, {
			type: "canvas.set",
			params: { ...size, fps_num: 25, fps_den: 1 },
		});
		expect(r.doc.canvas).toEqual({ ...size, fps: { num: 25, den: 1 } });
		expect(r.doc.tracks).toEqual(doc.tracks);
		const again = ok(r.doc, { type: "canvas.set", params: size });
		expect(hashDocument(again.doc)).toBe(hashDocument(r.doc));
	});

	test("canvas.set refuses odd or missing halves, and a new size on a frame project (conflict)", () => {
		const bad = (params: Record<string, number>) =>
			runner.apply(start(), { type: "canvas.set", params }).errors[0]?.code;
		expect(bad({ width: 1081, height: 1920 })).toBe("bad_params");
		expect(bad({ width: 1080 })).toBe("bad_params");
		expect(bad({ fps_num: 30 })).toBe("bad_params");
		expect(bad({})).toBe("bad_params");
		const framed = deepFreeze({ ...sampleDocument(), frame: "letterbox" });
		const r = runner.apply(framed, {
			type: "canvas.set",
			params: { width: 1080, height: 1080 },
		});
		expect(r.errors[0]?.code).toBe("conflict");
		expect(r.errors[0]?.message).toContain("letterbox");
		// the frame rate of a frame project can change
		const fps = ok(framed, {
			type: "canvas.set",
			params: { fps_num: 60, fps_den: 1 },
		});
		expect(fps.doc.canvas.fps).toEqual({ num: 60, den: 1 });
	});

	test("the ratio list: short side 1080, even long side, 9:16 is the shorts canvas; 원본 reads the first picture or video", () => {
		for (const r of CANVAS_RATIOS) {
			const s = canvasSizeOf(r);
			expect(Math.min(s.width, s.height)).toBe(1080);
			expect((s.width % 2) + (s.height % 2)).toBe(0);
		}
		expect(ratioOfCanvas({ width: 1080, height: 1920 })?.id).toBe("9:16");
		expect(canvasSizeOf(findCanvasRatio("2.35:1") as CanvasRatio)).toEqual({
			width: 2538,
			height: 1080,
		});
		expect(
			originalCanvasSize([
				{ ...video("a"), kind: "audio", props: {} },
				{ ...video("b"), props: { width: 1281, height: 721 } },
			] as never),
		).toEqual({ width: 1282, height: 722 });
		expect(originalCanvasSize([])).toBeUndefined();
	});

	test("document.set_name renames the video and refuses an empty name", () => {
		const r = ok(start(), {
			type: "document.set_name",
			params: { name: "  새 이름 " },
		});
		expect(r.doc.name).toBe("새 이름");
		expect(
			runner.apply(start(), {
				type: "document.set_name",
				params: { name: "   " },
			}).errors[0]?.code,
		).toBe("bad_params");
	});
});

test("exported picture looks and the order of the default command list", () => {
	expect(PICTURE_LOOK_COMMANDS).toEqual([
		SetMaskCommand,
		SetChromaKeyCommand,
		SetBackdropCommand,
		SetMotionBlurCommand,
	]);
	const registry = createDefaultCommands();
	expect(registry.get("segment.split")).toBeInstanceOf(SplitSegmentCommand);
	const list = registry.list().map((handler) => handler.type);
	for (const Look of PICTURE_LOOK_COMMANDS)
		expect(registry.get(new Look().type)).toBeInstanceOf(Look);
	const mask = list.indexOf("segment.set_mask");
	expect(list.slice(mask, mask + 8)).toEqual([
		"segment.set_mask",
		"segment.set_lut",
		"segment.set_hsl",
		"segment.set_curves",
		"segment.set_wheels",
		"segment.set_chroma_key",
		"segment.set_backdrop",
		"segment.set_motion_blur",
	]);
	expect(
		(registry.describe() as { type: string }[]).map((command) => command.type),
	).toEqual(list);
});

test("the command table documents every registered command exactly once", () => {
	const readme = readFileSync(new URL("./README.md", import.meta.url), "utf8");
	const table = readme.split("## 명령 목록\n")[1]?.split("\n## ")[0] ?? "";
	const names = [...table.matchAll(/^\| [^|]+\|/gm)].flatMap((row) =>
		[...row[0].matchAll(/`[^`]+`/g)].map((entry) => entry[0].slice(1, -1)),
	);
	expect(names.sort()).toEqual(
		createDefaultCommands()
			.list()
			.map((command) => command.type)
			.sort(),
	);
});

test("new nodes cannot take the project UUID; an old document keeps its node and reports both edits", () => {
	const doc = start();
	const add: Command = {
		type: "track.add",
		params: { type: "audio", id: doc.id },
	};
	const rename: Command = {
		type: "document.set_name",
		params: { name: "changed" },
	};
	const rejected = runner.apply(doc, [add, rename]);
	expect(rejected.ok).toBe(false);
	expect(rejected.errors[0]?.code).toBe("duplicate_id");
	expect(rejected.doc).toBe(doc);

	const legacy = parseDocument(
		JSON.stringify({
			...doc,
			tracks: doc.tracks.map((track, i) =>
				i === 0 ? { ...track, id: doc.id } : track,
			),
		}),
		{ kinds },
	);
	if (!legacy.ok) throw new Error(JSON.stringify(legacy.errors));
	const edited = runner.apply(legacy.doc, [
		rename,
		{ type: "track.set", params: { track_id: doc.id, name: "legacy" } },
	]);
	expect(edited.ok).toBe(true);
	expect(edited.changes).toEqual({ [doc.id]: "update", "@document": "update" });
	expect(edited.doc.tracks[0]?.id).toBe(doc.id);
});
