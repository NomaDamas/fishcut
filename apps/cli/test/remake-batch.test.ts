// `reference remake`'s command batch (#1441) on the synthetic empty draft shape: the plan becomes one atomic batch the
// editor accepts, and the CapCut writer writes it (texts, a fade in-animation, music and sound entries). All values
// plainly fake; no daemon.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	documentToDraft,
	draftToDocument,
} from "@fishcut/core/capcut/document";
import { readDraftFolder } from "@fishcut/core/capcut/draft-folder";
import { draftPath } from "@fishcut/core/capcut/readable-media";
import type { Locator, VideoDocument } from "@fishcut/core/document";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import type { AnalysisRecord, BgmRecord } from "@fishcut/core/providers";
import { planRemake } from "@fishcut/core/remake";
import { runner } from "../src/capcut-edit/engine.ts";
import { REMAKE_CANVAS, REMAKE_DONOR } from "../src/remake.ts";
import { buildRemakeBatch, type CutMedia } from "../src/remake-batch.ts";
import type { CutClipRequest } from "../src/remake-clips.ts";
import { previzProducer } from "../src/remake-producers.ts";

const FADE_IN = "6798320778182922760";
const BUNDLE = `/fake-cache/User Data/Cache/effect/${FADE_IN}/fake-folder`;
const cache = {
	cacheRoots: ["/fake-cache/User Data"],
	exists: (p: string) => p === BUNDLE,
};
const loc = (name: string): Locator => ({
	root: "project",
	path: `media/${name}`,
	sha256: "c".repeat(64),
});

const shot = (i: number, kind: string) => ({
	id: `shot_00${i}`,
	index: i,
	start_us: (i - 1) * 1_000_000,
	end_us: i * 1_000_000,
	framing: {},
	camera: {},
	production: {
		kind,
		confidence: 0.5,
		origin: null,
		decided_by: "deterministic",
		role: null,
	},
});
const cap = (
	id: string,
	start: number,
	end: number,
	anim: string | null,
	y = 0.1,
) => ({
	id,
	start_us: start,
	end_us: end,
	text: `fake ${id}`,
	lines: [`fake ${id}`],
	kind: "label",
	bbox: { x: 0.1, y, w: 0.2, h: 0.05 },
	angle: 0,
	band: "top",
	line_height: 0.03,
	style: {
		fill: "#ff0000",
		fill_name: null,
		stroke: id === "t1" ? "#000000" : null,
		stroke_name: null,
		stroke_ratio: 0.05,
		box: null,
		weight: null,
		highlight_name: null,
		multicolor: false,
	},
	anim_in: anim ? { kind: anim, raw: anim } : null,
	anim_out: null,
	confidence: 1,
	shot: 1,
	source: "packaging",
});
const record = {
	schema: "fishcut.analysis-record",
	provider: "rea-video",
	provider_version: "0",
	source: { duration_us: 2_000_000, width: 576, height: 1024, fps: 30 },
	shots: [shot(1, "live_action"), shot(2, "screen_capture")],
	// two texts at the same time (in two places: one place and time is one text) need two text tracks
	captions: [
		cap("t1", 0, 1_000_000, "fade"),
		cap("t2", 500_000, 1_500_000, "type-on", 0.5),
		cap("t3", 1_200_000, 1_900_000, "cut"),
	],
	sfx: [],
	music: null,
	speech: [],
} as unknown as AnalysisRecord;
const bgm = {
	schema: "fishcut.bgm-record",
	reference_id: "asset_fake",
	song: { title: "Fake", artist: "Fake", status: "identified", evidence: [] },
	audio: {
		asset_id: null,
		path: "/fake/song.mp3",
		sha256: "d".repeat(64),
		bytes: 1,
		duration_us: 60_000_000,
		source_url: "",
		source_title: "",
		source_channel: null,
		picked_by: [],
		skipped: [],
		downloaded_with: "fake",
	},
	segment: {
		status: "confirmed",
		method: "chroma-xcorr",
		confidence: 1,
		score: 1,
		margin: 1,
		speed: 1.25,
		speed_mode: "tempo",
		pitch_shift_semitones: 0,
		matched_with: "mix",
		reference_start_us: 0,
		reference_end_us: 2_000_000,
		original_start_us: 10_000_000,
		original_end_us: 12_500_000,
		original_duration_us: 2_500_000,
		runner_up: null,
		candidates: [],
	},
	usage: {
		basis: "",
		gain_db: -6,
		fade_in_us: 100_000,
		fade_out_us: 0,
		ducking: [],
		curve: [],
	},
	trail: [],
} as unknown as BgmRecord;

function donorDoc(): VideoDocument {
	const draft = readDraftFolder(join(PROGRAM_ROOT, REMAKE_DONOR));
	return JSON.parse(
		JSON.stringify(draftToDocument(draft, { media: () => undefined }).doc),
	) as VideoDocument;
}

describe("reference remake batch: audio 조각 on the frame grid", () => {
	test("every SFX and BGM 조각 starts and lasts whole frames", () => {
		const sfxPlan = {
			event: 0,
			at_us: 100_000,
			max_duration_us: 12_000_000,
			type: "pop",
			evidence: "heard" as const,
			file: "/fake/pop.mp3",
			name: "sfx-001-pop-fake.mp3",
			source: "fake",
			license: "CC0",
			score: 1,
			audio_sim: 1,
			good_enough: true,
		};
		const base = planRemake({
			record,
			bgm: null,
			sfx: null,
			canvas: REMAKE_CANVAS,
			writable: { in: new Set(), out: new Set() },
		});
		const plan = { ...base, cuts: [], texts: [], sfx: [sfxPlan] };
		const media = {
			draftPath: draftPath("Resources/fishcut-media/pop.mp3"),
			locator: loc("pop.mp3"),
			file: "/fake/pop.mp3",
			name: "pop.mp3",
			// 0.145011 s: CapCut keeps 4 frames = 133 333 us
			duration_us: 145_011,
		};
		const out = buildRemakeBatch({
			doc: donorDoc(),
			plan,
			canvas: REMAKE_CANVAS,
			cuts: new Map(),
			bgm: new Map(),
			sfx: new Map([[sfxPlan, media]]),
			reference: "asset_fake",
		});
		expect(out.sfxSegments.get(sfxPlan)?.duration_us).toBe(133_333);
		const r = runner.apply(donorDoc(), out.commands as never, { actor: "ai" });
		const frame = 1_000_000 / 30;
		const audio = r.ok
			? r.doc.tracks
					.flatMap((t) => t.segments)
					.filter((x) => x.kind === "audio")
			: [];
		expect(audio.length).toBeGreaterThan(0);
		for (const a of audio) {
			const t = { start_us: a.at_us, duration_us: a.duration_us };
			expect(
				Math.abs(t.start_us / frame - Math.round(t.start_us / frame)),
			).toBeLessThan(1e-3);
			expect(
				Math.abs(t.duration_us / frame - Math.round(t.duration_us / frame)),
			).toBeLessThan(1e-3);
		}
	});
});

describe("reference remake batch", () => {
	const plan = planRemake({
		record,
		bgm,
		sfx: null,
		canvas: REMAKE_CANVAS,
		writable: { in: new Set(["fade_linear"]), out: new Set() },
	});
	const card = (method: string, i: number): CutMedia => ({
		draftPath: draftPath(`Resources/fishcut-media/remake-card-${method}.png`),
		locator: loc(`card-${method}.png`),
		file: "/fake/card.png",
		name: `placeholder-${method}-shot_00${i}.png`,
		duration_us: 0,
		width: 1080,
		height: 1920,
		kind: "image",
		filled: false,
		producer: null,
	});
	const doc = donorDoc();
	// 26e62ea7e: a group of siblings shares each attempt; failures are retryable and success is private to this remake invocation.
	test("previz sibling requests coalesce, retry after any sequence of failed jobs, and start fresh on the next remake", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-previz-runs-"));
		try {
			const clips = record.shots.map((shot) => ({
				shot_id: shot.id,
				file: `${shot.id}.mp4`,
				frames: 30,
			}));
			for (const clip of clips)
				writeFileSync(join(dir, clip.file), "mocked job output");
			for (const failures of [0, 1, 2, 4]) {
				let calls = 0;
				const runJob: NonNullable<CutClipRequest["runJob"]> = async (
					type,
					params,
				) => {
					calls++;
					expect(type).toBe("reference.previz");
					expect(params.shots).toEqual(clips.map((c) => c.shot_id));
					return calls <= failures
						? { ok: false, why: "synthetic failure" }
						: { ok: true, result: { cuts: clips } };
				};
				const batch = (runToken: string) =>
					Promise.all(
						record.shots.map((shot, i) => {
							const cut = plan.cuts[i];
							if (!cut) throw new Error("missing planned cut");
							return previzProducer({
								cut,
								shot,
								captions: [],
								reference: {
									file: "fixture",
									width: 576,
									height: 1024,
									fps: 30,
								},
								canvas: REMAKE_CANVAS,
								workDir: join(dir, shot.id),
								sourceProjectDir: dir,
								referenceId: "ref",
								siblings: clips.map((c) => c.shot_id),
								runToken,
								runJob,
							});
						}),
					);
				const token = `run-${failures}`;
				for (let i = 0; i < failures; i++)
					expect(await batch(token)).toEqual([null, null]);
				for (let i = 0; i < 2; i++)
					expect((await batch(token)).map((clip) => clip?.file)).toEqual(
						clips.map((c) => join(dir, c.file)),
					);
				expect(calls).toBe(failures + 1);
				await batch(`${token}-new`);
				expect(calls).toBe(failures + 2);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	// 62f4240e5 (#1567): overlapping texts get distinct CapCut layers for every generated overlap count.
	test("simultaneous captions each survive the CapCut round trip on their own layer", () => {
		const prototype = plan.texts[0];
		if (!prototype) throw new Error("caption missing in remake fixture");
		for (let count = 1; count <= 6; count++) {
			const texts = Array.from({ length: count }, (_, i) => ({
				...prototype,
				caption_id: `text-${i}`,
				caption_ids: [`text-${i}`],
				text: `caption ${i}`,
				at_us: 0,
				duration_us: 1_000_000,
				animation_in: null,
				animation_out: null,
			}));
			const batch = buildRemakeBatch({
				doc,
				plan: { ...plan, texts, cuts: [], bgm: [], sfx: [] },
				canvas: REMAKE_CANVAS,
				cuts: new Map(),
				bgm: new Map(),
				sfx: new Map(),
				reference: "asset_fake",
			});
			const written = documentToDraft(
				batch.doc,
				readDraftFolder(join(PROGRAM_ROOT, REMAKE_DONOR)),
				{ cache },
			);
			const back = draftToDocument(written, {
				cache,
				media: () => undefined,
			}).doc;
			const refs = back.tracks.flatMap((track) =>
				track.segments.filter((s) => s.kind === "text"),
			);
			expect(refs).toHaveLength(count);
			const layers = refs.map(
				(s) =>
					(s.capcut as { track_render_index?: number } | undefined)
						?.track_render_index,
			);
			expect(layers.every((number) => typeof number === "number")).toBe(true);
			expect(new Set(layers).size).toBe(count);
		}
	});
	const out = buildRemakeBatch({
		doc,
		plan,
		canvas: REMAKE_CANVAS,
		cuts: new Map([
			[1, card("previz", 1)],
			[2, card("harness", 2)],
		]),
		bgm: new Map(
			plan.bgm.map((b) => [
				b,
				{
					draftPath: draftPath("Resources/fishcut-media/bgm.mp3"),
					locator: loc("bgm.mp3"),
					file: "/fake/song.mp3",
					name: "bgm.mp3",
					duration_us: 60_000_000,
				},
			]),
		),
		sfx: new Map(),
		reference: "asset_fake",
	});

	test("one atomic batch the editor accepts, as the daemon applies it", () => {
		const r = runner.apply(doc, out.commands as never, { actor: "ai" });
		expect(r.ok).toBe(true);
		const segs = r.doc.tracks.flatMap((t) => t.segments);
		expect(segs.filter((s) => s.kind === "image")).toHaveLength(2);
		expect(segs.filter((s) => s.kind === "text")).toHaveLength(3);
		expect(segs.filter((s) => s.kind === "audio")).toHaveLength(1);
		// the two cuts share one track; overlapping texts take two
		const trackOf = (id: string) =>
			r.doc.tracks.find((t) => t.segments.some((s) => s.id === id))?.id;
		expect(trackOf(out.cutSegments.get(1) as string)).toBe(
			trackOf(out.cutSegments.get(2) as string),
		);
		expect(trackOf(out.textSegments.get("t1") as string)).not.toBe(
			trackOf(out.textSegments.get("t2") as string),
		);
		expect(trackOf(out.textSegments.get("t3") as string)).toBe(
			trackOf(out.textSegments.get("t1") as string),
		);
		// as few text tracks as the overlap allows: the most texts on screen at once is two
		const textTracks = r.doc.tracks.filter((t) =>
			t.segments.some((s) => s.kind === "text"),
		);
		expect(textTracks).toHaveLength(2);
		expect(r.doc.canvas).toMatchObject({ width: 1080, height: 1920 });
		// the plan's times are already on the frame grid the inserts keep (frame-grid.ts): nothing was moved
		expect(out.warnings).toEqual([]);
	});

	test("texts, the in-animation, the outline and the BGM speed reach the CapCut draft and read back", () => {
		const draft = readDraftFolder(join(PROGRAM_ROOT, REMAKE_DONOR));
		const written = documentToDraft(out.doc, draft, {
			effectBundle: (rid) => (rid === FADE_IN ? BUNDLE : undefined),
			cache,
		});
		const back = draftToDocument(written, {
			media: (m) => ({
				rel: `media/${m.path.split("/").pop()}`,
				sha256: "e".repeat(64),
			}),
			cache,
		}).doc;
		const segs = back.tracks.flatMap((t) => t.segments);
		const t1 = segs.find((s) => s.id === out.textSegments.get("t1"));
		expect(t1?.props.animation_in).toBe("fade_linear");
		expect(t1?.at_us).toBe(0);
		expect(t1?.props.x).toBeCloseTo(-0.6, 6);
		expect(t1?.props.y).toBeCloseTo(-0.75, 6);
		const a1 = back.assets.find((a) => a.id === t1?.asset_id);
		expect(a1?.props.color).toBe("#FF0000");
		expect(a1?.props.stroke_width as number).toBeGreaterThan(0);
		// type-on has no CapCut animation: no animation, and the plan says so
		const t2 = segs.find((s) => s.id === out.textSegments.get("t2"));
		expect(t2?.props.animation_in).toBeUndefined();
		expect(plan.skipped.map((s) => s.id)).toEqual(["t2"]);
		const music = segs.find((s) => s.kind === "audio");
		// 2.5 s of the song at 1.25x fills the 2 s reference stretch
		expect(music?.source).toEqual({ in_us: 10_000_000, out_us: 12_500_000 });
		expect(music?.duration_us).toBe(2_000_000);
		expect(music?.props.volume as number).toBeCloseTo(0.501, 3);
		expect(music?.props.fade_in_us).toBe(100_000);
		// each text track has its own place in CapCut's layer order (track_render_index), as the draft batch gives it
		const textIndex = back.tracks
			.filter((t) => t.segments.some((s) => s.kind === "text"))
			.map((t) =>
				t.segments.map(
					(s) =>
						(s.capcut as { track_render_index?: number } | undefined)
							?.track_render_index,
				),
			);
		expect(textIndex).toHaveLength(2);
		for (const own of textIndex) expect(new Set(own).size).toBe(1);
		expect(textIndex[0]?.[0]).not.toBe(textIndex[1]?.[0]);
	});

	test("a producer's clip (rows 7, 8): a video 조각 for the cut's time, its own sound silenced, written as a CapCut video", () => {
		const clip: CutMedia = {
			draftPath: draftPath("Resources/fishcut-media/cut-001-previz.mp4"),
			locator: loc("cut-001-previz.mp4"),
			file: "/fake/cut-001-previz.mp4",
			name: "cut-001-previz.mp4",
			duration_us: 1_500_000,
			width: 1080,
			height: 1920,
			has_audio: true,
			kind: "video",
			filled: true,
			producer: "fake-previz",
		};
		const filled = buildRemakeBatch({
			doc: donorDoc(),
			plan,
			canvas: REMAKE_CANVAS,
			cuts: new Map([
				[1, clip],
				[2, card("harness", 2)],
			]),
			bgm: new Map(),
			sfx: new Map(),
			reference: "asset_fake",
		});
		const draft = readDraftFolder(join(PROGRAM_ROOT, REMAKE_DONOR));
		const back = draftToDocument(
			documentToDraft(filled.doc, draft, {
				effectBundle: (rid) => (rid === FADE_IN ? BUNDLE : undefined),
				cache,
			}),
			{
				media: (m) => ({
					rel: `media/${m.path.split("/").pop()}`,
					sha256: "e".repeat(64),
				}),
				cache,
			},
		).doc;
		const v = back.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === filled.cutSegments.get(1));
		expect(v?.kind).toBe("video");
		expect(v?.at_us).toBe(0);
		expect(v?.duration_us).toBe(1_000_000);
		expect(v?.source).toEqual({ in_us: 0, out_us: 1_000_000 });
		expect(v?.props.volume).toBe(0);
		const a = filled.doc.assets.find(
			(x) =>
				x.id ===
				filled.doc.tracks
					.flatMap((t) => t.segments)
					.find((s) => s.id === filled.cutSegments.get(1))?.asset_id,
		);
		expect(a?.provenance?.params).toMatchObject({
			method: "previz",
			filled: true,
			producer: "fake-previz",
		});
	});
});
