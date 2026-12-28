// A draft whose neighbouring 조각 overlap on one track cannot be read (the core allows no overlap and demoting a 조각
// to kind capcut keeps its time). The error has to name the track, both 조각 and the times (#1718).
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateDocument } from "../document/index.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import { DraftImportError, draftToDocument } from "./document.ts";
import { readDraftFolder } from "./draft/draft-folder.ts";
import {
	COMPOUND_IDS,
	SYNTHETIC_MEDIA,
	writeSyntheticDrafts,
} from "./synthetic-drafts.ts";
import { COMPOUND_NOT_READ } from "./unmapped.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-import-overlap-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
writeSyntheticDrafts(join(temp, "src"));

const media = (r: { path: string }) =>
	r.path.startsWith(`${SYNTHETIC_MEDIA}/`)
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;

const id = (prefix: string, n: number) =>
	`${prefix}-0000-4000-8000-${n.toString(16).toUpperCase().padStart(12, "0")}`;
const MAIN_TRACK = id("5EED0050", 1);
const TEXT_TRACK = id("5EED0050", 2);
const SEG = {
	mainA: id("5EED0010", 1),
	mainB: id("5EED0010", 2),
	caption: id("5EED0010", 3),
	// the segments these tests add
	next: id("5EED0010", 0xf1),
	third: id("5EED0010", 0xf2),
};
const TIMELINES = [
	"draft_info.json",
	`Timelines/${id("5EED0002", 1)}/draft_info.json`,
];

type RawSegment = {
	id: string;
	target_timerange: { start: number; duration: number };
	[k: string]: unknown;
};
type RawTrack = { id: string; type: string; segments: RawSegment[] };

let n = 0;
/**
 * The basic synthetic draft with one more 조각 on the last 조각 of `trackId`'s track: a copy of it that starts
 * `overlapUs` before the copied one ends (0 = the two touch) and runs 1 s.
 */
function withNeighbours(
	trackId: string,
	adds: readonly { id: string; overlapUs: number }[],
): string {
	const dir = join(temp, `variant-${n++}`);
	cpSync(join(temp, "src", "synthetic-basic"), dir, { recursive: true });
	for (const f of TIMELINES) {
		const info = JSON.parse(readFileSync(join(dir, f), "utf8")) as {
			tracks: RawTrack[];
		};
		const track = info.tracks.find((t) => t.id === trackId) as RawTrack;
		let last = track.segments[track.segments.length - 1] as RawSegment;
		for (const add of adds) {
			const { start, duration } = last.target_timerange;
			last = {
				...last,
				id: add.id,
				target_timerange: {
					start: start + duration - add.overlapUs,
					duration: 1_000_000,
				},
			};
			track.segments.push(last);
		}
		writeFileSync(join(dir, f), JSON.stringify(info));
	}
	return dir;
}

function importOf(dir: string) {
	return draftToDocument(readDraftFolder(dir), { media });
}

function importError(dir: string): DraftImportError {
	try {
		importOf(dir);
	} catch (e) {
		if (e instanceof DraftImportError) return e;
		throw e;
	}
	throw new Error("the draft was read");
}

describe("a draft with overlapping 조각 on one track", () => {
	test("two text 조각 that overlap by 1 µs: the error names the track, both 조각 and the times", () => {
		// the caption runs 500000..2500000, the next one starts 1 µs early
		const message = importError(
			withNeighbours(TEXT_TRACK, [{ id: SEG.next, overlapUs: 1 }]),
		).message;
		expect(message).toContain("tracks[1]");
		expect(message).toContain(TEXT_TRACK);
		expect(message).toContain(`segment "${SEG.next}" starts at 2499999 µs`);
		expect(message).toContain(`before "${SEG.caption}" ends at 2500000 µs`);
		expect(message).not.toContain("could not make the draft");
	});

	test("the same on the main track", () => {
		// the main track holds 0..3000000 and 3000000..5000000
		const message = importError(
			withNeighbours(MAIN_TRACK, [{ id: SEG.next, overlapUs: 1 }]),
		).message;
		expect(message).toContain("tracks[0]");
		expect(message).toContain(MAIN_TRACK);
		expect(message).toContain(`segment "${SEG.next}" starts at 4999999 µs`);
		expect(message).toContain(`before "${SEG.mainB}" ends at 5000000 µs`);
	});

	test("every overlapping pair is named, so one run shows all of them", () => {
		const message = importError(
			withNeighbours(TEXT_TRACK, [
				{ id: SEG.next, overlapUs: 1 },
				{ id: SEG.third, overlapUs: 1 },
			]),
		).message;
		expect(message).toContain(`"${SEG.next}" starts at 2499999 µs`);
		expect(message).toContain(`"${SEG.third}" starts at 3499998 µs`);
		expect(message).toContain(`before "${SEG.next}" ends at 3499999 µs`);
	});

	test("a long list of overlaps names the first ones and counts the rest", () => {
		const adds = Array.from({ length: 14 }, (_, i) => ({
			id: id("5EED0010", 0x100 + i),
			overlapUs: 1,
		}));
		const message = importError(withNeighbours(TEXT_TRACK, adds)).message;
		expect(message).toContain(`"${id("5EED0010", 0x100)}" starts at`);
		expect(message).toContain(`"${id("5EED0010", 0x109)}" starts at`);
		expect(message).not.toContain(id("5EED0010", 0x10a));
		expect(message).toContain("and 4 more");
	});
});

// #1718 (890503f39): the position and exact amount of the overlap belong in the diagnostic.
test("generated overlapping neighbours identify both segments and the first conflicting microsecond", () => {
	for (const [track, previous, end] of [
		[TEXT_TRACK, SEG.caption, 2_500_000],
		[MAIN_TRACK, SEG.mainB, 5_000_000],
	] as const) {
		for (let exponent = 0; exponent < 19; exponent += 2) {
			const overlapUs = 2 ** exponent;
			const next = id("5EED0010", 0x150 + exponent);
			const message = importError(
				withNeighbours(track, [{ id: next, overlapUs }]),
			).message;
			expect(message).toContain(track);
			expect(message).toContain(
				`segment "${next}" starts at ${end - overlapUs} µs before "${previous}" ends at ${end} µs`,
			);
		}
	}
});

describe("an overlap inside a compound 조각's inner draft", () => {
	test("the compound stays kind capcut and its reason names the pair; the outer draft is read", () => {
		const root = join(temp, `compound-${n++}`);
		writeSyntheticDrafts(root);
		const dir = join(root, "synthetic-compound");
		for (const f of TIMELINES) {
			const file = join(dir, f);
			const info = JSON.parse(readFileSync(file, "utf8")) as {
				materials: {
					drafts: { draft: { tracks: { segments: RawSegment[] }[] } }[];
				};
			};
			// the inner video 조각 run 0..2000000 and 2000000..4000000
			const second = info.materials.drafts[0]?.draft.tracks[0]?.segments[1];
			(second as RawSegment).target_timerange.start = 1_999_999;
			writeFileSync(file, JSON.stringify(info));
		}
		const { doc, report } = importOf(dir);
		expect(validateDocument(doc, kinds)).toEqual([]);
		const reason = report.capcutKind.find(
			(c) => c.id === COMPOUND_IDS.outer,
		)?.reason;
		expect(reason).toStartWith(COMPOUND_NOT_READ);
		expect(reason).toContain(
			`segment "${COMPOUND_IDS.innerB}" starts at 1999999 µs before "${COMPOUND_IDS.innerA}" ends at 2000000 µs`,
		);
	});
});

describe("a draft whose 조각 touch without overlapping", () => {
	test("is read as before: valid document, the added 조각 sits right after the caption", () => {
		const { doc } = importOf(
			withNeighbours(TEXT_TRACK, [{ id: SEG.next, overlapUs: 0 }]),
		);
		expect(validateDocument(doc, kinds)).toEqual([]);
		const next = doc.tracks[1]?.segments.find((s) => s.id === SEG.next);
		expect(next).toMatchObject({ kind: "text", at_us: 2_500_000 });
	});

	test("the unchanged synthetic draft is read as before", () => {
		const { doc, report } = importOf(join(temp, "src", "synthetic-basic"));
		expect(validateDocument(doc, kinds)).toEqual([]);
		expect(report.byKind).toMatchObject({ video: 2, text: 1 });
	});
});
