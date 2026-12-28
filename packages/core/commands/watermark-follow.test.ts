// 워터마크 follow their 도형 in time (#1252): segment.move, segment.trim and segment.split of a 도형 (solid) take the
// watermarks put on it (watermark_owner_id) along in the same command, one history entry that one undo reverses.
import { describe, expect, test } from "bun:test";
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
	deepFreeze,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { History } from "../history/index.ts";
import { kinds, SHA } from "../test/fixtures/sample-document.ts";
import { type Command, CommandRunner, createDefaultCommands } from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const SEC = 1_000_000;

/**
 * A 도형 at 1-3 s on "shape-track" with a 글자 워터마크 at 1-3 s on "wm-track" (keyframed opacity at 0.5 s and 1.5 s
 * into it), and another 글자 at 5-6 s on the same watermark track (in the way of a 2 s move).
 */
function shapeDoc(): VideoDocument {
	const shape = createAsset(kinds, {
		id: "shape",
		kind: "solid",
		props: { color: "#FFFFFF", width: 1080, height: 1920 },
	});
	const label = createAsset(kinds, {
		id: "label",
		kind: "text",
		props: { text: "내 이미지" },
	});
	const logo = createAsset(kinds, {
		id: "logo",
		kind: "image",
		source: { root: "project", path: "logo.png", sha256: SHA },
		props: { width: 200, height: 100 },
	});
	const doc: VideoDocument = {
		...createDocument({
			name: "watermarks",
			id: "6d1f0c2b-4a3e-4b5c-9d7e-8f9a0b1c2d3e",
		}),
		assets: [shape, label, logo],
		tracks: [
			createTrack({
				id: "shape-track",
				type: "visual",
				layer: 1,
				segments: [
					createSegment(kinds, {
						id: "box",
						kind: "solid",
						asset_id: "shape",
						at_us: 1 * SEC,
						duration_us: 2 * SEC,
					}),
				],
			}),
			createTrack({
				id: "wm-track",
				type: "visual",
				layer: 2,
				segments: [
					{
						...createSegment(kinds, {
							id: "wm",
							kind: "text",
							asset_id: "label",
							at_us: 1 * SEC,
							duration_us: 2 * SEC,
							props: { watermark_owner_id: "box", repeat_mode: "grid" },
						}),
						keyframes: {
							opacity: [
								{ at_us: 0.5 * SEC, value: 0.2, interp: "linear" },
								{ at_us: 1.5 * SEC, value: 0.8, interp: "linear" },
							],
						},
					},
					createSegment(kinds, {
						id: "other",
						kind: "text",
						asset_id: "label",
						at_us: 5 * SEC,
						duration_us: 1 * SEC,
					}),
				],
			}),
			createTrack({
				id: "wm-image-track",
				type: "visual",
				layer: 3,
				segments: [
					createSegment(kinds, {
						id: "wm-image",
						kind: "image",
						asset_id: "logo",
						at_us: 1 * SEC,
						duration_us: 2 * SEC,
						props: { watermark_owner_id: "box" },
					}),
				],
			}),
		],
	};
	expect(validateDocument(doc, kinds)).toEqual([]);
	return deepFreeze(doc);
}

const all = (doc: VideoDocument): Segment[] =>
	doc.tracks.flatMap((t) => t.segments);
const seg = (doc: VideoDocument, id: string) =>
	all(doc).find((s) => s.id === id) as Segment;
const trackOf = (doc: VideoDocument, id: string) =>
	doc.tracks.find((t) => t.segments.some((s) => s.id === id))?.id;

/** One command through History: the result, the entry count, and the document after one undo. */
function once(params: Command) {
	const before = shapeDoc();
	const history = new History(runner, before);
	const r = history.apply(params, { actor: "human", label: params.type });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	const after = history.doc;
	expect(validateDocument(after, kinds)).toEqual([]);
	const entries = history.entries.length;
	history.undo();
	return { before, after, entries, undone: history.doc };
}

// covers(command): shape-watermark
describe("워터마크 follow their 도형 in time (#1252)", () => {
	test("segment.move: the watermarks move by the same Δ; one in the way goes onto a new track above; one undo", () => {
		const { before, after, entries, undone } = once({
			type: "segment.move",
			params: { segment_id: "box", at_us: 4.5 * SEC },
		} as Command);
		expect(entries).toBe(1);
		expect(seg(after, "box").at_us).toBe(4.5 * SEC);
		// 글자 워터마크 4.5-6.5 s would overlap "other" (5-6 s) on wm-track: it goes up, same Δ
		const wm = seg(after, "wm");
		expect([wm.at_us, wm.duration_us]).toEqual([4.5 * SEC, 2 * SEC]);
		expect(trackOf(after, "wm")).not.toBe("wm-track");
		expect(trackOf(after, "other")).toBe("wm-track");
		expect(seg(after, "other").at_us).toBe(5 * SEC);
		// the image one is alone on its track: it stays there
		expect(seg(after, "wm-image").at_us).toBe(4.5 * SEC);
		expect(trackOf(after, "wm-image")).toBe("wm-image-track");
		// keyframes are segment-relative: unchanged by a move
		expect(wm.keyframes).toEqual(seg(before, "wm").keyframes);
		expect(undone).toEqual(before);
	});

	test("segment.move of the watermark alone or of another segment leaves the 도형's watermarks be", () => {
		const { after } = once({
			type: "segment.move",
			params: { segment_id: "wm-image", at_us: 0 },
		} as Command);
		expect(seg(after, "wm-image").at_us).toBe(0);
		expect(seg(after, "box").at_us).toBe(1 * SEC);
		expect(seg(after, "wm").at_us).toBe(1 * SEC);
	});

	test("segment.trim: the watermarks take the 도형's start and length; keyframes keep their instants; one undo", () => {
		const start = once({
			type: "segment.trim",
			params: { segment_id: "box", edge: "start", to_us: 1.5 * SEC },
		} as Command);
		expect(start.entries).toBe(1);
		for (const id of ["wm", "wm-image"]) {
			const w = seg(start.after, id);
			expect([w.at_us, w.duration_us]).toEqual([1.5 * SEC, 1.5 * SEC]);
		}
		// keys keep their timeline instants: 1.5 s and 2.5 s are 0 s and 1 s into the watermark that starts at 1.5 s
		expect(seg(start.after, "wm").keyframes?.opacity).toEqual([
			{ at_us: 0, value: 0.2, interp: "linear" },
			{ at_us: 1 * SEC, value: 0.8, interp: "linear" },
		]);
		const later = once({
			type: "segment.trim",
			params: { segment_id: "box", edge: "start", to_us: 2 * SEC },
		} as Command);
		// the move that crosses the new start is cut on it: the watermark keeps the value it had there
		expect(seg(later.after, "wm").keyframes?.opacity).toEqual([
			{ at_us: 0, value: 0.5, interp: "linear" },
			{ at_us: 0.5 * SEC, value: 0.8, interp: "linear" },
		]);
		expect(start.undone).toEqual(start.before);

		const end = once({
			type: "segment.trim",
			params: { segment_id: "box", edge: "end", to_us: 4 * SEC },
		} as Command);
		for (const id of ["wm", "wm-image"]) {
			const w = seg(end.after, id);
			expect([w.at_us, w.duration_us]).toEqual([1 * SEC, 3 * SEC]);
		}
		expect(seg(end.after, "wm").keyframes).toEqual(
			seg(end.before, "wm").keyframes,
		);
		expect(end.undone).toEqual(end.before);
	});

	test("segment.split: each half of the 도형 keeps its own watermarks, cut at the same instant; one undo", () => {
		const { after, entries, undone, before } = once({
			type: "segment.split",
			params: { segment_id: "box", at_us: 2 * SEC, new_id: "box-right" },
		} as Command);
		expect(entries).toBe(1);
		const owned = (shape: string) =>
			all(after)
				.filter((s) => s.props.watermark_owner_id === shape)
				.map((s) => [s.kind, s.at_us, s.duration_us])
				.sort();
		expect(owned("box")).toEqual([
			["image", 1 * SEC, 1 * SEC],
			["text", 1 * SEC, 1 * SEC],
		]);
		expect(owned("box-right")).toEqual([
			["image", 2 * SEC, 1 * SEC],
			["text", 2 * SEC, 1 * SEC],
		]);
		// the right half of the 글자 워터마크 sits on the same track, next to its left half
		const rightText = all(after).find(
			(s) => s.props.watermark_owner_id === "box-right" && s.kind === "text",
		) as Segment;
		expect(trackOf(after, rightText.id)).toBe("wm-track");
		expect(undone).toEqual(before);
	});

	// #1252, 3636af5a4. For every generated edit the two complete watermarks must have the owner's interval.
	test("moves and trims of a shape carry its image and text without disturbing other clips", () => {
		for (let step = 1; step <= 10; step++) {
			for (const edit of ["move", "start", "end"]) {
				const target = edit === "move" ? step * 700_001 : SEC + step * 111_113;
				const command: Command =
					edit === "move"
						? {
								type: "segment.move",
								params: { segment_id: "box", at_us: target },
							}
						: {
								type: "segment.trim",
								params: { segment_id: "box", edge: edit, to_us: target },
							};
				const { before, after, undone, entries } = once(command);
				const expectedStart = edit === "end" ? SEC : target;
				const expectedLength =
					edit === "move"
						? 2 * SEC
						: edit === "start"
							? 3 * SEC - target
							: target - SEC;
				for (const id of ["box", "wm", "wm-image"]) {
					const s = seg(after, id);
					expect(
						[s.at_us, s.duration_us],
						JSON.stringify({ edit, target, id }),
					).toEqual([expectedStart, expectedLength]);
				}
				expect(seg(after, "other")).toEqual(seg(before, "other"));
				expect(entries).toBe(1);
				expect(undone).toBe(before);
			}
		}
	});

	// #1252, 3636af5a4. The independent model intersects each watermark with each half of the owner.
	test("splitting a shape partitions every contained watermark at the cut and one undo restores it", () => {
		const fixture = shapeDoc();
		// A small exhaustive timeline includes touching both ends, exactly hitting the cut, straddling and missing it.
		for (let left = 0; left < 5; left++) {
			for (let right = left + 1; right <= 5; right++) {
				const start = SEC + left * (SEC / 5);
				const end = SEC + right * (SEC / 5);
				const before = {
					...fixture,
					tracks: fixture.tracks.map((track) => ({
						...track,
						segments: track.segments.map((s) =>
							s.id === "wm-image"
								? { ...s, at_us: start, duration_us: end - start }
								: s,
						),
					})),
				};
				for (let point = 1; point <= 5; point++) {
					const cut = SEC + point * (SEC / 5);
					const history = new History(runner, before);
					const result = history.apply(
						{
							type: "segment.split",
							params: { segment_id: "box", at_us: cut, new_id: "box-right" },
						},
						{ actor: "human", label: "Split shape" },
					);
					expect(result.ok).toBe(true);
					const actual = all(history.doc)
						.filter((s) => s.asset_id === "logo")
						.sort((a, b) => a.at_us - b.at_us)
						.map((s) => [
							s.props.watermark_owner_id,
							s.at_us,
							s.at_us + s.duration_us,
						]);
					const expected = [];
					if (start < cut) expected.push(["box", start, Math.min(end, cut)]);
					if (end > cut)
						expected.push(["box-right", Math.max(start, cut), end]);
					expect(actual, JSON.stringify({ start, end, cut })).toEqual(expected);
					expect(history.undo()).toHaveLength(1);
					expect(history.doc).toBe(before);
				}
			}
		}
	});

	test("segment.split: a watermark that starts after the cut moves to the right half whole", () => {
		const r = runner.apply(
			shapeDoc(),
			[
				{
					type: "segment.trim",
					params: { segment_id: "wm-image", edge: "start", to_us: 2.5 * SEC },
				},
				{
					type: "segment.split",
					params: { segment_id: "box", at_us: 2 * SEC, new_id: "box-right" },
				},
			] as Command[],
			{ actor: "human" },
		);
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		const image = seg(r.doc, "wm-image");
		expect(image.props.watermark_owner_id).toBe("box-right");
		expect([image.at_us, image.duration_us]).toEqual([2.5 * SEC, 0.5 * SEC]);
	});
});

test("a locked dependent prevents a destructive batch, and an explicit unlock applies to subsequent edits", () => {
	const initial = runner.apply(shapeDoc(), {
		type: "track.set",
		params: { track_id: "wm-track", locked: true },
	}).doc;
	const unlock = {
		type: "track.set",
		params: { track_id: "wm-track", locked: false },
	};
	const commands: Command[] = [
		{ type: "segment.split", params: { segment_id: "wm", at_us: 2 * SEC } },
		{
			type: "segment.set_disabled",
			params: { segment_id: "wm", disabled: true },
		},
		{ type: "text.set_content", params: { segment_id: "wm", text: "changed" } },
		{ type: "segment.delete", params: { segment_id: "box" } },
	];
	for (const actor of ["human", "ai"] as const) {
		for (const command of commands) {
			const result = runner.apply(initial, command, { actor });
			expect(result.errors[0]?.code).toBe("conflict");
			expect(result.doc).toBe(initial);
			expect(runner.apply(initial, [unlock, command], { actor }).ok).toBe(true);
		}
	}
});
