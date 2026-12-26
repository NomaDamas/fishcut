// The split of fishcut.json's fields into records and settings (#1482, namespace.ts FIELD_ROLES). Two checks:
//   - every field the namespace writer can emit is named in the table (a new one fails here until it is classified);
//   - every record renders nothing by itself: the planner's pictures, sound and prefetch stay the same. The planner
//     is evidence, not the split: some settings render nothing either (listed below, for the issue that maps them).
// All values plainly fake.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VideoDocument } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { planAudioBlock } from "../planner/audio.ts";
import { createHarfBuzzLayouter } from "../planner/harfbuzz.ts";
import { Planner } from "../planner/planner.ts";
import { findFrame, findStyle } from "../templates/index.ts";
import { templateSnapshot } from "../templates/snapshot.ts";
import {
	CC,
	capcutShapedDocument,
} from "../test/fixtures/capcut-shaped-document.ts";
import { documentToDraft, draftToDocument } from "./document.ts";
import { readDraftFolder } from "./draft/draft-folder.ts";
import { toJs } from "./json-lossless.ts";
import {
	FIELD_ROLES,
	fieldRole,
	NAMESPACE_FILE,
	NEUTRAL_SEGMENT_PROPS,
} from "./namespace.ts";
import { writeSyntheticDrafts } from "./synthetic-drafts.ts";

function templateFields() {
	const frame = findFrame("fullscreen");
	if (!frame) throw new Error("missing fullscreen fixture");
	const style = findStyle("explainer");
	if (!style) throw new Error("missing explainer fixture");
	return {
		frame: "fake.frame",
		style: "fake.style",
		template_snapshot: templateSnapshot(
			{ ...frame, id: "fake.frame" },
			{ ...style, id: "fake.style", frame: "fake.frame" },
		),
	};
}

const temp = mkdtempSync(join(tmpdir(), "capcut-ns-roles-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

type Mutable = { [k: string]: unknown };

/** (section, field) pairs the writer assigns in its Fishcut-only block, read from the source. */
function writerFields(): Set<string> {
	const src = readFileSync(join(import.meta.dir, "from-document.ts"), "utf8");
	const start = src.indexOf("const ns = emptyNamespace()");
	const end = src.indexOf("isEmptyNamespace(ns)", start);
	expect(start).toBeGreaterThan(0);
	expect(end).toBeGreaterThan(start);
	const block = src.slice(start, end);
	const sectionOf: { [v: string]: string } = {
		docNs: "document",
		d: "tracks",
		sd: "segments",
		ad: "assets",
	};
	const found = new Set<string>();
	for (const m of block.matchAll(/\b(docNs|d|sd|ad)\.([a-z_0-9]+) =[^=]/g))
		found.add(`${sectionOf[m[1] as string]}.${m[2]}`);
	for (const m of block.matchAll(/\bns\.([a-z_]+) =[^=]/g))
		if (m[1] === "ids") found.add("ids");
	// every node record reaches the file through nsSet with one of the scanned variables
	for (const m of block.matchAll(/nsSet\(\s*"(\w+)",[^,]+,\s*(\w+)\)/g))
		expect(sectionOf[m[2] as string]).toBe(m[1]);
	return found;
}

/** The synthetic draft with every Fishcut-only field set, written; the (section, field) pairs its fishcut.json has. */
function emittedFields(): Set<string> {
	writeSyntheticDrafts(temp);
	const draft = readDraftFolder(join(temp, "synthetic-basic"));
	const doc = JSON.parse(
		JSON.stringify(
			draftToDocument(draft, {
				media: () => ({ rel: "media/fixture.mp4", sha256: "a".repeat(64) }),
			}).doc,
		),
	) as Mutable & { tracks: Mutable[]; assets: Mutable[] };
	Object.assign(doc, {
		id: "00000000-0000-4000-8000-0000000000ff",
		...templateFields(),
		slots: [{ id: "slot_a", instruction: "x", required: true, targets: [] }],
		script: {
			lines: [{ id: "l1", text: "a", words: [{ id: "w1", text: "a" }] }],
		},
		notes: [{ id: "note_1", text: "x", at_us: 0 }],
		guides: [{ id: "guide_1", axis: "x", at: 1 }],
		grid: { kind: "square", size: 90 },
		language: "ko",
		derived_from: {
			document_id: "x",
			path: "p",
			revision: 1,
			document_hash: "0".repeat(64),
		},
	});
	doc.assets.push({ id: "ref_loose", kind: "image", props: {} });
	const [first, textTrack, third] = doc.tracks as (Mutable & {
		segments: Mutable[];
	})[];
	if (!first || !textTrack || !third) throw new Error("fixture changed");
	Object.assign(first, { muted: true, hidden: true, locked: true });
	delete first.main;
	Object.assign(first.segments[0] as Mutable, {
		source_clock: {
			source: first.segments[0]?.source,
			duration_us: first.segments[0]?.duration_us,
			offset_us: 0,
		},
	});
	third.layer = 9;
	const text = textTrack.segments[0] as Mutable & { props: object };
	textTrack.segments.push({
		...text,
		id: "seg_walk_copy",
		at_us: 9_000_000,
	});
	Object.assign(text, {
		props: { ...text.props, blend: "screen" },
		keyframes: {
			fake_column: [{ at_us: 0, value: 1, interp: "linear" }],
		},
		timing: "estimated",
		anchors: { start: { word_id: "w1", edge: "start", offset_us: 0 } },
		edited: { "props.blend": true },
		disabled: true,
		stage3d_cut: { seed: 3 },
	});
	const asset = doc.assets.find((a) => a.id === text.asset_id) as Mutable & {
		props: object;
	};
	Object.assign(asset, {
		props: { ...asset.props, fake_asset_prop: 1 },
		provenance: { provider: "fishcut-test", recipe_hash: "0".repeat(64) },
	});
	const out = documentToDraft(doc as unknown as VideoDocument, draft);
	const file = out.files.find((f) => f.path === NAMESPACE_FILE);
	if (file?.kind !== "json") throw new Error("no fishcut.json written");
	const ns = toJs(file.doc.root) as { [s: string]: { [k: string]: object } };
	const found = new Set<string>();
	for (const [section, value] of Object.entries(ns)) {
		if (section === "schema" || section === "version") continue;
		if (section === "ids") found.add("ids");
		else if (section === "document")
			for (const f of Object.keys(value)) found.add(`document.${f}`);
		else
			for (const node of Object.values(value))
				for (const f of Object.keys(node)) found.add(`${section}.${f}`);
	}
	return found;
}

/** Named in FIELD_ROLES (not only counted as a setting because nothing names it). */
function named(pair: string): boolean {
	const [section, field] = pair.split(".") as [string, string | undefined];
	const roles = (FIELD_ROLES as { [s: string]: unknown })[section];
	if (typeof roles === "string") return true;
	return field !== undefined && field in (roles as object);
}

describe("every field the namespace writer emits is classified (#1482)", () => {
	test("the writer's assignments and a write with every field set name the same fields", () => {
		expect([...emittedFields()].sort()).toEqual([...writerFields()].sort());
	});

	test("each of them is named in FIELD_ROLES", () => {
		const unnamed = [...writerFields()].filter((p) => !named(p));
		expect(unnamed).toEqual([]);
	});

	test("a field nobody named counts as a setting (fail closed)", () => {
		expect(fieldRole("segments", "a_later_field")).toBe("setting");
		expect(fieldRole("a_later_section", "x")).toBe("setting");
		expect(fieldRole("ids", "anything")).toBe("record");
	});
});

// the whole fixture, its caption too: style, frame, language and script are the records nearest to text
const base = (): VideoDocument => capcutShapedDocument();

const layouter = createHarfBuzzLayouter([
	{
		family: "Pretendard",
		weight: 600,
		data: await Bun.file(
			join(import.meta.dir, "../library/fonts/Pretendard-SemiBold.otf"),
		).arrayBuffer(),
	},
]);

function plans(doc: VideoDocument): string {
	const p = new Planner(doc, { text: layouter });
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	const frames = Array.from({ length: p.frames }, (_, k) => p.frame(k));
	const rate = 48_000;
	const samples = Math.ceil((p.duration / 1_000_000) * rate);
	const sound = planAudioBlock(p.segmentMap, assets, 0, samples, rate);
	return JSON.stringify({ frames, sound, prefetch: p.prefetch(0, p.frames) });
}

type Change = (doc: VideoDocument) => VideoDocument;
const onTrack =
	(id: string, f: (t: Mutable) => void): Change =>
	(doc) => ({
		...doc,
		tracks: doc.tracks.map((t) => {
			if (t.id !== id) return t;
			const c = { ...t } as Mutable;
			f(c);
			return c as unknown as typeof t;
		}),
	});
const onSegment =
	(id: string, f: (s: Mutable) => void): Change =>
	(doc) => ({
		...doc,
		tracks: doc.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) => {
				if (s.id !== id) return s;
				const c = { ...s } as Mutable;
				f(c);
				return c as unknown as typeof s;
			}),
		})),
	});

/** One change per record, each a value that differs from the fixture's. */
const RECORD_CHANGES: { [field: string]: Change } = {
	"document.id": (d) => ({ ...d, id: "00000000-0000-4000-8000-0000000000ee" }),
	"document.frame": (d) => ({ ...d, frame: "fake.frame" }),
	"document.template_snapshot": (d) => ({ ...d, ...templateFields() }),
	"document.style": (d) => ({ ...d, style: "fake.style" }),
	"document.slots": (d) => ({
		...d,
		slots: [
			{
				id: "slot_a",
				instruction: "x",
				required: true,
				targets: [{ segment_id: CC.clipA, field: "props.opacity" }],
			},
		],
	}),
	"document.script": (d) => ({
		...d,
		script: {
			lines: [
				{
					id: "l1",
					text: "가짜",
					words: [{ id: "w1", text: "가짜", start_us: 0, end_us: 500_000 }],
				},
			],
		},
	}),
	"document.notes": (d) => ({
		...d,
		notes: [
			{
				id: "note_1",
				text: "가짜 노트",
				at_us: 1_000_000,
				end_us: 2_000_000,
				author: "human",
				status: "open",
			},
		] as unknown as VideoDocument["notes"],
	}),
	"document.guides": (d) => ({
		...d,
		guides: [{ id: "guide_1", axis: "y", at: 288, name: "제목 위" }],
	}),
	"document.grid": (d) => ({ ...d, grid: { kind: "square", size: 90 } }),
	"document.language": (d) => ({ ...d, language: "en" }),
	"document.derived_from": (d) => ({
		...d,
		derived_from: {
			document_id: "x",
			path: "p",
			revision: 1,
			document_hash: "0".repeat(64),
		},
	}),
	// a loose asset is one no 조각 uses: the writer refuses a 조각 whose asset has no CapCut fields
	"document.assets": (d) => ({
		...d,
		assets: [
			...d.assets,
			{
				id: "ref_loose",
				kind: "image",
				source: {
					root: "project",
					path: "media/x.png",
					sha256: "d".repeat(64),
				},
				props: { width: 10, height: 10 },
			},
		],
	}),
	"segments.timing": onSegment(CC.clipA, (s) => {
		s.timing = "estimated";
	}),
	"segments.anchors": onSegment(CC.clipA, (s) => {
		s.anchors = {
			start: { word_id: "w1", edge: "start", offset_us: 0 },
			end: { word_id: "w1", edge: "end", offset_us: 0 },
		};
	}),
	"segments.edited": onSegment(CC.clipA, (s) => {
		s.edited = { "props.opacity": true, "keyframes.opacity": true };
	}),
	"segments.stage3d_cut": onSegment(CC.clipA, (s) => {
		s.stage3d_cut = { stage: "fake-stage", seed: 7 };
	}),
	"assets.provenance": (d) => ({
		...d,
		assets: d.assets.map((a) =>
			a.id === CC.clipAAsset
				? {
						...a,
						provenance: {
							provider: "fishcut-test",
							recipe_hash: "e".repeat(64),
						},
					}
				: a,
		),
	}),
};

/** Settings of the track header that render nothing: still edits, refused like the others (evidence for mapping them). */
const SILENT_SETTINGS: { [field: string]: Change } = {
	"tracks.locked": onTrack(CC.mainTrack, (t) => {
		t.locked = true;
	}),
	"tracks.main": onTrack(CC.mainTrack, (t) => {
		delete t.main;
	}),
};

function recordFields(): string[] {
	const out: string[] = [];
	for (const [section, roles] of Object.entries(FIELD_ROLES)) {
		if (typeof roles === "string") continue;
		for (const [field, role] of Object.entries(roles))
			if (role === "record") out.push(`${section}.${field}`);
	}
	return out.sort();
}

describe("a record renders nothing by itself (#1482, checked with the planner)", () => {
	test("every record has a change below", () => {
		expect(Object.keys(RECORD_CHANGES).sort()).toEqual(recordFields());
	});

	const before = plans(base());
	test("the plan holds the pictures, the caption and the sound", () => {
		for (const id of [CC.clipA, CC.caption, CC.music])
			expect(before).toContain(id);
	});
	for (const [field, change] of Object.entries(RECORD_CHANGES))
		test(`${field}: the same pictures, sound and prefetch`, () => {
			const changed = change(base());
			expect(JSON.stringify(changed)).not.toBe(JSON.stringify(base()));
			expect(plans(changed)).toBe(before);
		});

	for (const [field, change] of Object.entries(SILENT_SETTINGS))
		test(`${field} is a setting that renders nothing by itself`, () => {
			expect(fieldRole(...(field.split(".") as [string, string]))).toBe(
				"setting",
			);
			expect(plans(change(base()))).toBe(before);
		});

	// the harness sees a picture or sound change: the same comparison catches these settings
	for (const [field, change] of [
		[
			"tracks.hidden",
			onTrack(CC.mainTrack, (t) => {
				t.hidden = true;
			}),
		],
		[
			"tracks.muted",
			onTrack(CC.audioTrack, (t) => {
				t.muted = true;
			}),
		],
		[
			"segments.disabled",
			onSegment(CC.clipA, (s) => {
				s.disabled = true;
			}),
		],
	] as const)
		test(`${field} (a setting) changes the plan`, () => {
			expect(fieldRole(...(field.split(".") as [string, string]))).toBe(
				"setting",
			);
			expect(plans(change(base()))).not.toBe(before);
		});
});

/** The 조각 each neutral value is proven on: one of a kind that has the field. */
const NEUTRAL_PROOF: { [prop: string]: string } = {
	repeat_mode: CC.caption,
	motion_blur: CC.clipA,
	pan: CC.music,
};
/** A value of the same field that does draw or sound: the comparison would see a difference. */
const NOT_NEUTRAL: { [prop: string]: Json } = {
	repeat_mode: "grid",
	motion_blur: 0.5,
	pan: -0.5,
};

describe("a neutral value draws and sounds as the field absent (#1482, checked with the planner)", () => {
	test("every neutral value has a proof below", () => {
		expect(Object.keys(NEUTRAL_PROOF).sort()).toEqual(
			Object.keys(NEUTRAL_SEGMENT_PROPS).sort(),
		);
	});

	const before = plans(base());
	const withProp = (id: string, prop: string, value: Json) =>
		onSegment(id, (s) => {
			s.props = { ...(s.props as object), [prop]: value };
		})(base());
	for (const [prop, value] of Object.entries(NEUTRAL_SEGMENT_PROPS)) {
		const id = NEUTRAL_PROOF[prop] as string;
		test(`${prop} ${JSON.stringify(value)}: the same plan as no ${prop}`, () => {
			expect(plans(withProp(id, prop, value))).toBe(before);
		});
		test(`${prop} ${JSON.stringify(NOT_NEUTRAL[prop])}: another plan (the field is read)`, () => {
			expect(plans(withProp(id, prop, NOT_NEUTRAL[prop] as Json))).not.toBe(
				before,
			);
		});
	}
});

test("a skill's template data survives the Fishcut namespace round trip", () => {
	writeSyntheticDrafts(temp);
	const draft = readDraftFolder(join(temp, "synthetic-basic"));
	const options = {
		media: () => ({ rel: "media/fixture.mp4", sha256: "a".repeat(64) }),
	};
	const doc = { ...draftToDocument(draft, options).doc, ...templateFields() };
	const copy = documentToDraft(doc, draft);
	expect(draftToDocument(copy, options).doc.template_snapshot).toEqual(
		doc.template_snapshot,
	);
});
