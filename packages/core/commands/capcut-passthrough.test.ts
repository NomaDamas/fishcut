// Commands keep the CapCut field (#1298): every node a command keeps comes out with its `capcut` field unchanged, a
// split gives both halves the original's field, and a CapCut 조각 (kind capcut) moves with the edits like any 조각.
// The CapCut codec relies on this to write an edited draft without losing what the core does not model.
import { describe, expect, test } from "bun:test";
import {
	type CapcutFields,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { History } from "../history/index.ts";
import { canonicalJson, type Json } from "../kernel/index.ts";
import {
	CC,
	capcutShapedDocument,
} from "../test/fixtures/capcut-shaped-document.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import { CommandRunner, createDefaultCommands } from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

function run(
	doc: VideoDocument,
	type: string,
	params: { [k: string]: Json },
): VideoDocument {
	const r = runner.apply(doc, { type, params }, { actor: "human" });
	if (!r.ok) throw new Error(`${type}: ${JSON.stringify(r.errors)}`);
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}

/** The CapCut field of every node by id ("" is the document), as canonical JSON. */
function fields(doc: VideoDocument): Map<string, string | undefined> {
	const out = new Map<string, string | undefined>();
	const put = (id: string, f: CapcutFields | undefined) =>
		out.set(id, f === undefined ? undefined : canonicalJson(f));
	put("", doc.capcut);
	for (const t of doc.tracks) {
		put(t.id, t.capcut);
		for (const s of t.segments) put(s.id, s.capcut);
	}
	for (const a of doc.assets) put(a.id, a.capcut);
	return out;
}

/** Every node of `after` that was in `before` (or was copied from one, `copies`: new id -> source id) has its field. */
function expectKept(
	before: VideoDocument,
	after: VideoDocument,
	copies: { [newId: string]: string } = {},
): void {
	const was = fields(before);
	for (const [id, now] of fields(after)) {
		const from = was.has(id) ? id : copies[id];
		if (from === undefined) continue;
		expect({ id, field: now }).toEqual({ id, field: was.get(from) });
	}
}

const seg = (doc: VideoDocument, id: string): Segment => {
	for (const t of doc.tracks)
		for (const s of t.segments) if (s.id === id) return s;
	throw new Error(`no segment ${id}`);
};

describe("commands keep the CapCut field (#1298)", () => {
	test("a split gives both halves the original's CapCut fields; the rest is untouched", () => {
		const doc = capcutShapedDocument();
		const right = "0000000B-0000-4000-8000-0000000000A1";
		const next = run(doc, "segment.split", {
			segment_id: CC.clipA,
			at_us: 1_000_000,
			new_id: right,
		});
		expect(seg(next, CC.clipA).duration_us).toBe(1_000_000);
		expect(seg(next, right).at_us).toBe(1_000_000);
		expectKept(doc, next, { [right]: CC.clipA });
		expect(seg(next, right).capcut).toEqual(
			seg(doc, CC.clipA).capcut as CapcutFields,
		);
		// the CapCut field is CapCut's import base: a split changes core fields only
		expect(seg(next, CC.clipA).capcut?.target_timerange).toEqual({
			start: 0,
			duration: 3_000_000,
		});
	});

	test("timeline edits, props, keyframes, tracks, canvas and name keep every node's CapCut field", () => {
		const steps: [string, { [k: string]: Json }][] = [
			["segment.trim", { segment_id: CC.clipB, edge: "end", to_us: 4_500_000 }],
			["segment.move", { segment_id: CC.caption, at_us: 2_000_000 }],
			[
				"segment.move",
				{ segment_id: CC.sticker, track_id: CC.textTrack, at_us: 4_000_000 },
			],
			["segment.set_transform", { segment_id: CC.clipA, props: { x: 0.25 } }],
			["segment.set_speed", { segment_id: CC.clipB, speed: 2 }],
			["segment.set_audio", { segment_id: CC.music, props: { volume: 0.5 } }],
			[
				"keyframe.set",
				{ segment_id: CC.clipA, prop: "opacity", at_us: 0, value: 0.5 },
			],
			["segment.set_disabled", { segment_id: CC.caption, disabled: true }],
			["text.set_content", { segment_id: CC.caption, text: "바뀐 가짜 자막" }],
			["track.set", { track_id: CC.audioTrack, muted: true, name: "음악" }],
			["track.set_layer", { track_id: CC.stickerTrack, layer: 9 }],
			["canvas.set", { width: 1920, height: 1080 }],
			["document.set_name", { name: "fishcut-test-renamed" }],
			[
				"asset.refresh_props",
				{ asset_id: CC.musicAsset, props: { duration_us: 9_500_000 } },
			],
		];
		let doc = capcutShapedDocument();
		for (const [type, params] of steps) {
			const next = run(doc, type, params);
			expect(next).not.toBe(doc);
			expectKept(doc, next);
			doc = next;
		}
		expect(seg(doc, CC.sticker).at_us).toBe(4_000_000);
		expect(doc.tracks.find((t) => t.id === CC.audioTrack)?.muted).toBe(true);
		expect(doc.capcut).toEqual(capcutShapedDocument().capcut as CapcutFields);
	});

	test("deleting a 조각 drops its CapCut field with it; the magnet pulls the next one, CapCut 조각 too", () => {
		let doc = capcutShapedDocument();
		// put the CapCut 조각 on the main track, after the two clips
		doc = run(doc, "segment.move", {
			segment_id: CC.sticker,
			track_id: CC.mainTrack,
			at_us: 5_000_000,
		});
		const before = doc;
		const next = run(doc, "segment.delete", { segment_id: CC.clipA });
		expect(fields(next).has(CC.clipA)).toBe(false);
		expectKept(before, next);
		// the magnet closes the gap: clipB and the CapCut 조각 move left by clipA's length
		expect(seg(next, CC.clipB).at_us).toBe(0);
		expect(seg(next, CC.sticker).at_us).toBe(2_000_000);
	});

	test("undo gives back the document with every CapCut field, byte for byte", () => {
		const doc = capcutShapedDocument();
		const history = new History(runner, doc);
		for (const [type, params] of [
			["segment.split", { segment_id: CC.clipB, at_us: 4_000_000 }],
			["segment.delete", { segment_id: CC.music }],
			["track.close_gaps", { track_id: CC.mainTrack }],
		] as const)
			history.apply({ type, params }, { actor: "ai", label: type });
		expect(canonicalJson(history.doc)).not.toBe(canonicalJson(doc));
		for (let i = 0; i < 3; i++) history.undo();
		expect(canonicalJson(history.doc)).toBe(canonicalJson(doc));
	});
});

/**
 * The base fields of a 조각 whose core value no longer matches the base copy in its CapCut field. This is how the codec
 * finds what an edit changed: it compares the core value with the base copy, and never trusts the CapCut field to be
 * current (after a split both halves carry the same, now stale, copy).
 */
function staleBase(s: Segment): string[] {
	const base = s.capcut ?? {};
	const stale: string[] = [];
	const target = { start: s.at_us, duration: s.duration_us };
	if (canonicalJson(base.target_timerange ?? null) !== canonicalJson(target))
		stale.push("target_timerange");
	const source = s.source
		? { start: s.source.in_us, duration: s.source.out_us - s.source.in_us }
		: null;
	if (canonicalJson(base.source_timerange ?? null) !== canonicalJson(source))
		stale.push("source_timerange");
	return stale;
}

/** staleBase of every 조각 that has a stale base field. */
function staleMap(doc: VideoDocument): { [id: string]: string[] } {
	const out: { [id: string]: string[] } = {};
	for (const t of doc.tracks)
		for (const s of t.segments) {
			const stale = staleBase(s);
			if (stale.length > 0) out[s.id] = stale;
		}
	return out;
}

describe("an edited 조각's base copy is found stale by comparison (#1298)", () => {
	test("as imported, every 조각's base copy matches its core fields", () => {
		expect(staleMap(capcutShapedDocument())).toEqual({});
	});

	test("move: only the moved 조각's target range is stale", () => {
		const next = run(capcutShapedDocument(), "segment.move", {
			segment_id: CC.caption,
			at_us: 2_000_000,
		});
		expect(staleMap(next)).toEqual({ [CC.caption]: ["target_timerange"] });
	});

	test("trim: the trimmed 조각's target and source ranges are stale, nothing else", () => {
		const next = run(capcutShapedDocument(), "segment.trim", {
			segment_id: CC.clipB,
			edge: "end",
			to_us: 4_500_000,
		});
		expect(staleMap(next)).toEqual({
			[CC.clipB]: ["target_timerange", "source_timerange"],
		});
	});

	test("split: both halves carry the original's CapCut field, and both are found stale against it", () => {
		const doc = capcutShapedDocument();
		const right = "0000000B-0000-4000-8000-0000000000A1";
		const next = run(doc, "segment.split", {
			segment_id: CC.clipA,
			at_us: 1_000_000,
			new_id: right,
		});
		const left = seg(next, CC.clipA);
		const half = seg(next, right);
		// the CapCut field alone cannot tell the halves apart: it is the same copy of the original
		expect(half.capcut).toEqual(left.capcut as CapcutFields);
		expect(left.capcut?.target_timerange).toEqual({
			start: 0,
			duration: 3_000_000,
		});
		// comparing the core values does
		expect(staleMap(next)).toEqual({
			[CC.clipA]: ["target_timerange", "source_timerange"],
			[right]: ["target_timerange", "source_timerange"],
		});
		expect(left.source).toEqual({ in_us: 1_000_000, out_us: 2_000_000 });
		expect(half.source).toEqual({ in_us: 2_000_000, out_us: 4_000_000 });
	});

	test("delete: the deleted 조각 is gone; the magnet's pulled 조각 is stale, the others are not", () => {
		const next = run(capcutShapedDocument(), "segment.delete", {
			segment_id: CC.clipA,
		});
		expect(fields(next).has(CC.clipA)).toBe(false);
		expect(staleMap(next)).toEqual({ [CC.clipB]: ["target_timerange"] });
	});
});
