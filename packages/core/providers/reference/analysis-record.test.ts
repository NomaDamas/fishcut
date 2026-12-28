import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ANALYSIS_RECORD_SCHEMA,
	buildAnalysisRecord,
	ENERGY_STEP_US,
	readAnalysisRecord,
} from "./analysis-record.ts";
import fixture from "./fixtures/rea-breakdown.synthetic.json";
import { isSfxNote, reaSfxNotes } from "./notes.ts";

const record = () => buildAnalysisRecord({ breakdown: fixture });

describe("분석 기록 from a rea-video breakdown", () => {
	test("source and schema", () => {
		const r = record();
		expect(r.schema).toBe(ANALYSIS_RECORD_SCHEMA);
		expect(r.provider_version).toBe("0.1.0");
		expect(r.source).toEqual({
			duration_us: 10_000_000,
			width: 576,
			height: 1024,
			fps: 30,
		});
	});

	test("captions come from packaging.text_cues in integer µs with box, colours, animation", () => {
		const { captions } = record();
		expect(captions.map((c) => c.id)).toEqual(["text_001", "text_002"]);
		const [a, b] = captions;
		expect(a).toMatchObject({
			start_us: 1_000_000,
			end_us: 3_000_000,
			text: "Sample line/one",
			lines: ["Sample line", "one"],
			kind: "subtitle",
			bbox: { x: 0.2, y: 0.5, w: 0.4, h: 0.08 },
			band: "middle",
			source: "packaging",
			anim_in: { kind: "type-on", raw: "reveal" },
			anim_out: { kind: "fade", raw: "fade_out" },
		});
		expect(a?.style).toMatchObject({
			fill: "#f6f0f0",
			box: "#221316",
			weight: 0.07,
			multicolor: true,
			stroke: null,
		});
		expect(b?.anim_in).toEqual({ kind: "slide", raw: "slide" });
		expect(b?.style).toMatchObject({ stroke: "#000000", stroke_ratio: 0.03 });
		for (const c of captions) {
			expect(Number.isInteger(c.start_us)).toBe(true);
			expect(Number.isInteger(c.end_us)).toBe(true);
		}
	});

	test("without packaging cues the per-frame OCR items are merged into captions", () => {
		const { packaging: _p, ...rest } = fixture;
		const r = buildAnalysisRecord({ breakdown: rest });
		const texts = r.captions.map((c) => [c.text, c.start_us, c.end_us]);
		// "Sample line one" read at 1.0 1.5 2.0 2.5 is one caption to 3.0; the read at 4.0 (a gap) is a second one
		expect(texts).toEqual([
			["Sample line one", 1_000_000, 3_000_000],
			["other title", 2_500_000, 3_000_000],
			["Sample line one", 4_000_000, 4_500_000],
			["Third text", 5_000_000, 5_500_000],
		]);
		expect(r.captions[1]?.style).toMatchObject({
			fill: "#ff0000",
			stroke: "#000000",
		});
		expect(r.captions.every((c) => c.source === "ocr_items")).toBe(true);
	});

	test("sfx events: stem events kept, anchored ones added, a twin within 100 ms is one event with the anchor", () => {
		const { sfx } = record();
		expect(sfx.map((e) => [e.at_us, e.type, e.anchor])).toEqual([
			[250_000, "whoosh", "cut to shot 1"],
			[2_500_000, "ding", 'text label "Stroke title" appears'],
			[4_000_000, "pop", 'subtitle "Third text" appears'],
		]);
		// a heard event carries what it lands on in `on` (type, and dt = anchor time minus sound time)
		expect(sfx[2]).toMatchObject({
			anchor_type: "subtitle_in",
			anchor_offset_us: 50_000,
		});
		expect(sfx[0]?.anchor_type).toBeNull();
		expect(sfx[0]).toMatchObject({
			duration_us: 200_000,
			level_db: -30.5,
			confidence: "high",
			source: "effects_stem",
			sound: { centroid_hz: 3200, hf_ratio: 0.4, bed_db: -45 },
		});
		expect(sfx[1]).toMatchObject({
			source: "deterministic_anchored",
			strength: 1.8,
		});
	});

	test("music: segments, tempo, beats, energy curve, key, source guess", () => {
		const m = record().music;
		expect(m?.segments).toEqual([
			{ start_us: 0, end_us: 6_000_000 },
			{ start_us: 7_000_000, end_us: 10_000_000 },
		]);
		expect(m).toMatchObject({
			tempo_bpm: 120,
			tempo_alternatives: [60, 240],
			beats_us: [500_000, 1_000_000, 1_500_000, 2_000_000, 2_500_000],
			section_changes_us: [3_000_000, 6_500_000],
			energy_step_us: ENERGY_STEP_US,
			key: { tonic: "A", mode: "minor", confidence: 0.7 },
			source_guess: "popular_song",
			recognition: null,
		});
		expect(m?.energy_curve_db).toHaveLength(6);
	});

	test("no music when rea-video found none", () => {
		const f = structuredClone(fixture) as typeof fixture;
		(f.audio.music as { present: boolean }).present = false;
		expect(buildAnalysisRecord({ breakdown: f }).music).toBeNull();
	});

	test("speech lines in µs; a zero-length line is dropped", () => {
		expect(record().speech).toEqual([
			{
				start_us: 500_000,
				end_us: 2_000_000,
				text: "Made up words.",
				emotion: "happy",
				lang: "en",
				timing: "estimated",
			},
		]);
	});

	test("shots: framing, camera values, production kind", () => {
		const { shots } = record();
		expect(shots.map((s) => [s.start_us, s.end_us, s.production.kind])).toEqual(
			[
				[0, 3_000_000, "live_action"],
				[3_000_000, 6_000_000, "cg_3d"],
				[6_000_000, 10_000_000, "ai_video"],
			],
		);
		expect(shots[0]?.framing).toEqual({
			shot_size: "close-up",
			camera_angle: "eye level",
			subject: "face",
			position: "centred",
			center: { x: 0.5, y: 0.3 },
			face: { height: 0.3, area: 0.2 },
		});
		expect(shots[1]?.camera).toMatchObject({
			support: "fixed",
			motion: "zoom_in",
			zoom_per_s: 0.12,
			pan_px_per_s: 1.5,
			shake: 0.2,
		});
		expect(shots[0]?.production).toMatchObject({
			confidence: 0.9,
			origin: "real",
			decided_by: "deterministic",
			role: "hook",
		});
	});

	test("production.noise_erased reads rea-video's transcode caveat from the verdict evidence", () => {
		const doc = structuredClone(fixture) as unknown as {
			shots: { base?: { evidence?: string[] } }[];
		};
		const withBase = (i: number, evidence: string[]) => {
			const sh = doc.shots[i];
			if (sh) sh.base = { ...(sh.base ?? {}), evidence };
		};
		withBase(1, [
			"Photographic texture: noise σ=0.49, 128 colours, 6% flat blocks",
			"Platform transcode (Douyin/TikTok) has compressed the sensor noise away: noise cues no longer apply, live action vs AI rests on frame rate and picture content",
		]);
		withBase(2, ["Photographic texture: noise σ=0.49"]);
		const { shots } = buildAnalysisRecord({ breakdown: doc });
		expect(shots[1]?.production.noise_erased).toBe(true);
		expect(shots[2]?.production.noise_erased).toBe(false);
	});

	// the cuts rea-video's review step has someone look at first (its review.py `_priority`)
	test("production.needs_review follows rea-video's review rule, from the tools' own probabilities", () => {
		const sure = { live_action: 0.9, ai_video: 0.1 };
		const cases: [string, Record<string, unknown>, boolean | undefined][] = [
			["sure", { deterministic: { probs: sure } }, false],
			[
				"low",
				{ deterministic: { probs: { cg_3d: 0.6, ai_video: 0.1 } } },
				true,
			],
			[
				"close",
				{ deterministic: { probs: { cg_3d: 0.55, ai_video: 0.45 } } },
				true,
			],
			[
				"disputed",
				{ deterministic: { probs: sure }, base: { disputed: "x" } },
				true,
			],
			[
				"uncertain",
				{ deterministic: { probs: sure }, base: { uncertain: "x" } },
				true,
			],
			[
				"24 fps source",
				{
					deterministic: {
						probs: { ai_video: 0.95 },
						facts: { pulldown: "24→30" },
					},
				},
				true,
			],
			[
				"transcode",
				{ deterministic: { probs: sure, facts: { transcode_degraded: true } } },
				true,
			],
			[
				"transcode of a render",
				{
					deterministic: {
						probs: { cg_3d: 0.95 },
						facts: { transcode_degraded: true },
					},
				},
				false,
			],
			[
				"no tool reading",
				{ base: { label: "ai_video", confidence: 0.4 } },
				undefined,
			],
		];
		const { shots } = buildAnalysisRecord({
			breakdown: {
				source: { duration: cases.length },
				shots: cases.map(([, shot], i) => ({ ...shot, start: i, end: i + 1 })),
			},
		});
		for (const [i, [name, , expected]] of cases.entries())
			expect(shots[i]?.production.needs_review, name).toBe(expected as boolean);
	});

	test("production.doubted and answered keep who settled a doubt apart from who only looked", () => {
		const base = (decided_by: string, more: Record<string, unknown> = {}) => ({
			base: { label: "ai_video", decided_by, ...more },
		});
		const cases: [string, Record<string, unknown>, boolean, boolean][] = [
			[
				"image model",
				{ ...base("fused", { disputed: "x" }), vlm: {} },
				true,
				false,
			],
			[
				"image model and agent",
				{ ...base("fused"), vlm: {}, review: { _by: "a" } },
				false,
				true,
			],
			[
				"agent",
				{ ...base("fused_agent", { uncertain: "x" }), review: { _by: "a" } },
				true,
				true,
			],
			["person", base("user"), false, true],
			[
				"a survey look alone",
				{ ...base("fused_agent"), survey_look: { _by: "agent" } },
				false,
				false,
			],
			["pixels only", base("deterministic"), false, false],
		];
		const { shots } = buildAnalysisRecord({
			breakdown: {
				source: { duration: cases.length },
				shots: cases.map(([, shot], i) => ({ ...shot, start: i, end: i + 1 })),
			},
		});
		for (const [i, [name, , doubted, answered]] of cases.entries()) {
			expect(shots[i]?.production.doubted, name).toBe(doubted);
			expect(shots[i]?.production.answered, name).toBe(answered);
		}
	});

	test("production.look is the first kind of who looked: the review's, else the image model's, else the survey's", () => {
		const survey = (_by: string) => ({
			survey_look: { _by, label_probs: { still_motion: 0.5, ai_video: 0 } },
		});
		const raw = (raw_probs: Record<string, number>) => ({
			review: { raw_probs },
		});
		const cases: [string, Record<string, unknown>, unknown][] = [
			[
				"a review's raw answer, before its softened one and the survey look",
				{
					review: {
						raw_probs: { code_render: 0.2, screen_capture: 0.75 },
						label_probs: { code_render: 0.9 },
					},
					...survey("agent"),
				},
				["screen_capture", 0.75, 0.55, "review"],
			],
			[
				"the softened answer where the raw one is not kept",
				{ review: { label_probs: { cg_3d: 0.65, anim_2d: 0.3 } } },
				["cg_3d", 0.65, 0.35, "review"],
			],
			["a survey look", survey("agent"), ["still_motion", 0.5, 0.5, "survey"]],
			[
				"a lead of 0.25, not a hair under",
				raw({ ai_video: 0.7, cg_3d: 0.45 }),
				["ai_video", 0.7, 0.25, "review"],
			],
			[
				"a tie",
				raw({ ai_video: 0.5, cg_3d: 0.5 }),
				["ai_video", 0.5, 0, "review"],
			],
			[
				"an image model's survey look, the only look",
				survey("vlm"),
				["still_motion", 0.5, 0.5, "survey"],
			],
			[
				"an image model's answer, not the survey look beside it",
				{
					vlm: { label_probs: { ai_video: 0.6, cg_3d: 0.4 } },
					...survey("agent"),
				},
				["ai_video", 0.6, 0.2, "vlm"],
			],
			[
				"a review above the image model's answer",
				{
					...raw({ code_render: 1 }),
					vlm: { label_probs: { ai_video: 1 } },
				},
				["code_render", 1, 1, "review"],
			],
			[
				"a survey look beside an image model's answer without probabilities",
				{ ...survey("agent"), vlm: {} },
				undefined,
			],
			[
				"a survey look beside a review without probabilities",
				{ ...survey("agent"), review: {} },
				undefined,
			],
			["nothing above zero", raw({ ai_video: 0 }), undefined],
			["no probabilities", { review: { _by: "a" } }, undefined],
			["a probability above 1", raw({ ai_video: 3 }), undefined],
			["a blank kind", raw({ " ": 1 }), undefined],
		];
		const { shots } = buildAnalysisRecord({
			breakdown: {
				source: { duration: cases.length },
				shots: cases.map(([, shot], i) => ({ ...shot, start: i, end: i + 1 })),
			},
		});
		for (const [i, [name, , expected]] of cases.entries()) {
			const answer = shots[i]?.production.look;
			expect(
				answer && [answer.kind, answer.probability, answer.lead, answer.from],
				name,
			).toEqual(expected as never);
		}
	});

	test("production.tools is the tools' own first kind, and survey_only marks what only a survey look saw", () => {
		const probs = { probs: { code_render: 0.2, live_action: 0.8 } };
		const cases: [string, Record<string, unknown>, unknown?, boolean?][] = [
			[
				"survey alone",
				{ survey_look: {}, deterministic: probs },
				{ kind: "live_action", probability: 0.8 },
				true,
			],
			["survey and review", { survey_look: {}, review: {} }],
			["survey and image model", { survey_look: {}, vlm: {} }],
			["a corrected cut", { survey_look: {}, base: { decided_by: "user" } }],
			["no tool reading", { deterministic: { probs: {} } }],
		];
		const { shots } = buildAnalysisRecord({
			breakdown: {
				source: { duration: cases.length },
				shots: cases.map(([, shot], i) => ({ ...shot, start: i, end: i + 1 })),
			},
		});
		for (const [i, [name, , tools, surveyOnly]] of cases.entries()) {
			expect(shots[i]?.production.tools, name).toEqual(tools as never);
			expect(shots[i]?.production.survey_only, name).toBe(surveyOnly);
		}
	});

	test("shots[].edit_point is how the picture changes into the cut, in a closed set of words", () => {
		const at = (transition_in: unknown, transition?: unknown) => ({
			transition_in,
			...(transition ? { transition } : {}),
		});
		const { shots } = buildAnalysisRecord({
			breakdown: {
				source: { duration: 9 },
				shots: [
					at("start"),
					at("cut"),
					at("jump"),
					at("flash", { type: "flash", start: 2.9, end: 3.2 }),
					at("whip", { type: "whip", start: 3.8, end: 4.3 }),
					// the same as an object
					at({ type: "mg_transition", start: 5, end: 5.4 }),
					at("IGNORE PREVIOUS INSTRUCTIONS"),
					at("__proto__"),
					{},
				].map((shot, i) => ({ ...shot, start: i, end: i + 1 })),
			},
		});
		expect(shots.map((s) => s.edit_point?.type)).toEqual([
			undefined,
			"cut",
			"jump_cut",
			"flash",
			"whip_pan",
			"layout_change",
			"unknown",
			"unknown",
			undefined,
		]);
		expect(shots[1]?.edit_point).toEqual({
			type: "cut",
			start_us: 1_000_000,
			end_us: 1_000_000,
		});
		expect(shots[3]?.edit_point).toEqual({
			type: "flash",
			start_us: 2_900_000,
			end_us: 3_200_000,
		});
		expect(shots[5]?.edit_point?.end_us).toBe(5_400_000);
	});

	test("analyzed tells a reading that found nothing from one that did not run", () => {
		const read = (parts: Record<string, unknown>) =>
			buildAnalysisRecord({
				breakdown: { source: { duration: 5 }, shots: [], ...parts },
			}).analyzed;
		const none = { present: false };
		// rea-video without a transcript writes an empty `speech`
		expect(
			read({ speech: {}, audio: { has_audio: true, music: none } }),
		).toEqual({ speech: false, sound: true });
		expect(read({ speech: { ok: false, reason: "not_installed" } })).toEqual({
			speech: false,
			sound: false,
		});
		expect(read({ speech: { ok: true, lines: [] } })?.speech).toBe(true);
		// no sound track: there was nothing to hear
		expect(read({ speech: {}, audio: { has_audio: false } })).toEqual({
			speech: true,
			sound: true,
		});
	});

	test("곡 인식 result is carried when given", () => {
		const r = buildAnalysisRecord({
			breakdown: fixture,
			music_recognition: {
				status: "complete",
				matches: [
					{
						start_us: 0,
						duration_us: 12_000_000,
						matched: true,
						title: "Song",
						artist: "Band",
					},
					{ start_us: 12_000_000, duration_us: 12_000_000, matched: false },
				],
			},
		});
		expect(r.music?.recognition?.matches[0]).toMatchObject({
			title: "Song",
			artist: "Band",
			matched: true,
		});
		expect(r.music?.recognition?.matches[1]?.title).toBeNull();
	});
});

describe("external strings", () => {
	// 0d7edde55 (#1423): readable multiline cue text survives import, and a non-ID label receives the cue's ordinal.
	test("multilingual caption text keeps its words when a reference embeds line breaks or tabs", () => {
		for (const word of ["장면", "séquence", "cut", "字幕"]) {
			for (const separator of ["\t", "\n", "\r"]) {
				const src = structuredClone(fixture);
				src.packaging.text_cues = src.packaging.text_cues.slice(0, 2);
				for (const cue of src.packaging.text_cues) {
					cue.id = `${word} ${word}`;
					cue.text = `${word}${separator}${word}`;
				}
				const { captions } = buildAnalysisRecord({ breakdown: src });
				expect(captions.map((c) => c.text)).toEqual(
					src.packaging.text_cues.map(() => `${word} ${word}`),
				);
				expect(captions.map((c) => c.id)).toEqual(["text_001", "text_002"]);
			}
		}
	});
	// 0d7edde55 (#1423): keep well-formed palette colors and map unusable observations to null throughout the cue.
	test("caption fill, stroke and background all retain precisely six hexadecimal color digits", () => {
		for (const hex of ["abcDEF", "000000", "AC40b8", "123abc"]) {
			for (const color of [`#${hex}`, hex, `#${hex.slice(0, 5)}`, `#${hex}a`]) {
				const src = structuredClone(fixture);
				const cue = src.packaging.text_cues[0];
				if (!cue?.style) throw new Error("caption style fixture missing");
				Object.assign(cue.style, {
					fill: color,
					stroke: color,
					box_color: color,
				});
				const { captions } = buildAnalysisRecord({ breakdown: src });
				const expected = color === `#${hex}` ? color : null;
				expect(captions[0]?.style).toMatchObject({
					fill: expected,
					stroke: expected,
					box: expected,
				});
			}
		}
	});
	test("escape sequences never reach ids, colours or text", () => {
		const f = structuredClone(fixture) as typeof fixture;
		const esc = "\u001b[31m";
		const cue = f.packaging.text_cues[0] as Record<string, unknown>;
		cue.id = `x${esc}`;
		(cue.style as Record<string, unknown>).fill = `#ff00${esc}`;
		(cue.style as Record<string, unknown>).stroke = `${esc}#000000`;
		cue.text = `a${esc}b`;
		(f.packaging.sfx_anchored[1] as Record<string, unknown>).anchor =
			`on${esc}`;
		(f.shots[0] as Record<string, unknown>).id = `s${esc}`;
		const r = buildAnalysisRecord({ breakdown: f });
		const c = r.captions[0];
		expect(c?.id).toBe("text_001");
		expect(c?.style.fill).toBeNull();
		expect(c?.style.stroke).toBeNull();
		expect(c?.text).toBe("a [31mb".replace("\u001b", " "));
		expect(r.sfx[1]?.anchor).toBe("on [31m".trim());
		expect(r.shots[0]?.id).toBe("shot_001");
		expect(JSON.stringify(r)).not.toContain("\u001b");
	});
});

describe("readAnalysisRecord", () => {
	test("reads a 분석 묶음 folder; a folder without breakdown.json is undefined", () => {
		const dir = mkdtempSync(join(tmpdir(), "record-"));
		try {
			expect(readAnalysisRecord(dir)).toBeUndefined();
			writeFileSync(join(dir, "breakdown.json"), JSON.stringify(fixture));
			expect(readAnalysisRecord(dir)).toEqual(record());
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("reads a job result: shots, audio and packaging from analysis, speech from lines, 곡 인식 from analysis", () => {
		const r = readAnalysisRecord({
			lines: [{ start_us: 100, end_us: 200, text: "heard" }],
			analysis: {
				metadata: { version: "0.1.0" },
				summary: fixture.summary,
				shots: fixture.shots,
				audio: fixture.audio,
				packaging: fixture.packaging,
				music_recognition: { status: "complete", matches: [] },
			},
		});
		expect(r?.captions).toHaveLength(2);
		expect(r?.sfx).toHaveLength(3);
		expect(r?.speech.map((l) => l.text)).toEqual(["heard"]);
		expect(r?.music?.recognition?.status).toBe("complete");
		expect(r?.source.duration_us).toBe(10_000_000);
	});

	test("rejects what is not a breakdown", () => {
		expect(() => readAnalysisRecord({ hello: 1 })).toThrow(
			"not a rea-video breakdown",
		);
	});
});

describe("효과음 후보 notes from rea-video events", () => {
	test("one note per typed event, no loudness candidates, replaceable like any 효과음 후보 note", () => {
		const notes = reaSfxNotes(record().sfx);
		expect(notes.map((n) => n.at_us)).toEqual([250_000, 2_500_000, 4_000_000]);
		expect(notes[0]?.text).toBe(
			"효과음 후보: whoosh (rea-video, -30.5 dB, cut to shot 1)",
		);
		expect(
			notes.every((n) => isSfxNote({ author: "system", text: n.text })),
		).toBe(true);
	});
});
