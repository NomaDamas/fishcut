// New 조각 reach a CapCut draft through core commands and the writer (#1370): segment.insert with a seeded asset ->
// documentToDraft makes the CapCut shape of the new 조각, its entry and the entries it owns, spelled like CapCut
// (`1.0`), with ids from the core ids; every other byte stays. All values plainly fake.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import { type VideoDocument, validateDocument } from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import { documentToDraft, draftToDocument } from "./document.ts";
import {
	type DraftFolder,
	readDraftFolder,
	writeDraftFolder,
} from "./draft/draft-folder.ts";
import {
	draftTrackType,
	entryPathOf,
	type NewEntrySeed,
	newEntryProps,
	nextTrackRenderIndex,
	seedFields,
	textSeed,
} from "./new-entries.ts";
import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "./synthetic-drafts.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-new-entries-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
writeSyntheticDrafts(join(temp, "src"));
const runner = new CommandRunner(kinds, createDefaultCommands());
const media = (r: { path: string }) =>
	r.path.startsWith(`${SYNTHETIC_MEDIA}/`) || r.path.startsWith("/fake/")
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;
const N = (n: number) =>
	`FA4E0000-0000-4000-8000-${n.toString(16).toUpperCase().padStart(12, "0")}`;

function load(): { draft: DraftFolder; doc: VideoDocument } {
	const draft = readDraftFolder(join(temp, "src", "synthetic-basic"));
	const { doc } = draftToDocument(draft, { media });
	return { draft, doc: JSON.parse(JSON.stringify(doc)) as VideoDocument };
}

function apply(
	doc: VideoDocument,
	commands: { type: string; params: { [k: string]: Json } }[],
) {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}

let n = 0;
function write(doc: VideoDocument, draft: DraftFolder) {
	const dir = join(temp, `out-${n++}`);
	writeDraftFolder(documentToDraft(doc, draft), dir);
	const text = readFileSync(join(dir, draft.timelinePath), "utf8");
	return { dir, text, info: JSON.parse(text) as Info };
}
interface Info {
	tracks: {
		id: string;
		type: string;
		name: string;
		flag: number;
		segments: Seg[];
	}[];
	materials: { [list: string]: { id: string; [k: string]: unknown }[] };
	duration: number;
}
interface Seg {
	id: string;
	material_id: string;
	extra_material_refs: string[];
	target_timerange: { start: number; duration: number };
	[k: string]: unknown;
}

/** One insert of a seeded asset: the asset, its 조각 and (to) where it goes. */
function insert(
	doc: VideoDocument,
	o: {
		seed: NewEntrySeed;
		kind: string;
		at: number;
		duration?: number;
		to?: string;
		pos?: { x: number; y: number };
		image?: { width: number; height: number };
		n: number;
	},
) {
	const p = newEntryProps(o.seed, doc.canvas, o.pos, o.image);
	return apply(doc, [
		{
			type: "segment.insert",
			params: {
				asset: {
					id: N(o.n),
					kind: o.kind,
					props: p.asset,
					...("path" in o.seed && o.kind !== "text"
						? {
								source: {
									root: "project",
									path: `media/${o.seed.path.split("/").pop()}`,
									sha256: "b".repeat(64),
								},
							}
						: {}),
					capcut: seedFields(o.seed),
				},
				to: o.to ?? "new_overlay",
				at_us: o.at,
				...(o.duration !== undefined ? { duration_us: o.duration } : {}),
				props: p.segment,
				id: N(o.n + 1),
				...(o.to === undefined ? { new_track_id: N(o.n + 2) } : {}),
			},
		},
	]);
}

const segOf = (info: Info, id: string) => {
	for (const t of info.tracks)
		for (const s of t.segments) if (s.id === id) return { t, s };
	throw new Error(`no 조각 ${id}`);
};

describe("the writer makes the CapCut shape of a new 조각", () => {
	test("a caption: texts entry, the animation entry it owns, a new text track; spelled like CapCut", () => {
		const { draft, doc } = load();
		const seed = textSeed("subtitle", "Fake caption", { group: "g" });
		const next = insert(doc, {
			seed,
			kind: "text",
			at: 1_000_000,
			duration: 2_000_000,
			pos: { x: 0, y: -0.73 },
			n: 10,
		});
		const { info, text } = write(next, draft);
		const { t, s } = segOf(info, N(11));
		expect(t.type).toBe("text");
		expect(t.id).toBe(N(12));
		expect(s.material_id).toBe(N(10));
		expect(s.target_timerange).toEqual({
			start: 1_000_000,
			duration: 2_000_000,
		});
		expect((s.clip as { transform: { y: number } }).transform.y).toBeCloseTo(
			-0.73,
			6,
		);
		const m = info.materials.texts?.find((x) => x.id === N(10));
		expect(m?.type).toBe("subtitle");
		expect(String(m?.content)).toContain("Fake caption");
		expect(s.extra_material_refs).toHaveLength(1);
		const anim = info.materials.material_animations?.find(
			(x) => x.id === s.extra_material_refs[0],
		);
		expect(anim?.type).toBe("sticker_animation");
		// CapCut's spelling of the new nodes: floats keep their .0
		expect(text).toContain(`"id":"${N(11)}","source_timerange":null`);
		expect(text).toMatch(/"global_alpha":1\.0/);
	});

	test("music: audios entry of type music, five owned entries, a new audio track at the end", () => {
		const { draft, doc } = load();
		const seed: NewEntrySeed = {
			entry: "audio",
			type: "music",
			path: "/fake/music.mp3",
			name: "music.mp3",
			duration_us: 4_000_000,
		};
		const withTrack = apply(doc, [
			{ type: "track.add", params: { type: "audio", id: N(22) } },
		]);
		const next = insert(withTrack, {
			seed,
			kind: "audio",
			at: 500_000,
			to: N(22),
			n: 20,
		});
		const { info } = write(next, draft);
		const { t, s } = segOf(info, N(21));
		expect(t.type).toBe("audio");
		expect(info.tracks.at(-1)?.id).toBe(N(22));
		expect(s.clip).toBeNull();
		expect(s.extra_material_refs).toHaveLength(5);
		const m = info.materials.audios?.find((x) => x.id === N(20));
		expect(m).toMatchObject({ type: "music", path: "/fake/music.mp3" });
		const beats = info.materials.beats?.find((x) =>
			s.extra_material_refs.includes(x.id),
		);
		expect(beats?.enable_ai_beats).toBe(false);
	});

	test("a new 조각 played at another speed writes that speed (1462), not 1.0 beside a shorter source range", () => {
		const { draft, doc } = load();
		const seed: NewEntrySeed = {
			entry: "audio",
			type: "music",
			path: "/fake/music.mp3",
			name: "music.mp3",
			duration_us: 8_000_000,
		};
		const withTrack = apply(doc, [
			{ type: "track.add", params: { type: "audio", id: N(22) } },
		]);
		const added = insert(withTrack, {
			seed,
			kind: "audio",
			at: 0,
			to: N(22),
			n: 20,
		});
		const slowed = apply(added, [
			{
				type: "segment.set_speed",
				params: { segment_id: N(21), speed: 0.8 },
			},
		]);
		const { info } = write(slowed, draft);
		const { s: seg } = segOf(info, N(21));
		const sourceRange = seg.source_timerange as { duration: number };
		expect(sourceRange.duration / seg.target_timerange.duration).toBeCloseTo(
			0.8,
			5,
		);
		expect(seg.speed as number).toBeCloseTo(0.8, 5);
		const speeds = info.materials.speeds?.find((x) =>
			seg.extra_material_refs.includes(x.id),
		);
		expect(speeds?.speed as number).toBeCloseTo(0.8, 5);
	});

	test("a video on a new overlay track goes after the last video track, flag 2, and the draft grows", () => {
		const { draft, doc } = load();
		const before = JSON.parse(
			readFileSync(join(draft.root, draft.timelinePath), "utf8"),
		) as Info;
		const seed: NewEntrySeed = {
			entry: "video",
			path: "/fake/clip.mp4",
			name: "clip.mp4",
			width: 640,
			height: 360,
			duration_us: 30_000_000,
			has_audio: false,
		};
		const next = insert(doc, { seed, kind: "video", at: 20_000_000, n: 30 });
		const { info } = write(next, draft);
		const { t, s } = segOf(info, N(31));
		expect(t).toMatchObject({ type: "video", flag: 2 });
		const lastVideo = info.tracks.findLastIndex((x) => x.type === "video");
		expect(info.tracks[lastVideo]?.id).toBe(N(32));
		expect(
			info.tracks.filter((x) => x.type !== "video").map((x) => x.id),
		).toEqual(before.tracks.filter((x) => x.type !== "video").map((x) => x.id));
		expect(s.extra_material_refs).toHaveLength(7);
		expect(info.duration).toBe(50_000_000);
	});

	test("the new 조각 reads back as the same core values, and writing twice gives the same bytes", () => {
		const { draft, doc } = load();
		const next = insert(doc, {
			seed: textSeed("text", "Fake title"),
			kind: "text",
			at: 0,
			duration: 1_000_000,
			pos: { x: 0, y: 0.5 },
			n: 40,
		});
		const a = write(next, draft);
		const b = write(next, draft);
		expect(a.text).toBe(b.text);
		const again = draftToDocument(readDraftFolder(a.dir), { media }).doc;
		const got = again.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === N(41));
		const want = next.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === N(41));
		expect(got?.at_us).toBe(want?.at_us as number);
		expect(got?.duration_us).toBe(want?.duration_us as number);
		for (const k of ["x", "y", "scale"])
			expect(got?.props[k]).toEqual(want?.props[k] as Json);
		const ga = again.assets.find((x) => x.id === N(40));
		const wa = next.assets.find((x) => x.id === N(40));
		for (const k of ["text", "font_size", "color"])
			expect(ga?.props[k]).toEqual(wa?.props[k] as Json);
	});

	test("a text in-animation (#1441): CapCut's text shape from the cached bundle, read back as the same preset", () => {
		const FADE_IN = "6798320778182922760";
		const bundle = `/fake-cache/User Data/Cache/effect/${FADE_IN}/fake-folder`;
		const cache = {
			cacheRoots: ["/fake-cache/User Data"],
			exists: (p: string) => p === bundle,
		};
		const { draft, doc } = load();
		const next = apply(
			insert(doc, {
				seed: textSeed("text", "Fake fade"),
				kind: "text",
				at: 0,
				duration: 1_000_000,
				n: 60,
			}),
			[
				{
					type: "segment.animate",
					params: {
						segment_id: N(61),
						slot: "in",
						preset: "fade_linear",
						duration_us: 300_000,
					},
				},
			],
		);
		// without the bundle in this Mac's cache the writer refuses instead of writing an animation CapCut lacks
		expect(() => documentToDraft(next, draft)).toThrow(/not in this Mac/);
		const dir = join(temp, `out-${n++}`);
		writeDraftFolder(
			documentToDraft(next, draft, {
				effectBundle: (rid) => (rid === FADE_IN ? bundle : undefined),
				cache,
			}),
			dir,
		);
		const info = JSON.parse(
			readFileSync(join(dir, draft.timelinePath), "utf8"),
		) as Info;
		const { s } = segOf(info, N(61));
		const anim = info.materials.material_animations?.find((x) =>
			s.extra_material_refs.includes(x.id),
		) as unknown as { animations: { [k: string]: unknown }[] };
		expect(anim.animations).toHaveLength(1);
		expect(anim.animations[0]).toMatchObject({
			resource_id: FADE_IN,
			type: "in",
			start: 0,
			duration: 300_000,
			path: bundle,
			panel: "",
			material_type: "sticker",
		});
		const again = draftToDocument(readDraftFolder(dir), { media, cache }).doc;
		const got = again.tracks
			.flatMap((t) => t.segments)
			.find((x) => x.id === N(61));
		expect(got?.props.animation_in).toBe("fade_linear");
		expect(got?.props.animation_in_us).toBe(300_000);
	});

	test("ai_beats and font_file are core props the writer maps to the beats entry and the font path", () => {
		const { draft, doc } = load();
		const withTrack = apply(doc, [
			{ type: "track.add", params: { type: "audio", id: N(52) } },
		]);
		let next = insert(withTrack, {
			seed: {
				entry: "audio",
				type: "sound",
				path: "/fake/sfx.wav",
				name: "sfx.wav",
				duration_us: 1_000_000,
			},
			kind: "audio",
			at: 0,
			to: N(52),
			n: 50,
		});
		next = insert(next, {
			seed: textSeed("text", "Fake font"),
			kind: "text",
			at: 0,
			duration: 1_000_000,
			n: 60,
		});
		next = apply(next, [
			{
				type: "segment.set_audio",
				params: { segment_id: N(51), props: { ai_beats: true } },
			},
			{
				type: "text.set_style",
				params: {
					segment_id: N(61),
					props: { font_file: "/fake/fonts/Fake-Black.otf" },
				},
			},
		]);
		const { info, dir } = write(next, draft);
		const { s } = segOf(info, N(51));
		const beats = info.materials.beats?.find((x) =>
			s.extra_material_refs.includes(x.id),
		);
		expect(beats?.enable_ai_beats).toBe(true);
		const text = info.materials.texts?.find((x) => x.id === N(60));
		expect(text?.font_path).toBe("/fake/fonts/Fake-Black.otf");
		expect(String(text?.content)).toContain("/fake/fonts/Fake-Black.otf");
		// the seed's float size keeps its spelling when the font path is written into content (#1716)
		expect(String(text?.content)).toContain('"size": 15.0');
		const again = draftToDocument(readDraftFolder(dir), { media }).doc;
		const seg = again.tracks
			.flatMap((t) => t.segments)
			.find((x) => x.id === N(51));
		expect(seg?.props.ai_beats).toBe(true);
		expect(again.assets.find((x) => x.id === N(60))?.props.font_file).toBe(
			"/fake/fonts/Fake-Black.otf",
		);
	});

	test("an untouched document still writes byte for byte", () => {
		const { draft, doc } = load();
		const { text } = write(doc, draft);
		expect(text).toBe(
			readFileSync(join(draft.root, draft.timelinePath), "utf8"),
		);
	});
});

describe("nextTrackRenderIndex, draftTrackType, entryPathOf (#1370)", () => {
	// #1370, 291af5036. A newly created text or sticker keeps its assigned render index when older tracks disappear.
	test("interleaved text and sticker inserts keep their native indices and default to unnamed tracks", () => {
		const { draft, doc } = load();
		const original = JSON.parse(
			readFileSync(join(draft.root, draft.timelinePath), "utf8"),
		) as Info;
		const indexes = original.tracks
			.flatMap((t) => t.segments)
			.map((s) => s.track_render_index)
			.filter((v): v is number => typeof v === "number");
		const next = Math.max(-1, ...indexes) + 1;
		for (const firstSticker of [false, true]) {
			let current = doc;
			for (let i = 0; i < 4; i++) {
				const sticker = (i % 2 === 0) === firstSticker;
				const index = nextTrackRenderIndex(current);
				expect(index).toBe(next + i);
				const seed: NewEntrySeed = sticker
					? {
							entry: "sticker",
							path: "/fake/mark.png",
							name: "mark",
							resource_id: "synthetic",
							track_render_index: index,
						}
					: { ...textSeed("text", `Title ${i}`), track_render_index: index };
				current = insert(current, {
					seed,
					kind: sticker ? "image" : "text",
					at: 200000 * i,
					duration: 800000,
					image: { width: 320, height: 180 },
					n: 100 + 10 * i,
				});
			}
			for (let mask = 1; mask < 8; mask++) {
				let edited = current;
				for (let i = 0; i < 3; i++)
					if (mask & (1 << i))
						edited = apply(edited, [
							{
								type: "segment.delete",
								params: { segment_id: N(101 + 10 * i) },
							},
						]);
				const { info } = write(edited, draft);
				for (let i = 0; i < 4; i++) {
					if (mask & (1 << i)) continue;
					const { s, t } = segOf(info, N(101 + 10 * i));
					expect(s.track_render_index).toBe(next + i);
					expect(t.type).toBe(
						(i % 2 === 0) === firstSticker ? "sticker" : "text",
					);
					expect(t.name).toBe("");
				}
			}
		}
	});

	test("a fixed value in a seed counts like a draft's own; a new track's type and an asset's path come from the seed", () => {
		const seed = textSeed("text", "Fake fixed");
		const doc = {
			assets: [
				{
					id: "a1",
					kind: "text",
					props: {},
					capcut: seedFields({ ...seed, track_render_index: 7 }),
				},
				{
					id: "a2",
					kind: "video",
					props: {},
					capcut: seedFields({
						entry: "video",
						path: "/fake/clip.mp4",
						name: "clip",
						width: 2,
						height: 2,
						duration_us: 1,
						has_audio: false,
					}),
				},
			],
			tracks: [
				{
					id: "t1",
					type: "visual",
					segments: [{ id: "s1", asset_id: "a1", capcut: undefined }],
				},
				{
					id: "t2",
					type: "visual",
					segments: [
						{ id: "s2", asset_id: "x", capcut: { track_render_index: 3 } },
					],
				},
			],
		} as unknown as Parameters<typeof nextTrackRenderIndex>[0];
		expect(nextTrackRenderIndex(doc)).toBe(8);
		expect(draftTrackType(doc, doc.tracks[0] as never)).toBe("text");
		expect(entryPathOf(doc.assets[1] as never)).toBe("/fake/clip.mp4");
	});
});

describe("a constant speed stands in CapCut's own speed fields (#1502)", () => {
	// CapCut trusts `speed` of the 조각 and of its speeds entry; on open it trims the source range back to the length
	const speedOf = (info: Info, s: Seg) => ({
		segment: s.speed,
		entry: info.materials.speeds?.find((e) =>
			s.extra_material_refs.includes(e.id),
		)?.speed,
		source: (s.source_timerange as { duration: number }).duration,
		target: s.target_timerange.duration,
	});

	// #1502 (b5d565a96): CapCut's player uses both speed fields, independently of the range durations.
	test("new video segments preserve the requested speed in both fields for integral and fractional rates", () => {
		const { draft, doc } = load();
		for (let halves = 1; halves <= 12; halves++) {
			const speed = halves / 2;
			const target = 100_000 * (halves + 1);
			const source = target * speed;
			const seed: NewEntrySeed = {
				entry: "video",
				path: "/fake/clip.mp4",
				name: "clip.mp4",
				width: 640,
				height: 360,
				has_audio: false,
				duration_us: source,
			};
			const inserted = insert(doc, {
				seed,
				kind: "video",
				at: 20_000_000,
				duration: source,
				n: 60,
			});
			const sped = apply(inserted, [
				{ type: "segment.set_speed", params: { segment_id: N(61), speed } },
			]);
			const { info } = write(sped, draft);
			expect(speedOf(info, segOf(info, N(61)).s)).toEqual({
				segment: speed,
				entry: speed,
				source,
				target,
			});
		}
	});

	test("a new video 조각 sped up after its insert: segment and entry say 1.5", () => {
		const { draft, doc } = load();
		const seed: NewEntrySeed = {
			entry: "video",
			path: "/fake/clip.mp4",
			name: "clip.mp4",
			width: 640,
			height: 360,
			duration_us: 30_000_000,
			has_audio: false,
		};
		const inserted = insert(doc, {
			seed,
			kind: "video",
			at: 20_000_000,
			duration: 3_000_000,
			n: 60,
		});
		const next = apply(inserted, [
			{ type: "segment.set_speed", params: { segment_id: N(61), speed: 1.5 } },
		]);
		const { text, info } = write(next, draft);
		const { s } = segOf(info, N(61));
		const got = speedOf(info, s);
		expect(got.target).toBe(2_000_000);
		expect(got.source / got.target).toBe(1.5);
		expect(got.segment).toBe(1.5);
		expect(got.entry).toBe(1.5);
		expect(text).toContain('"speed":1.5,');
	});

	test("a new audio 조각 sped up after its insert: segment and entry say 2", () => {
		const { draft, doc } = load();
		const withTrack = apply(doc, [
			{ type: "track.add", params: { type: "audio", id: N(72) } },
		]);
		const inserted = insert(withTrack, {
			seed: {
				entry: "audio",
				type: "music",
				path: "/fake/music.mp3",
				name: "music.mp3",
				duration_us: 4_000_000,
			},
			kind: "audio",
			at: 0,
			to: N(72),
			n: 70,
		});
		const next = apply(inserted, [
			{ type: "segment.set_speed", params: { segment_id: N(71), speed: 2 } },
		]);
		const { text, info } = write(next, draft);
		const { s } = segOf(info, N(71));
		const got = speedOf(info, s);
		expect(got.source / got.target).toBe(2);
		expect(got.segment).toBe(2);
		expect(got.entry).toBe(2);
		expect(text).toContain('"speed":2.0,');
	});
});
