// The pure rules behind the 속도 slider, the 속도 cards, the keyframe diamonds (사본, 삭제, < >), the section
// 초기화 and the automatic 조정 (#1160), run through the real command runner. The screen side is
// clip-look.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { findSegment, type VideoDocument } from "@fishcut/core/document";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	ADJUST_FIELDS,
	addCurvePoint,
	applyAdjustToAllCommands,
	autoAdjustValues,
	balanceValues,
	CUSTOM_CURVE_START,
	copyMark,
	curvePresetOf,
	deleteMarkCommands,
	EASING_GRID,
	keyframeMarks,
	markEasingCommands,
	matchValues,
	moveMarkCommands,
	neighbourKeyframe,
	pasteKeyframeCommands,
	pictureStats,
	resetFieldsCommands,
	SPEED_CURVE_PRESETS,
	SPEED_SLIDER,
	sliderToSpeed,
	speedCurveCommand,
	speedToSlider,
} from "../src/features/edit/index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const apply = (doc: VideoDocument, commands: unknown[]) => {
	const r = runner.apply(doc, commands as never);
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
};
const clipOf = (doc: VideoDocument) =>
	findSegment(doc, "seg_clip_a")?.segment ?? (undefined as never);

describe("the 속도 slider", () => {
	test("log scale: the ends are 0.1x and 100x, 1x a third of the way, and every step moves the speed", () => {
		expect(sliderToSpeed(0)).toBe(0.1);
		expect(sliderToSpeed(SPEED_SLIDER)).toBe(100);
		expect(speedToSlider(1)).toBe(100);
		for (let p = 0; p < SPEED_SLIDER; p++)
			expect(sliderToSpeed(p + 1)).toBeGreaterThan(sliderToSpeed(p));
	});
});

describe("keyframe diamonds", () => {
	test("one mark per time over all props; a move and an easing are one batch for every prop there", () => {
		let doc = apply(sampleDocument(), [
			{
				type: "keyframe.set",
				params: { segment_id: "seg_clip_a", prop: "x", at_us: 0, value: 0 },
			},
			{
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "opacity",
					at_us: 0,
					value: 1,
				},
			},
			{
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "opacity",
					at_us: 1_000_000,
					value: 0,
				},
			},
		]);
		const marks = keyframeMarks(clipOf(doc));
		expect(marks.map((m) => [m.at_us, [...m.props].sort(), m.easing])).toEqual([
			[0, ["opacity", "x"], "linear"],
			[1_000_000, ["opacity"], "linear"],
		]);
		const first = marks[0] as (typeof marks)[number];
		doc = apply(doc, moveMarkCommands(doc, clipOf(doc), first, 500_000));
		expect(keyframeMarks(clipOf(doc)).map((m) => m.at_us)).toEqual([
			500_000, 1_000_000,
		]);
		const moved = keyframeMarks(clipOf(doc))[0] as (typeof marks)[number];
		doc = apply(doc, markEasingCommands(clipOf(doc), moved, "ease_out"));
		expect(keyframeMarks(clipOf(doc))[0]?.easing).toBe("ease_out");
		// past the segment's end the move stops at its last microsecond
		expect(moveMarkCommands(doc, clipOf(doc), moved, 9e9)).toEqual(
			moved.props.map((prop) => ({
				type: "keyframe.move",
				params: {
					segment_id: "seg_clip_a",
					prop,
					at_us: 500_000,
					to_us: 2_000_000,
				},
			})),
		);
	});

	test("초기화 clears adjustment values and keyframes and nothing else", () => {
		const doc = apply(sampleDocument(), [
			{
				type: "segment.set_adjust",
				params: { segment_id: "seg_clip_a", props: { brightness: 0.4 } },
			},
			{
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "tint",
					at_us: 0,
					value: 0.2,
				},
			},
			{
				type: "keyframe.set",
				params: { segment_id: "seg_clip_a", prop: "x", at_us: 0, value: 0.2 },
			},
		]);
		const reset = apply(doc, resetFieldsCommands(clipOf(doc), ADJUST_FIELDS));
		expect("brightness" in clipOf(reset).props).toBe(false);
		expect(Object.keys(clipOf(reset).keyframes ?? {})).toEqual(["x"]);
	});
});

describe("속도 cards", () => {
	test("six presets after 없음 and 사용자 지정; a preset is named back; + puts a point between its neighbours", () => {
		expect(SPEED_CURVE_PRESETS.map((p) => p.label)).toEqual([
			"몽타주",
			"영웅",
			"총알",
			"점프컷",
			"플래시 인",
			"플래시 아웃",
		]);
		const hero = SPEED_CURVE_PRESETS[1];
		const doc = apply(sampleDocument(), [
			speedCurveCommand("seg_clip_a", hero?.points ?? []),
		]);
		expect(curvePresetOf(clipOf(doc))).toBe("hero");
		const custom = apply(sampleDocument(), [
			speedCurveCommand("seg_clip_a", CUSTOM_CURVE_START),
		]);
		expect(curvePresetOf(clipOf(custom))).toBeUndefined();
		const added = addCurvePoint(
			[
				{ x: 0, speed: 1 },
				{ x: 1, speed: 4 },
			],
			0.5,
		);
		expect(added).toEqual([
			{ x: 0, speed: 1 },
			{ x: 0.5, speed: 2 },
			{ x: 1, speed: 4 },
		]);
		// not at the ends, not on a point
		expect(addCurvePoint(added, 0.005)).toEqual(added);
		expect(addCurvePoint(added, 0.502)).toEqual(added);
	});
});

describe("keyframe 사본, 삭제 and < >", () => {
	test("a copy pastes with its value and curve; 삭제 takes every prop at that time; < > step over keyframe times", () => {
		let doc = apply(sampleDocument(), [
			{
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "opacity",
					at_us: 200_000,
					value: 0.2,
				},
			},
			{
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "x",
					at_us: 200_000,
					value: 0.1,
				},
			},
			{
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "opacity",
					at_us: 900_000,
					value: 1,
				},
			},
			{
				type: "keyframe.set_easing",
				params: {
					segment_id: "seg_clip_a",
					prop: "opacity",
					at_us: 200_000,
					easing: "back_out",
				},
			},
		]);
		const clip = clipOf(doc);
		const [first] = keyframeMarks(clip);
		expect(first?.props).toEqual(["opacity", "x"]);
		const copied = copyMark(clip, first as never);
		doc = apply(doc, pasteKeyframeCommands(clip, copied, 1_500_000));
		const pasted = clipOf(doc).keyframes?.opacity?.find(
			(k) => k.at_us === 1_500_000,
		);
		expect(pasted).toMatchObject({
			value: 0.2,
			interp: "bezier",
			bezier: [0.34, 1.56, 0.64, 1],
		});
		expect(clipOf(doc).keyframes?.x?.map((k) => k.at_us)).toEqual([
			200_000, 1_500_000,
		]);
		doc = apply(doc, deleteMarkCommands(clipOf(doc), first as never));
		expect(clipOf(doc).keyframes?.opacity?.map((k) => k.at_us)).toEqual([
			900_000, 1_500_000,
		]);
		expect(
			neighbourKeyframe(clipOf(doc), ["opacity", "x"], 1_000_000, "prev"),
		).toBe(900_000);
		expect(
			neighbourKeyframe(clipOf(doc), ["opacity", "x"], 1_000_000, "next"),
		).toBe(1_500_000);
		expect(
			neighbourKeyframe(clipOf(doc), ["opacity"], 900_000, "prev"),
		).toBeUndefined();
	});

	test("the 곡선 프리셋 window has 14 cards, 멈춤 first", () => {
		expect(EASING_GRID).toHaveLength(14);
		expect(EASING_GRID[0]).toBe("hold");
	});
});

describe("a section's 초기화 and the automatic 조정", () => {
	test("초기화 clears the section's fields through their own commands and drops their keyframes, one batch", () => {
		let doc = apply(sampleDocument(), [
			{
				type: "segment.set_blend",
				params: { segment_id: "seg_clip_a", props: { blend: "screen" } },
			},
			{
				type: "segment.set_transform",
				params: { segment_id: "seg_clip_a", props: { opacity: 0.5 } },
			},
			{
				type: "keyframe.set",
				params: {
					segment_id: "seg_clip_a",
					prop: "opacity",
					at_us: 0,
					value: 0.3,
				},
			},
		]);
		const batch = resetFieldsCommands(clipOf(doc), ["blend", "opacity"]);
		expect(batch.map((c) => c.type)).toEqual([
			"segment.set_blend",
			"segment.set_transform",
			"keyframe.remove",
		]);
		doc = apply(doc, batch);
		// blend is optional (it goes); opacity is required (back to its default 1)
		expect("blend" in clipOf(doc).props).toBe(false);
		expect(clipOf(doc).props.opacity).toBe(1);
		expect(resetFieldsCommands(clipOf(doc), ["blend", "opacity"])).toEqual([]);
		expect(clipOf(doc).keyframes?.opacity).toBeUndefined();
	});

	test("stats of a warm dark picture: 자동 조정 brightens and cools it, 색 보정 makes it grey, 색상 맞춤 follows a reference", () => {
		const fill = (r: number, g: number, b: number) => {
			const data = new Uint8ClampedArray(64 * 4);
			for (let i = 0; i < 64; i++) data.set([r, g, b, 255], i * 4);
			return data;
		};
		const warm = pictureStats(fill(90, 60, 40));
		expect(warm.l).toBeLessThan(0.3);
		const auto = autoAdjustValues(warm);
		expect(auto.exposure).toBeGreaterThan(0);
		expect(auto.temperature).toBeLessThan(0);
		const wb = balanceValues(warm);
		// applying the balance: red and blue meet
		const r = (90 / 255) * (1 + 0.2 * (wb.temperature ?? 0));
		const b = (40 / 255) * (1 - 0.2 * (wb.temperature ?? 0));
		expect(Math.abs(r - b)).toBeLessThan(Math.abs(90 - 40) / 255);
		const grey = pictureStats(fill(120, 120, 120));
		expect(balanceValues(grey)).toEqual({ temperature: 0, tint: 0 });
		const m = matchValues(grey, warm);
		expect(m.temperature).toBeGreaterThan(0);
		expect(m.exposure).toBeLessThan(0);
		// a picture matched to itself needs nothing
		expect(matchValues(warm, warm)).toEqual({
			exposure: 0,
			temperature: 0,
			tint: 0,
			saturation: 0,
		});
	});
});

test("전체 적용 copies LUT and strength to other pictures and keeps existing LUTs when the source has none", () => {
	const props = { lut: "luts/test.cube", lut_intensity: 0.35 };
	const doc = apply(sampleDocument(), [
		{ type: "segment.set_lut", params: { segment_id: "seg_clip_a", props } },
	]);
	const copied = apply(doc, applyAdjustToAllCommands(doc, clipOf(doc), 0));
	expect(findSegment(copied, "seg_clip_b")?.segment.props).toMatchObject(props);
	const kept = apply(
		copied,
		applyAdjustToAllCommands(copied, clipOf(sampleDocument()), 0),
	);
	expect(findSegment(kept, "seg_clip_b")?.segment.props).toMatchObject(props);
});
