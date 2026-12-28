// Edit round trip on the synthetic draft (all values plainly fake): import -> command edits -> write -> read again.
// The edit shows in CapCut's fields, every untouched byte stays, and a split gives the new half its own id and entries.
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "../../commands/index.ts";
import {
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../../document/index.ts";
import type { Json } from "../../kernel/index.ts";
import { kinds } from "../../test/fixtures/sample-document.ts";
import {
	DraftImportError,
	DraftWriteUnsupported,
	documentToDraft,
	draftToDocument,
} from "../document.ts";
import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "../synthetic-drafts.ts";
import {
	type DraftFolder,
	readDraftFolder,
	writeDraftFolder,
} from "./draft-folder.ts";
import { speedFieldsWhy } from "./draft-sync.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-edit-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
writeSyntheticDrafts(join(temp, "src"));

const runner = new CommandRunner(kinds, createDefaultCommands());
const media = (r: { path: string }) =>
	r.path.startsWith(`${SYNTHETIC_MEDIA}/`)
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;

const N = (n: number) =>
	`5EED0010-0000-4000-8000-${n.toString(16).toUpperCase().padStart(12, "0")}`;
const SEG = {
	a: N(1),
	b: N(2),
	caption: N(3),
	sticker: N(4),
	music: N(5),
	filter: N(6),
};

function load(name = "synthetic-basic"): {
	draft: DraftFolder;
	doc: VideoDocument;
} {
	const draft = readDraftFolder(join(temp, "src", name));
	const { doc } = draftToDocument(draft, { media });
	// the document goes through JSON like the project file does (loses -0, key order)
	return { draft, doc: JSON.parse(JSON.stringify(doc)) as VideoDocument };
}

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

let n = 0;
/** Writes the document as a draft and returns the folder and the text of its timeline file. */
function write(doc: VideoDocument, draft: DraftFolder) {
	const out = documentToDraft(doc, draft);
	const dir = join(temp, `out-${n++}`);
	writeDraftFolder(out, dir);
	const read = (f: string) => readFileSync(join(dir, f), "utf8");
	return {
		dir,
		read,
		info: read(draft.timelinePath),
		has: (f: string) => existsSync(join(dir, f)),
	};
}

const srcText = (draft: DraftFolder, f = draft.timelinePath) =>
	readFileSync(join(draft.root, f), "utf8");
const seg = (doc: VideoDocument, id: string): Segment => {
	for (const t of doc.tracks)
		for (const s of t.segments) if (s.id === id) return s;
	throw new Error(`no segment ${id}`);
};
type J = { [k: string]: J } & J[] & string & number;
const parse = (text: string) =>
	JSON.parse(text) as {
		tracks: { id: string; segments: Record<string, unknown>[] }[];
		materials: Record<string, { id: string; [k: string]: unknown }[]>;
		[k: string]: unknown;
	};
void (0 as unknown as J);

describe("import of the synthetic draft", () => {
	test("kinds: video, text, audio, capcut for the sticker, adjustment for the filter track; the document is valid", () => {
		const { doc } = load();
		expect(validateDocument(doc, kinds)).toEqual([]);
		expect(seg(doc, SEG.a)).toMatchObject({
			kind: "video",
			at_us: 0,
			duration_us: 3_000_000,
			source: { in_us: 1_000_000, out_us: 4_000_000 },
		});
		expect(seg(doc, SEG.b).props.volume).toBe(0.5);
		expect(seg(doc, SEG.caption)).toMatchObject({ kind: "text" });
		expect(seg(doc, SEG.sticker).kind).toBe("capcut");
		expect(seg(doc, SEG.filter).kind).toBe("adjustment");
		expect(doc.canvas).toEqual({
			width: 1920,
			height: 1080,
			fps: { num: 30, den: 1 },
		});
		expect(doc.name).toBe("synthetic-basic");
		expect(doc.tracks[0]?.main).toEqual({ magnet: true });
		expect(doc.tracks.map((t) => t.layer)).toEqual([0, 1, 2, undefined, 3]);
		// the shared mask and the unreferenced entries sit in the document's CapCut field, the 조각's own ones in theirs
		const shared = (doc.capcut?.shared_entries ?? {}) as {
			[k: string]: { id: string }[];
		};
		expect(Object.keys(shared).sort()).toEqual(["common_mask", "effects"]);
		const owned = (seg(doc, SEG.a).capcut?.owned_entries ?? []) as {
			list: string;
		}[];
		expect(owned.map((e) => e.list)).toEqual([
			"speeds",
			"canvases",
			"material_animations",
		]);
	});

	test("a missing media file makes the 조각 kind capcut, not a broken video", () => {
		const draft = readDraftFolder(join(temp, "src/synthetic-basic"));
		const { doc, report } = draftToDocument(draft, { media: () => undefined });
		expect(seg(doc, SEG.a).kind).toBe("capcut");
		expect(seg(doc, SEG.music).kind).toBe("capcut");
		expect(seg(doc, SEG.caption).kind).toBe("text");
		expect(report.mediaMissing).toBe(3);
		expect(validateDocument(doc, kinds)).toEqual([]);
	});
});

describe("write: nothing changed", () => {
	test("every file is byte-equal and no fishcut file appears", () => {
		const { draft, doc } = load();
		const w = write(doc, draft);
		for (const f of draft.files)
			expect(
				readFileSync(join(w.dir, f.path)).equals(
					readFileSync(join(draft.root, f.path)),
				),
			).toBe(true);
		expect(w.has("fishcut.json")).toBe(false);
	});
});

describe("write: edits show in CapCut's fields, the rest stays byte for byte", () => {
	test("move: only the moved 조각's start changes", () => {
		const { draft, doc } = load();
		const w = write(
			run(doc, "segment.move", { segment_id: SEG.caption, at_us: 2_000_000 }),
			draft,
		);
		expect(w.info).toBe(
			srcText(draft).replace(
				'"target_timerange":{"start":500000,"duration":2000000}',
				'"target_timerange":{"start":2000000,"duration":2000000}',
			),
		);
	});

	test("trim: target and source duration of that 조각 only; the speed stays 1.0", () => {
		const { draft, doc } = load();
		const w = write(
			run(doc, "segment.trim", {
				segment_id: SEG.b,
				edge: "end",
				to_us: 4_500_000,
			}),
			draft,
		);
		const before = srcText(draft);
		const expected = before.replace(
			'"source_timerange":{"start":0,"duration":2000000},"target_timerange":{"start":3000000,"duration":2000000}',
			'"source_timerange":{"start":0,"duration":1500000},"target_timerange":{"start":3000000,"duration":1500000}',
		);
		expect(expected).not.toBe(before);
		expect(w.info).toBe(expected);
	});

	test("speed: the 조각's speed and its speed entry follow, spelled as floats", () => {
		const { draft, doc } = load();
		const w = write(
			run(doc, "segment.set_speed", { segment_id: SEG.b, speed: 2 }),
			draft,
		);
		const out = parse(w.info);
		const s = out.tracks[0]?.segments.find((x) => x.id === SEG.b) as {
			speed: number;
			extra_material_refs: string[];
			target_timerange: { duration: number };
			source_timerange: { duration: number };
		};
		expect(s.speed).toBe(2);
		expect(w.info).toContain('"speed":2.0');
		const entry = out.materials.speeds?.find(
			(e) => e.id === s.extra_material_refs[0],
		);
		expect(entry?.speed).toBe(2);
		expect(s.source_timerange.duration / s.target_timerange.duration).toBe(2);
		// the other 조각 and entries are untouched
		const first = out.tracks[0]?.segments.find((x) => x.id === SEG.a) as {
			speed: number;
		};
		expect(first.speed).toBe(1);
		expect(
			out.materials.speeds?.find(
				(e) => e.id === "5EED0030-0000-4000-8000-000000000001",
			)?.speed,
		).toBe(1);
	});

	test("volume: the music's volume and nothing else", () => {
		const { draft, doc } = load();
		const w = write(
			run(doc, "segment.set_audio", {
				segment_id: SEG.music,
				props: { volume: 0.25 },
			}),
			draft,
		);
		expect(w.info).toBe(
			srcText(draft).replace('"volume":0.5011872336272722', '"volume":0.25'),
		);
	});

	test("text edit: the styled content follows the text and its style range", () => {
		const { draft, doc } = load();
		const w = write(
			run(doc, "text.set_content", {
				segment_id: SEG.caption,
				text: "바뀐 가짜 자막입니다",
			}),
			draft,
		);
		const out = parse(w.info);
		const t = out.materials.texts?.[0] as unknown as { content: string };
		const content = JSON.parse(t.content) as {
			text: string;
			styles: { range: number[] }[];
		};
		expect(content.text).toBe("바뀐 가짜 자막입니다");
		expect(content.styles[0]?.range).toEqual([0, 11]);
		// everything else of the draft is untouched: swap the content back and compare
		const before = srcText(draft);
		const oldContent =
			(parse(before).materials.texts as unknown as { content: string }[])[0]
				?.content ?? "";
		expect(
			w.info.replace(JSON.stringify(t.content), JSON.stringify(oldContent)),
		).toBe(before);
	});

	test("delete: the 조각 and the entries it owned are gone, shared entries stay, the magnet's move shows", () => {
		const { draft, doc } = load();
		// only the 조각 itself: its 딸린 조각 stay (the next test deletes them too)
		const w = write(
			run(doc, "segment.delete", { segment_id: SEG.a, dependents: "keep" }),
			draft,
		);
		const out = parse(w.info);
		expect(out.tracks[0]?.segments.map((s) => s.id)).toEqual([SEG.b]);
		expect(
			(
				(out.tracks[0] as { segments: Record<string, unknown>[] })
					.segments[0] as unknown as { target_timerange: { start: number } }
			).target_timerange.start,
		).toBe(0);
		expect(out.materials.videos?.map((v) => v.id)).toEqual([
			"5EED0020-0000-4000-8000-000000000002",
		]);
		expect(out.materials.speeds?.map((v) => v.id)).toEqual([
			"5EED0030-0000-4000-8000-000000000002",
			"5EED0030-0000-4000-8000-000000000003",
		]);
		expect(out.materials.canvases?.map((v) => v.id)).toEqual([
			"5EED0040-0000-4000-8000-000000000002",
		]);
		expect(out.materials.common_mask?.map((v) => v.id)).toEqual([
			"5EED0060-0000-4000-8000-000000000001",
		]);
		expect(out.materials.loudnesses).toHaveLength(2);
		expect(out.materials.effects).toHaveLength(2);
	});

	test("delete a main 조각: its 딸린 조각 (caption, sticker, filter starting on it) go in the draft too; the music under both clips stays (#1626)", () => {
		const { draft, doc } = load();
		const w = write(run(doc, "segment.delete", { segment_id: SEG.a }), draft);
		const out = parse(w.info);
		const ids = out.tracks.flatMap((t) => t.segments.map((s) => s.id));
		expect(ids).toContain(SEG.b);
		expect(ids).toContain(SEG.music);
		for (const gone of [SEG.a, SEG.caption, SEG.sticker, SEG.filter])
			expect(ids).not.toContain(gone);
	});

	test("drag a main 조각: the caption and sticker starting on it follow; the music under both clips stays (#1626)", () => {
		const { doc } = load();
		const moved = run(doc, "segment.move", {
			segment_id: SEG.a,
			at_us: 5_000_000,
		});
		const a = seg(moved, SEG.a).at_us;
		const by = a - seg(doc, SEG.a).at_us;
		expect(by).not.toBe(0);
		expect(seg(moved, SEG.caption).at_us).toBe(
			seg(doc, SEG.caption).at_us + by,
		);
		expect(seg(moved, SEG.sticker).at_us).toBe(
			seg(doc, SEG.sticker).at_us + by,
		);
		expect(seg(moved, SEG.music).at_us).toBe(seg(doc, SEG.music).at_us);
	});

	test("split: the new half has its own id, material and entries; the first half keeps the original's", () => {
		const { draft, doc } = load();
		const split = run(doc, "segment.split", {
			segment_id: SEG.a,
			at_us: 1_000_000,
		});
		const w = write(split, draft);
		const out = parse(w.info);
		const segs = out.tracks[0]?.segments as {
			id: string;
			material_id: string;
			extra_material_refs: string[];
			target_timerange: { start: number; duration: number };
			source_timerange: { start: number; duration: number };
		}[];
		expect(segs).toHaveLength(3);
		const [left, right] = segs;
		expect(left?.id).toBe(SEG.a);
		expect(right?.id).toMatch(/^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/);
		expect(right?.id).not.toBe(SEG.a);
		expect(left?.target_timerange).toEqual({ start: 0, duration: 1_000_000 });
		expect(left?.source_timerange).toEqual({
			start: 1_000_000,
			duration: 1_000_000,
		});
		expect(right?.target_timerange).toEqual({
			start: 1_000_000,
			duration: 2_000_000,
		});
		expect(right?.source_timerange).toEqual({
			start: 2_000_000,
			duration: 2_000_000,
		});
		// own material and own copies of the 조각-owned entries
		expect(right?.material_id).not.toBe(left?.material_id);
		expect(left?.material_id).toBe("5EED0020-0000-4000-8000-000000000001");
		for (const i of [0, 1])
			expect(right?.extra_material_refs[i]).not.toBe(
				left?.extra_material_refs[i],
			);
		expect(out.materials.videos).toHaveLength(3);
		expect(out.materials.speeds).toHaveLength(4);
		expect(out.materials.canvases).toHaveLength(3);
		const ids = Object.values(out.materials)
			.flat()
			.map((e) => e.id);
		expect(new Set(ids).size).toBe(ids.length);
		const allSegIds = out.tracks.flatMap((t) => t.segments.map((s) => s.id));
		expect(new Set(allSegIds).size).toBe(allSegIds.length);
		// every reference resolves
		for (const s of segs)
			for (const r of [s.material_id, ...s.extra_material_refs])
				expect(ids).toContain(r);
		// the copied entry is the original's, spelled like it (float 1.0 stays 1.0)
		const copy = out.materials.speeds?.find(
			(e) => e.id === right?.extra_material_refs[0],
		);
		expect(copy).toMatchObject({ type: "speed", mode: 0, speed: 1 });
		expect(w.info).toContain(
			`"id":"${right?.extra_material_refs[0]}","type":"speed","mode":0,"speed":1.0,"curve_speed":null`,
		);
		// the rest of the draft is untouched: the untouched tracks print the same
		expect(JSON.stringify(out.tracks.slice(1))).toBe(
			JSON.stringify(parse(srcText(draft)).tracks.slice(1)),
		);
		// writing the same project again gives the same bytes
		expect(write(split, draft).info).toBe(w.info);
		// and the draft reads back as the edited document
		const back = draftToDocument(readDraftFolder(w.dir), { media }).doc;
		expect(validateDocument(back, kinds)).toEqual([]);
		expect(
			back.tracks[0]?.segments.map((s) => [s.at_us, s.duration_us]),
		).toEqual([
			[0, 1_000_000],
			[1_000_000, 2_000_000],
			[3_000_000, 2_000_000],
		]);
	});

	test("a mapped blend edit reaches CapCut and a track-only edit stays in fishcut.json", () => {
		const { draft, doc } = load();
		let edited = run(doc, "segment.set_blend", {
			segment_id: SEG.a,
			props: { blend: "screen" },
		});
		edited = run(edited, "track.set", {
			track_id: "5EED0050-0000-4000-8000-000000000004",
			muted: true,
		});
		const w = write(edited, draft);
		expect(w.info).not.toBe(srcText(draft));
		expect(w.has("fishcut.json")).toBe(true);
		const info = parse(w.info);
		const mix = (info.materials.effects ?? []).find(
			(e) => e.type === "mix_mode",
		);
		expect(mix).toMatchObject({
			type: "mix_mode",
			name: "color_filter",
			effect_id: "871339",
			resource_id: "6758325170760323597",
		});
		expect(info.tracks[0]?.segments[0]?.extra_material_refs).toContain(mix?.id);
		const ns = JSON.parse(w.read("fishcut.json")) as {
			segments: Record<string, { props: Record<string, unknown> }>;
			tracks: Record<string, { muted: boolean }>;
		};
		expect(ns.segments[SEG.a]?.props).not.toHaveProperty("blend");
		expect(ns.tracks["5EED0050-0000-4000-8000-000000000004"]?.muted).toBe(true);
		// reading the written draft gives the Fishcut-only values back
		const back = draftToDocument(readDraftFolder(w.dir), { media }).doc;
		expect(seg(back, SEG.a).props.blend).toBe("screen");
		expect(
			back.tracks.find((t) => t.id === "5EED0050-0000-4000-8000-000000000004")
				?.muted,
		).toBe(true);
		// and writing that again changes no byte, the namespace file included
		const again = documentToDraft(
			JSON.parse(JSON.stringify(back)) as VideoDocument,
			readDraftFolder(w.dir),
		);
		const dir2 = join(temp, `again-${n++}`);
		writeDraftFolder(again, dir2);
		for (const f of ["draft_info.json", "fishcut.json"])
			expect(readFileSync(join(dir2, f), "utf8")).toBe(w.read(f));
	});

	test("효과음 묶기 changes no CapCut byte: the binding lives in fishcut.json and comes back on read (#1626)", () => {
		const { draft, doc } = load();
		let edited = run(doc, "script.set", {
			lines: [
				{ id: "l1", text: "가짜 대본", words: [{ id: "w1", text: "가짜" }] },
			],
		});
		edited = run(edited, "script.set_word_times", {
			times: [{ word_id: "w1", start_us: 0, end_us: 500_000 }],
		});
		edited = run(edited, "segment.set_anchors", {
			segment_id: SEG.a,
			start: { word_id: "w1", edge: "start", offset_us: 0 },
		});
		const unbound = write(edited, draft);
		const bound = write(
			run(edited, "segment.bind", { segment_ids: [SEG.music] }),
			draft,
		);
		expect(bound.info).toBe(unbound.info);
		const ns = JSON.parse(bound.read("fishcut.json")) as {
			segments: Record<string, { anchors?: unknown }>;
		};
		expect(ns.segments[SEG.music]?.anchors).toEqual({
			start: { word_id: "w1", edge: "start", offset_us: 0 },
		});
		const back = draftToDocument(readDraftFolder(bound.dir), { media }).doc;
		expect(seg(back, SEG.music).anchors).toEqual({
			start: { word_id: "w1", edge: "start", offset_us: 0 },
		});
		const again = documentToDraft(
			JSON.parse(JSON.stringify(back)) as VideoDocument,
			readDraftFolder(bound.dir),
		);
		const dir2 = join(temp, `again-${n++}`);
		writeDraftFolder(again, dir2);
		for (const f of ["draft_info.json", "fishcut.json"])
			expect(readFileSync(join(dir2, f), "utf8")).toBe(bound.read(f));
	});

	test("the draft name and the canvas follow the document", () => {
		const { draft, doc } = load();
		let edited = run(doc, "document.set_name", {
			name: "fishcut-test-renamed",
		});
		edited = run(edited, "canvas.set", { width: 1080, height: 1920 });
		const w = write(edited, draft);
		expect(w.read("draft_meta_info.json")).toContain(
			'"draft_name":"fishcut-test-renamed"',
		);
		expect(w.info).toContain(
			'"canvas_config":{"ratio":"original","width":1080,"height":1920,"background":null}',
		);
	});

	test("a document the draft cannot hold is refused with every cause", () => {
		const { draft, doc } = load();
		const solid = run(
			run(doc, "asset.add", {
				id: "asset_solid",
				kind: "solid",
				props: { color: "#112233" },
			}),
			"segment.add",
			{
				id: "seg_solid",
				track_id: "5EED0050-0000-4000-8000-000000000002",
				asset_id: "asset_solid",
				at_us: 6_000_000,
				duration_us: 1_000_000,
			},
		);
		expect(() => documentToDraft(solid, draft)).toThrow(DraftWriteUnsupported);
		try {
			documentToDraft(solid, draft);
		} catch (e) {
			expect((e as DraftWriteUnsupported).causes.join(" ")).toContain(
				"seg_solid",
			);
		}
	});
});

/** Leaf paths whose value differs between two JSON texts (paths of ids, not array places, for tracks and entries). */
function changedLeaves(a: string, b: string): string[] {
	const flat = (v: unknown, path: string, out: Map<string, unknown>) => {
		if (Array.isArray(v))
			v.forEach((x, i) => {
				const id = (x as { id?: unknown } | null)?.id;
				flat(x, `${path}/${typeof id === "string" ? id : i}`, out);
			});
		else if (v && typeof v === "object")
			for (const [k, x] of Object.entries(v)) flat(x, `${path}/${k}`, out);
		else out.set(path, v);
		return out;
	};
	const A = flat(JSON.parse(a), "", new Map());
	const B = flat(JSON.parse(b), "", new Map());
	return [...new Set([...A.keys(), ...B.keys()])]
		.filter((k) => A.get(k) !== B.get(k))
		.sort();
}

describe("picture placement through import and write (render bundle 1)", () => {
	const segPath = `/tracks/5EED0050-0000-4000-8000-000000000001/segments/${SEG.a}`;

	test("the import maps clip, crop and the main-track fill onto the core props", () => {
		const { doc } = load();
		expect(seg(doc, SEG.a).props).toMatchObject({
			x: 0,
			y: 0,
			scale_x: 1,
			scale_y: 1,
			rotation: 0,
			opacity: 1,
		});
		expect(seg(doc, SEG.a).props.backdrop).toBeUndefined();
	});

	test("a move writes clip.transform only", () => {
		const { draft, doc } = load();
		const edited = run(doc, "segment.set_transform", {
			segment_id: SEG.a,
			props: { x: 0.25, y: -0.5 },
		});
		const w = write(edited, draft);
		expect(changedLeaves(srcText(draft), w.info)).toEqual([
			`${segPath}/clip/transform/x`,
			`${segPath}/clip/transform/y`,
		]);
		const clip = parse(w.info).tracks[0]?.segments[0]?.clip as {
			transform: { x: number; y: number };
		};
		// the core's y is down, CapCut's is up
		expect(clip.transform).toEqual({ x: 0.25, y: 0.5 });
		// only the Fishcut-only "edited" marks go to the fishcut file, not the position
		const ns = JSON.parse(w.read("fishcut.json")) as {
			segments: Record<string, { props?: unknown; edited?: unknown }>;
		};
		expect(ns.segments[SEG.a]?.props).toBeUndefined();
		expect(ns.segments[SEG.a]?.edited).toEqual({
			"props.x": true,
			"props.y": true,
		});
		// and it reads back as the same document
		const back = draftToDocument(readDraftFolder(w.dir), { media }).doc;
		expect(seg(back, SEG.a).props).toMatchObject({ x: 0.25, y: -0.5 });
	});

	test("a crop writes the asset entry's crop and keeps the picture where the core shows it", () => {
		const { draft, doc } = load();
		const edited = run(doc, "segment.set_crop", {
			segment_id: SEG.a,
			props: { crop_left: 0.25 },
		});
		const w = write(edited, draft);
		const changed = changedLeaves(srcText(draft), w.info);
		const mat = "/materials/videos/5EED0020-0000-4000-8000-000000000001/crop";
		expect(changed).toContain(`${mat}/upper_left_x`);
		expect(changed).toContain(`${mat}/lower_left_x`);
		// cut in place in the core: CapCut fits the cropped part again, so scale and centre move to match
		expect(changed).toContain(`${segPath}/clip/transform/x`);
		const back = draftToDocument(readDraftFolder(w.dir), { media }).doc;
		const p = seg(back, SEG.a).props;
		const q = seg(edited, SEG.a).props;
		for (const k of ["x", "y", "scale_x", "scale_y", "crop_left"])
			expect(Math.abs((p[k] as number) - (q[k] as number))).toBeLessThan(1e-12);
	});

	test("the main-track background fill writes the 조각's canvases entry", () => {
		const { draft, doc } = load();
		const edited = run(doc, "segment.set_backdrop", {
			segment_id: SEG.a,
			props: { backdrop: "blur", backdrop_blur: 0.375 },
		});
		const w = write(edited, draft);
		const fill = "/materials/canvases/5EED0040-0000-4000-8000-000000000001";
		expect(changedLeaves(srcText(draft), w.info)).toEqual([
			`${fill}/blur`,
			`${fill}/type`,
		]);
		const back = draftToDocument(readDraftFolder(w.dir), { media }).doc;
		expect(seg(back, SEG.a).props).toMatchObject({
			backdrop: "blur",
			backdrop_blur: 0.375,
		});
	});

	test("a reversed or uncroppable picture stays kind capcut with the reason", () => {
		const { draft } = load();
		const tl = parse(srcText(draft));
		const s = tl.tracks[0]?.segments[0] as { reverse: boolean };
		s.reverse = true;
		const dir = join(temp, `reverse-${n++}`);
		const src = readDraftFolder(join(temp, "src/synthetic-basic"));
		writeDraftFolder(src, dir);
		const fs = require("node:fs") as typeof import("node:fs");
		fs.writeFileSync(join(dir, draft.timelinePath), JSON.stringify(tl));
		if (draft.timelinePath !== "draft_info.json")
			fs.writeFileSync(join(dir, "draft_info.json"), JSON.stringify(tl));
		const { doc, report } = draftToDocument(readDraftFolder(dir), { media });
		expect(seg(doc, SEG.a).kind).toBe("capcut");
		expect(report.capcutKind.find((c) => c.id === SEG.a)?.reason).toMatch(
			/reverse/,
		);
	});
});

describe("a split half shares no id with the original", () => {
	/** Every `id` string in a JSON value, with how often it appears. */
	function idCounts(
		v: unknown,
		into = new Map<string, number>(),
	): Map<string, number> {
		if (Array.isArray(v)) for (const x of v) idCounts(x, into);
		else if (typeof v === "object" && v !== null) {
			for (const [k, x] of Object.entries(v)) {
				if (k === "id" && typeof x === "string")
					into.set(x, (into.get(x) ?? 0) + 1);
				else idCounts(x, into);
			}
		}
		return into;
	}

	test("keyframes, animation entries and draft-level keyframe entries are the half's own copies", () => {
		const { draft, doc } = load();
		const split = run(doc, "segment.split", {
			segment_id: SEG.a,
			at_us: 1_000_000,
		});
		const w = write(split, draft);
		const out = JSON.parse(w.info) as {
			tracks: { segments: Record<string, unknown>[] }[];
			materials: Record<string, { id: string; [k: string]: unknown }[]>;
			keyframes: { videos: { id: string }[] };
		};
		type Seg = {
			id: string;
			material_id: string;
			extra_material_refs: string[];
			keyframe_refs: string[];
			common_keyframes: {
				id: string;
				keyframe_list: { id: string; time_offset: number; values: number[] }[];
			}[];
		};
		const [left, right] = (out.tracks[0] as { segments: unknown[] })
			.segments as Seg[];
		if (!left || !right) throw new Error("two halves expected");
		// no id appears twice anywhere in the draft (each id has one owner)
		for (const [id, n] of idCounts(out))
			expect({ id, n }).toEqual({ id, n: 1 });
		// the original half keeps what it had
		expect(left.common_keyframes[0]?.id).toBe(
			"5EED0080-0000-4000-8000-000000000002",
		);
		expect(left.keyframe_refs).toEqual([
			"5EED0080-0000-4000-8000-000000000001",
		]);
		// the new half has its own inline keyframes, cut to its span (motion.ts)
		expect(right.common_keyframes[0]?.id).not.toBe(
			left.common_keyframes[0]?.id,
		);
		const lk = left.common_keyframes[0]?.keyframe_list ?? [];
		const rk = right.common_keyframes[0]?.keyframe_list ?? [];
		expect(
			rk.map((k) => k.id).filter((id) => lk.some((o) => o.id === id)),
		).toEqual([]);
		// the new half starts after the last keyframe (source 1.5 s): it holds that value from its own source start
		expect(rk.map((k) => [k.time_offset, k.values])).toEqual([
			[2_000_000, [1.5]],
		]);
		expect(lk.map((k) => k.values)).toEqual([[-2.04], [1.5]]);
		// its keyframe_refs point to its own copy of the draft-level entry, which exists
		expect(right.keyframe_refs).toHaveLength(1);
		expect(right.keyframe_refs[0]).not.toBe(left.keyframe_refs[0]);
		expect(out.keyframes.videos.map((e) => e.id)).toContain(
			right.keyframe_refs[0] as string,
		);
		expect(out.keyframes.videos).toHaveLength(2);
		// the animation entry it owns is a copy with its own nested animation id
		const anims = out.materials.material_animations ?? [];
		expect(anims).toHaveLength(2);
		const leftAnim = anims.find((a) =>
			left.extra_material_refs.includes(a.id),
		) as unknown as { animations: { id: string }[] };
		const rightAnim = anims.find((a) =>
			right.extra_material_refs.includes(a.id),
		) as unknown as { animations: { id: string }[] };
		expect(leftAnim).not.toBe(rightAnim);
		expect(leftAnim.animations[0]?.id).toBe(
			"5EED0090-0000-4000-8000-000000000002",
		);
		expect(rightAnim.animations[0]?.id).not.toBe(leftAnim.animations[0]?.id);
		// every reference of both halves resolves to an entry that exists
		const all = idCounts(out);
		for (const s of [left, right])
			for (const r of [
				s.material_id,
				...s.extra_material_refs,
				...s.keyframe_refs,
			])
				expect(all.has(r)).toBe(true);
		// spelled like the original: the float 0.0 of a copied keyframe stays 0.0
		expect(w.info).toContain(
			`"id":"${rk[0]?.id}","curveType":"Line","time_offset":2000000,"left_control":{"x":0.0,"y":0.0},"values":[1.5]`,
		);
		// writing again gives the same bytes
		expect(write(split, draft).info).toBe(w.info);
	});

	// #1321 (9790f804e): nested ids and owned entries stay unique after a sequence of splits.
	test("generated partitions write distinct ids and fully resolved references", () => {
		for (let count = 2; count <= 6; count++) {
			const { draft, doc } = load();
			let edited = doc;
			for (let i = 1; i < count; i++) {
				const previous = edited.tracks[0]?.segments[i - 1];
				if (!previous) throw new Error("missing segment to split");
				edited = run(edited, "segment.split", {
					segment_id: previous.id,
					at_us: Math.floor((3_000_000 * i) / count),
					new_id: `right_${i}`,
				});
			}
			const out = JSON.parse(write(edited, draft).info) as {
				tracks: {
					segments: {
						material_id: string;
						extra_material_refs: string[];
						keyframe_refs: string[];
						target_timerange: { duration: number };
					}[];
				}[];
			};
			const ids = idCounts(out);
			expect([...ids.values()].every((n) => n === 1)).toBe(true);
			const pieces = out.tracks[0]?.segments.slice(0, count) ?? [];
			expect(pieces).toHaveLength(count);
			expect(
				pieces.reduce((sum, piece) => sum + piece.target_timerange.duration, 0),
			).toBe(3_000_000);
			for (const piece of pieces)
				for (const ref of [
					piece.material_id,
					...piece.extra_material_refs,
					...piece.keyframe_refs,
				])
					expect(ids.has(ref)).toBe(true);
		}
	});

	test("a second split of the new half also gets its own ids", () => {
		const { draft, doc } = load();
		const once = run(doc, "segment.split", {
			segment_id: SEG.a,
			at_us: 1_000_000,
		});
		const w1 = write(once, draft);
		const mid = (
			JSON.parse(w1.info) as { tracks: { segments: { id: string }[] }[] }
		).tracks[0]?.segments[1]?.id as string;
		// the core knows the half by its core id; find it
		const coreId = once.tracks[0]?.segments[1]?.id as string;
		expect(mid).not.toBe(coreId);
		const twice = run(once, "segment.split", {
			segment_id: coreId,
			at_us: 2_000_000,
		});
		const w2 = write(twice, draft);
		const out = JSON.parse(w2.info);
		for (const [id, n] of idCounts(out))
			expect({ id, n }).toEqual({ id, n: 1 });
	});
});

describe("a pasted 조각 is written like a split copy", () => {
	const idsOf = (
		v: unknown,
		into = new Map<string, number>(),
	): Map<string, number> => {
		if (Array.isArray(v)) for (const x of v) idsOf(x, into);
		else if (typeof v === "object" && v !== null)
			for (const [k, x] of Object.entries(v)) {
				if (k === "id" && typeof x === "string")
					into.set(x, (into.get(x) ?? 0) + 1);
				else idsOf(x, into);
			}
		return into;
	};

	/** What the editor's 복사 holds for a 조각: what segment.paste takes. */
	const copyOf = (s: Segment) => ({
		kind: s.kind,
		asset_id: s.asset_id,
		duration_us: s.duration_us,
		...(s.source ? { source: s.source } : {}),
		props: s.props,
		...(s.capcut ? { capcut: s.capcut } : {}),
	});

	test("paste carries the CapCut field; the written draft has the copy with its own UUID, entries, keyframes and material", () => {
		const { draft, doc } = load();
		const a = seg(doc, SEG.a);
		// the spot after the last 조각 of the main track; the main track's magnet may move it, so read it back
		const pasted = run(doc, "segment.paste", {
			segment: copyOf(a) as unknown as Json,
			to: "5EED0050-0000-4000-8000-000000000001",
			at_us: 5_000_000,
			id: "seg_pasted",
		});
		const copy = seg(pasted, "seg_pasted");
		expect(copy.capcut).toEqual(a.capcut as Json as never);
		const w = write(pasted, draft);
		const out = JSON.parse(w.info) as {
			tracks: { segments: Record<string, unknown>[] }[];
			materials: Record<string, { id: string }[]>;
			keyframes: { videos: { id: string }[] };
		};
		type S = {
			id: string;
			material_id: string;
			extra_material_refs: string[];
			keyframe_refs: string[];
			target_timerange: { start: number; duration: number };
			common_keyframes: { id: string }[];
		};
		const segs = (out.tracks[0] as { segments: unknown[] }).segments as S[];
		expect(segs).toHaveLength(3);
		const original = segs.find((x) => x.id === SEG.a) as S;
		const mine = segs.find((x) => x.id !== SEG.a && x.id !== SEG.b) as S;
		expect(mine.id).toMatch(/^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/);
		expect(mine.target_timerange.duration).toBe(3_000_000);
		// own material, own entries, own keyframes and keyframe entry
		expect(mine.material_id).not.toBe(original.material_id);
		for (let i = 0; i < original.extra_material_refs.length; i++) {
			const o = original.extra_material_refs[i] as string;
			const m = mine.extra_material_refs[i] as string;
			if (o !== "5EED0060-0000-4000-8000-000000000001") expect(m).not.toBe(o);
		}
		expect(mine.common_keyframes[0]?.id).not.toBe(
			original.common_keyframes[0]?.id,
		);
		expect(out.keyframes.videos.map((e) => e.id)).toContain(
			mine.keyframe_refs[0] as string,
		);
		// the original 조각 is byte-for-byte what it was
		const before = JSON.parse(srcText(draft)) as typeof out;
		expect(JSON.stringify(segs.find((x) => x.id === SEG.a))).toBe(
			JSON.stringify((before.tracks[0] as { segments: unknown[] }).segments[0]),
		);
		// no id has two owners; every reference resolves
		const all = idsOf(out);
		for (const [id, n] of all) expect({ id, n }).toEqual({ id, n: 1 });
		for (const r of [
			mine.material_id,
			...mine.extra_material_refs,
			...mine.keyframe_refs,
		])
			expect(all.has(r)).toBe(true);
		// the shared mask entry is still one entry
		expect(out.materials.common_mask).toHaveLength(1);
		// reads back as a valid document with the copy as its own 조각
		const back = draftToDocument(readDraftFolder(w.dir), { media }).doc;
		expect(validateDocument(back, kinds)).toEqual([]);
		expect(back.tracks[0]?.segments).toHaveLength(3);
		// and writing again gives the same bytes
		expect(write(pasted, draft).info).toBe(w.info);
	});

	// #1319 (827ba6d23): every pasted copy must own its new material and retain its CapCut fields.
	test("repeated pastes keep the original and each copy independently addressable", () => {
		const { doc, draft } = load();
		const original = seg(doc, SEG.a);
		let edited = doc;
		for (let i = 0; i < 7; i++) {
			edited = run(edited, "segment.paste", {
				segment: copyOf(original) as unknown as Json,
				to: "5EED0050-0000-4000-8000-000000000001",
				at_us: 5_000_000 + i * original.duration_us,
				id: `copy_${i}`,
			});
			const out = JSON.parse(write(edited, draft).info) as {
				tracks: { segments: { id: string; material_id: string }[] }[];
			};
			const clips = out.tracks[0]?.segments ?? [];
			expect(clips).toHaveLength(3 + i);
			expect(new Set(clips.map((clip) => clip.material_id)).size).toBe(
				clips.length,
			);
			expect([...idsOf(out).values()].every((n) => n === 1)).toBe(true);
			expect(clips.find((clip) => clip.id === SEG.a)).toEqual(
				JSON.parse(srcText(draft)).tracks[0].segments[0],
			);
		}
	});

	test("a paste onto a busy spot makes a new overlay track; the draft gets a CapCut track for it", () => {
		const { draft, doc } = load();
		const cap = seg(doc, SEG.caption);
		const pasted = run(doc, "segment.paste", {
			segment: copyOf(cap) as unknown as Json,
			to: "5EED0050-0000-4000-8000-000000000002",
			at_us: 500_000,
			id: "seg_pasted_text",
		});
		expect(pasted.tracks).toHaveLength(doc.tracks.length + 1);
		const w = write(pasted, draft);
		const out = JSON.parse(w.info) as {
			tracks: {
				type: string;
				flag: number;
				segments: { id: string; material_id: string }[];
			}[];
			materials: Record<string, { id: string; content?: string }[]>;
		};
		const added = out.tracks.find((t) =>
			t.segments.some((x) => x.id !== SEG.caption && t.type === "text"),
		);
		expect(added).toMatchObject({ type: "text", flag: 0 });
		expect(out.materials.texts).toHaveLength(2);
		const all = idsOf(out);
		for (const [id, n] of all) expect({ id, n }).toEqual({ id, n: 1 });
	});

	test("a CapCut 조각 (sticker) pastes too: its field travels and it gets its own material", () => {
		const { draft, doc } = load();
		const st = seg(doc, SEG.sticker);
		const pasted = run(doc, "segment.paste", {
			segment: copyOf(st) as unknown as Json,
			to: "5EED0050-0000-4000-8000-000000000003",
			at_us: 3_000_000,
			id: "seg_sticker2",
		});
		const w = write(pasted, draft);
		const out = JSON.parse(w.info) as {
			materials: Record<string, { id: string }[]>;
		};
		expect(out.materials.stickers).toHaveLength(2);
		for (const [id, n] of idsOf(out)) expect({ id, n }).toEqual({ id, n: 1 });
	});
});

describe("a CapCut 조각 with a source range (its file not found)", () => {
	const loadBare = () => {
		const draft = readDraftFolder(join(temp, "src", "synthetic-basic"));
		const { doc } = draftToDocument(draft, { media: () => undefined });
		return { draft, doc: JSON.parse(JSON.stringify(doc)) as VideoDocument };
	};

	// #1417 (812413293): the source range of an unreadable media segment must survive any edit.
	test("every generated interior cut of an opaque source-backed segment is refused at write", () => {
		const { doc, draft } = loadBare();
		for (let step = 1; step < 12; step++) {
			const at = Math.floor((seg(doc, SEG.a).duration_us * step) / 12);
			const edited = run(doc, "segment.split", {
				segment_id: SEG.a,
				at_us: at,
				new_id: "right",
			});
			expect(() => documentToDraft(edited, draft)).toThrow(/source range/);
		}
	});

	test("as imported it writes back byte for byte; a move keeps its source range", () => {
		const { draft, doc } = loadBare();
		expect(seg(doc, SEG.a).kind).toBe("capcut");
		expect(write(doc, draft).info).toBe(srcText(draft));
		const moved = run(doc, "segment.move", {
			segment_id: SEG.b,
			at_us: 6_000_000,
		});
		const out = parse(write(moved, draft).info);
		// the main track's magnet decides where it lands; its length and source range stay
		const b = out.tracks[0]?.segments.find((x) => x.id === SEG.b);
		const target = b?.target_timerange as { duration: number } | undefined;
		expect(target?.duration).toBe(2_000_000);
		expect(b?.source_timerange).toEqual({ start: 0, duration: 2_000_000 });
	});

	test("a split or trim is refused: the core does not know which part of the source each piece plays", () => {
		const { draft, doc } = loadBare();
		const split = run(doc, "segment.split", {
			segment_id: SEG.a,
			at_us: 1_500_000,
			new_id: "seg_right",
		});
		const trimmed = run(doc, "segment.trim", {
			segment_id: SEG.a,
			edge: "start",
			to_us: 1_000_000,
		});
		for (const edited of [split, trimmed]) {
			let causes: readonly string[] = [];
			try {
				documentToDraft(edited, draft);
			} catch (e) {
				if (!(e instanceof DraftWriteUnsupported)) throw e;
				causes = e.causes;
			}
			expect(causes.join(" ")).toContain(`${SEG.a}: `);
			expect(causes.join(" ")).toContain("source range");
		}
	});
});

describe("CapCut keys named like the codec's own keys in the CapCut field", () => {
	const variant = (name: string, from: string, to: string): string => {
		const dir = join(temp, `reserved-${name}`);
		cpSync(join(temp, "src", "synthetic-basic"), dir, { recursive: true });
		for (const f of [
			"draft_info.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		]) {
			const text = readFileSync(join(dir, f), "utf8");
			expect(text).toContain(from);
			writeFileSync(join(dir, f), text.replace(from, to));
		}
		return dir;
	};
	const cases: [string, string, string, string][] = [
		[
			"material list",
			'"id":"5EED0020-0000-4000-8000-000000000001"',
			'"id":"5EED0020-0000-4000-8000-000000000001","list":"future"',
			"list",
		],
		[
			"segment owned_entries",
			'"id":"5EED0010-0000-4000-8000-000000000001"',
			'"id":"5EED0010-0000-4000-8000-000000000001","owned_entries":7',
			"owned_entries",
		],
		[
			"draft shared_entries",
			'"id":"5EED0002-0000-4000-8000-000000000001"',
			'"id":"5EED0002-0000-4000-8000-000000000001","shared_entries":"future"',
			"shared_entries",
		],
	];
	// #1417 (6d05f4423): reserved key collisions are detected independently of the unknown field's value.
	test("reserved keys with any JSON value refuse import before values can be lost", () => {
		for (const [name, from, , key] of cases) {
			for (const [i, value] of [
				null,
				false,
				0,
				"later",
				{ extra: true },
				[1, 2],
			].entries()) {
				const to = `${from},"${key}":${JSON.stringify(value)}`;
				const draft = readDraftFolder(
					variant(`property-${name.replaceAll(" ", "-")}-${i}`, from, to),
				);
				expect(() => draftToDocument(draft, { media })).toThrow(key);
			}
		}
	});

	for (const [name, from, to, key] of cases)
		test(`a ${name} key is refused on import, never dropped or moved`, () => {
			const draft = readDraftFolder(variant(name.replace(/ /g, "-"), from, to));
			expect(() => draftToDocument(draft, { media })).toThrow(DraftImportError);
			expect(() => draftToDocument(draft, { media })).toThrow(key);
		});
});

describe("the read-back check compares CapCut's speed fields (#1502)", () => {
	// #1502 (0cf6fc475): accept whole-microsecond rounding but detect a genuine speed change.
	test("one microsecond of either rounding direction passes for generated short clips", () => {
		const { doc, draft } = load();
		const { dir } = write(doc, draft);
		const segment = seg(doc, SEG.b);
		if (!segment.source) throw new Error("fixture needs a source");
		for (let power = 7; power <= 18; power++) {
			const duration = 2 ** power + 1;
			for (const offset of [-1, 0, 1, Math.ceil(duration / 10)]) {
				const changed = {
					...segment,
					duration_us: duration,
					source: {
						in_us: segment.source.in_us,
						out_us: segment.source.in_us + duration + offset,
					},
				};
				const expected = {
					...doc,
					tracks: doc.tracks.map((t) => ({
						...t,
						segments: t.segments.map((s) => (s.id === SEG.b ? changed : s)),
					})),
				};
				const reason = speedFieldsWhy(dir, draft.timelinePath, expected);
				if (offset <= 1) expect(reason).toBeUndefined();
				else expect(reason).toContain(SEG.b);
			}
		}
	});

	test("a written draft whose speed fields stayed 1.0 fails, the right one passes", () => {
		const { draft, doc } = load();
		const sped = run(doc, "segment.set_speed", {
			segment_id: SEG.b,
			speed: 1.5,
		});
		const w = write(sped, draft);
		expect(speedFieldsWhy(w.dir, draft.timelinePath, sped)).toBeUndefined();
		// what Fishcut wrote before the fix: the length changed, the fields did not
		const raw = JSON.parse(w.info) as {
			tracks: { segments: { id: string; speed: number }[] }[];
		};
		const b = raw.tracks[0]?.segments.find((x) => x.id === SEG.b);
		expect(b?.speed).toBeGreaterThan(1.4);
		(b as { speed: number }).speed = 1;
		const stale = JSON.stringify(raw);
		writeFileSync(join(w.dir, draft.timelinePath), stale);
		const bad = speedFieldsWhy(w.dir, draft.timelinePath, sped);
		expect(bad).toContain("speed");
	});

	test("CapCut's own 1 us rounding of a short 조각 passes, a real speed difference still fails", () => {
		const { draft, doc } = load();
		const w = write(doc, draft);
		// a 0.17 s 조각 CapCut cut at speed 1 keeps 166666 us of source in 166667 us (ratio 0.999994)
		type Lengths = {
			tracks: {
				segments: {
					id: string;
					duration_us: number;
					source?: { in_us: number; out_us: number };
				}[];
			}[];
		};
		const rounded = structuredClone(doc) as unknown as Lengths;
		const b = rounded.tracks
			.flatMap((t) => t.segments)
			.find((x) => x.id === SEG.b);
		if (!b?.source) throw new Error("SEG.b has no source");
		b.duration_us = 166667;
		b.source.out_us = b.source.in_us + 166666;
		const asDoc = rounded as unknown as VideoDocument;
		expect(speedFieldsWhy(w.dir, draft.timelinePath, asDoc)).toBeUndefined();
		// 1% off is not rounding
		b.source.out_us = b.source.in_us + 165000;
		expect(speedFieldsWhy(w.dir, draft.timelinePath, asDoc)).toContain("speed");
	});
});
