// The CapCut field (#1298, version 11): a CapCut-shaped document keeps CapCut's fields at every layer through
// serialize -> parse, the validator looks only at the field's shape, and everything outside it stays strict.
import { describe, expect, test } from "bun:test";
import { canonicalJson } from "../kernel/index.ts";
import {
	CC,
	capcutShapedDocument,
} from "../test/fixtures/capcut-shaped-document.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import {
	DOCUMENT_VERSION,
	hashDocument,
	parseDocument,
	serializeDocument,
	validateDocument,
} from "./index.ts";

type Mutable = { [key: string]: unknown };

/** A deep copy whose layers the test may change. */
function raw(): Mutable {
	return JSON.parse(JSON.stringify(capcutShapedDocument())) as Mutable;
}

function codes(doc: unknown): string[] {
	return validateDocument(doc, kinds).map((e) => `${e.path} ${e.code}`);
}

const layers = (d: Mutable) => {
	const tracks = d.tracks as Mutable[];
	const main = tracks[0] as Mutable;
	return {
		document: d,
		track: main,
		segment: (main.segments as Mutable[])[0] as Mutable,
		asset: (d.assets as Mutable[])[0] as Mutable,
	};
};

describe("CapCut field (capcut)", () => {
	test("the CapCut-shaped fixture is a valid current document", () => {
		expect(capcutShapedDocument().version).toBe(DOCUMENT_VERSION);
		expect(codes(capcutShapedDocument())).toEqual([]);
	});

	test("document -> serialize -> parse keeps every layer's CapCut fields unchanged, byte for byte", () => {
		const doc = capcutShapedDocument();
		const text = serializeDocument(doc);
		const parsed = parseDocument(text, { kinds });
		if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
		expect(parsed).toEqual({ ok: true, doc });
		expect(serializeDocument(parsed.doc)).toBe(text);
		expect(hashDocument(parsed.doc)).toBe(hashDocument(doc));
		const l = layers(parsed.doc as unknown as Mutable);
		const o = layers(doc as unknown as Mutable);
		for (const layer of ["document", "track", "segment", "asset"] as const)
			expect(canonicalJson(l[layer].capcut)).toBe(
				canonicalJson(o[layer].capcut),
			);
		// fields CapCut may add later and values the core never maps ride along
		expect(parsed.doc.capcut?.fake_future_draft_field).toEqual({
			deep: { deeper: [{ k: "v" }] },
		});
		const caption = parsed.doc.assets.find((a) => a.id === CC.captionAsset);
		expect(caption?.capcut?.content).toBe(
			capcutShapedDocument().assets.find((a) => a.id === CC.captionAsset)
				?.capcut?.content as string,
		);
	});

	test("the field must be an object at every layer; what is inside is not checked", () => {
		for (const bad of [null, [], "x", 3]) {
			const d = raw();
			const l = layers(d);
			l.document.capcut = bad;
			l.track.capcut = bad;
			l.segment.capcut = bad;
			l.asset.capcut = bad;
			expect(codes(d)).toEqual([
				"assets[0].capcut bad_type",
				"tracks[0].capcut bad_type",
				"tracks[0].segments[0].capcut bad_type",
				"capcut bad_type",
			]);
		}
		const d = raw();
		const l = layers(d);
		l.segment.capcut = {
			id: 7,
			schema: "anything",
			props: "not checked",
			"": [],
		};
		expect(codes(d)).toEqual([]);
	});

	test("an unknown field outside the CapCut field is still refused at every layer", () => {
		const d = raw();
		const l = layers(d);
		l.document.new_version = "193.0.0";
		l.track.flag = 0;
		l.segment.render_index = 0;
		l.asset.check_flag = 1;
		expect(codes(d).sort()).toEqual(
			[
				"new_version unknown_field",
				"tracks[0].flag unknown_field",
				"tracks[0].segments[0].render_index unknown_field",
				"assets[0].check_flag unknown_field",
			].sort(),
		);
	});
});

describe("CapCut 조각 (kind capcut)", () => {
	test("sits on visual, audio and main tracks, draws from no source and has no fields of its own", () => {
		const kind = kinds.get("capcut");
		expect(kind?.acceptsTrack("visual")).toBe(true);
		expect(kind?.acceptsTrack("audio")).toBe(true);
		expect(kind?.timed).toBe(false);
		expect(kind?.needsSource).toBe(false);
		expect(kind?.segmentDefaults()).toEqual({});

		// on the main track and on an audio track
		const d = raw();
		const tracks = d.tracks as Mutable[];
		const sticker = (tracks[2] as Mutable).segments as Mutable[];
		const moved = { ...(sticker[0] as Mutable), at_us: 5_000_000 };
		((tracks[0] as Mutable).segments as Mutable[]).push(moved);
		(tracks[2] as Mutable).segments = [];
		expect(codes(d)).toEqual([]);
		((tracks[3] as Mutable).segments as Mutable[]).push({
			...moved,
			id: "0000000B-0000-4000-8000-0000000000FF",
		});
		expect(codes(d)).toEqual([]);
	});

	test("CapCut's source range stays in the CapCut field: a source on the 조각 is refused, and a prop too", () => {
		const d = raw();
		const sticker = ((d.tracks as Mutable[])[2] as Mutable)
			.segments as Mutable[];
		(sticker[0] as Mutable).source = { in_us: 0, out_us: 1_500_000 };
		(sticker[0] as Mutable).props = { x: 0.5 };
		expect(codes(d)).toEqual([
			"tracks[2].segments[0].source bad_source",
			"tracks[2].segments[0].props.x unknown_field",
		]);
	});
});
