import { describe, expect, test } from "bun:test";
import {
	ceilToFrameGrid,
	floorToFrameGrid,
	snapToFrameGrid,
} from "../capcut/frame-grid.ts";
import { TEXT_RULES } from "../capcut/text.ts";
import {
	type AnalysisRecord,
	buildAnalysisRecord,
	type RecordCaption,
	type RecordSfx,
	type RecordShot,
} from "../providers/reference/analysis-record.ts";
import type { BgmRecord } from "../providers/reference/bgm-types.ts";
import type {
	SfxMatch,
	SfxMatchReport,
} from "../providers/reference/sfx-match.ts";
import { type ShotEvidence, shotEvidence } from "./evidence.ts";
import {
	boxCentre,
	decideMethod,
	needsEvidence,
	planBgm,
	planRemake,
	planSfx,
	planTexts,
	REMAKE_RULES,
	sizeUnits,
} from "./plan.ts";

const FPS = { num: 30, den: 1 };
const CANVAS = { width: 1080, height: 1920, fps: FPS };
const ALL = {
	in: new Set(["fade_linear", "type_on", "rise", "pop"]),
	out: new Set<string>(),
};

function shot(
	index: number,
	kind: string | null,
	extra: Partial<RecordShot["production"]> = {},
): RecordShot {
	return {
		id: `shot_${String(index).padStart(3, "0")}`,
		index,
		start_us: (index - 1) * 1_000_000,
		end_us: index * 1_000_000,
		framing: {
			shot_size: null,
			camera_angle: null,
			subject: null,
			position: null,
			center: null,
			face: null,
		},
		camera: {
			support: null,
			motion: null,
			move: null,
			shake: null,
			zoom_per_s: null,
			pan_px_per_s: null,
			pan_dir_deg: null,
			rot_deg_per_s: null,
		},
		production: {
			kind,
			confidence: 0.5,
			origin: null,
			decided_by: "deterministic",
			role: null,
			...extra,
		},
	} as RecordShot;
}

function caption(over: Partial<RecordCaption> = {}): RecordCaption {
	return {
		id: "text_001",
		start_us: 1_010_000,
		end_us: 2_600_000,
		text: "you can ask/the flowers",
		lines: ["you can ask", "the flowers"],
		kind: "subtitle",
		bbox: { x: 0.2, y: 0.5, w: 0.4, h: 0.06 },
		angle: 0,
		band: "middle",
		line_height: 0.03,
		style: {
			fill: "#f6f0f0",
			fill_name: "white",
			stroke: null,
			stroke_name: null,
			stroke_ratio: null,
			box: null,
			weight: 0.07,
			highlight_name: null,
			multicolor: false,
		},
		anim_in: { kind: "fade", raw: "fade" },
		anim_out: null,
		confidence: 1,
		shot: 1,
		source: "packaging",
		...over,
	};
}

function sfxEvent(over: Partial<RecordSfx> = {}): RecordSfx {
	return {
		at_us: 500_000,
		duration_us: 200_000,
		type: "pop",
		level_db: -20,
		strength: null,
		confidence: "medium",
		source: "effects_stem",
		anchor: null,
		anchor_type: null,
		anchor_offset_us: null,
		sound: { centroid_hz: null, hf_ratio: null, bed_db: null },
		...over,
	};
}

function record(over: Partial<AnalysisRecord> = {}): AnalysisRecord {
	return {
		schema: "fishcut.analysis-record",
		provider: "rea-video",
		provider_version: "0.1.0",
		source: { duration_us: 3_000_000, width: 576, height: 1024, fps: 30 },
		shots: [
			shot(1, "live_action"),
			shot(2, "screen_capture"),
			shot(3, "cg_3d"),
		],
		captions: [caption()],
		sfx: [],
		music: null,
		speech: [],
		...over,
	} as AnalysisRecord;
}

function match(index: number, e: RecordSfx, chosen: boolean): SfxMatch {
	return {
		event: {
			index,
			at_us: e.at_us,
			duration_us: e.duration_us,
			type: e.type,
			level_db: e.level_db,
			evidence: e.source === "deterministic_anchored" ? "anchored" : "heard",
		},
		anchor: {
			kind: "none",
			label: null,
			at_us: null,
			offset_us: null,
			from: "none",
		},
		snippet: null,
		chosen: chosen
			? {
					source: "local-kit",
					id: "kit:pop",
					label: "pop",
					file: "/kit/pop 1.wav",
					license: "CC0-1.0",
					resource: {},
					score: 0.7,
					audio_sim: 0.6,
					type_fit: 0.5,
					feature_sim: 0.5,
					good_enough: true,
					runner_ups: [],
				}
			: null,
		tried: [],
	} as unknown as SfxMatch;
}

function report(matches: SfxMatch[]): SfxMatchReport {
	return {
		schema: "fishcut.sfx-match",
		model: "clap",
		rules: {},
		matches,
		counts: {},
		good: matches.length,
	} as unknown as SfxMatchReport;
}

describe("cut method", () => {
	test("live action and AI video are previz, a screen is harness", () => {
		expect(decideMethod(shot(1, "live_action")).method).toBe("previz");
		expect(decideMethod(shot(1, "ai_video")).method).toBe("previz");
		expect(decideMethod(shot(1, "screen_capture")).method).toBe("harness");
		expect(decideMethod(shot(1, "anim_2d")).method).toBe("harness");
	});
	test("cg_3d is previz only when rea-video says the origin is real footage", () => {
		expect(decideMethod(shot(1, "cg_3d", { origin: "rendered" })).method).toBe(
			"harness",
		);
		expect(decideMethod(shot(1, "cg_3d", { origin: "real" })).method).toBe(
			"previz",
		);
	});
	describe("live-action evidence for a label the transcode left in doubt", () => {
		const doubt = { origin: "rendered", noise_erased: true };
		const ev = (over: Partial<ShotEvidence> = {}): ShotEvidence => ({
			person: "none",
			person_conf: null,
			hands: 0,
			hand_conf: null,
			objects: 0,
			object_conf: null,
			kinds: [],
			detector: "rtdetr",
			...over,
		});
		test("cg_3d rendered with a person or hands is previz, with the numbers in the reason", () => {
			const person = decideMethod(
				shot(1, "cg_3d", doubt),
				undefined,
				ev({ person: "behind", person_conf: 0.93 }),
			);
			expect(person).toMatchObject({
				method: "previz",
				decided_by: "evidence",
			});
			expect(person.reason).toContain("conf 0.93");
			expect(
				decideMethod(
					shot(1, "cg_3d", doubt),
					undefined,
					ev({ hands: 1, hand_conf: 0.7 }),
				).method,
			).toBe("previz");
			expect(
				decideMethod(
					shot(1, "cg_3d", doubt),
					undefined,
					ev({ objects: 1, object_conf: 0.73, kinds: ["clock"] }),
				).method,
			).toBe("previz");
		});
		// 6eb057b23 (#1461): for doubtful CG labels, evidence is sufficient iff a hand, person or confident object was seen.
		test("doubtful cuts react to independent combinations of people, hands and object confidence", () => {
			for (const person of ["none", "behind"] as const) {
				for (const hands of [0, 1, 2]) {
					for (const objects of [0, 1, 3]) {
						for (const conf of [0.01, 0.49, 0.5, 0.99]) {
							const detected = ev({
								person,
								hands,
								objects,
								object_conf: conf,
							});
							const expected =
								person !== "none" || hands > 0 || (objects > 0 && conf >= 0.5);
							expect(
								decideMethod(shot(1, "cg_3d", doubt), undefined, detected)
									.method,
								JSON.stringify(detected),
							).toBe(expected ? "previz" : "harness");
						}
					}
				}
			}
		});
		test("a flat graphic card with text only (nothing detected, or one weak object) stays harness", () => {
			for (const e of [
				ev(),
				ev({ objects: 1, object_conf: 0.4, kinds: ["clock"] }),
			]) {
				const d = decideMethod(shot(1, "cg_3d", doubt), undefined, e);
				expect(d).toMatchObject({ method: "harness", decided_by: "evidence" });
				expect(d.reason).toContain("objects");
			}
		});
		test("without the transcode caveat, a 판독, or a scan, the kind rule applies as before", () => {
			const e = ev({ person: "closeup", person_conf: 0.99 });
			expect(
				decideMethod(shot(1, "cg_3d", { origin: "rendered" }), undefined, e)
					.method,
			).toBe("harness");
			expect(
				decideMethod(
					shot(1, "cg_3d", { ...doubt, decided_by: "fused_agent" }),
					undefined,
					e,
				),
			).toMatchObject({ method: "harness", decided_by: "review" });
			expect(decideMethod(shot(1, "cg_3d", doubt)).reason).toContain(
				"no detector reading",
			);
		});
		test("the method file still wins over the evidence", () => {
			const d = decideMethod(
				shot(1, "cg_3d", doubt),
				{ cuts: { shot_001: { method: "harness", reason: "graphic" } } },
				ev({ person: "closeup", person_conf: 0.99 }),
			);
			expect(d).toMatchObject({ method: "harness", decided_by: "method-file" });
		});
		test("needsEvidence names only the doubted, unreviewed, unoverridden cuts", () => {
			expect(needsEvidence(shot(1, "cg_3d", doubt))).toBe(true);
			expect(needsEvidence(shot(1, "cg_3d", { origin: "rendered" }))).toBe(
				false,
			);
			expect(needsEvidence(shot(1, "live_action", doubt))).toBe(false);
			expect(
				needsEvidence(shot(1, "cg_3d", doubt), {
					cuts: { "1": { method: "harness" } },
				}),
			).toBe(false);
		});
	});
	test("an unknown kind is treated as footage", () => {
		const d = decideMethod(shot(1, null));
		expect(d.method).toBe("previz");
		expect(d.decided_by).toBe("default");
	});
	test("a 판독 (agent or person) is recorded as the decider", () => {
		expect(
			decideMethod(shot(1, "live_action", { decided_by: "fused_agent" }))
				.decided_by,
		).toBe("review");
	});
	test("the method file wins, by shot id or by index, and keeps its reason", () => {
		const methods = {
			decided_by: "agent 판독",
			cuts: {
				shot_002: { method: "previz" as const, reason: "filmed desk" },
				"3": { method: "previz" as const },
			},
		};
		const a = decideMethod(shot(2, "screen_capture"), methods);
		expect(a).toMatchObject({ method: "previz", decided_by: "method-file" });
		expect(a.reason).toContain("filmed desk");
		expect(decideMethod(shot(3, "cg_3d"), methods).method).toBe("previz");
		expect(decideMethod(shot(1, "live_action"), methods).decided_by).toBe(
			"default",
		);
	});
});

/**
 * One cut the way rea-video's breakdown holds it after an agent's review: `base` has the answer mixed in already, so
 * it may stay the tools' kind, and only `review` and `deterministic` tell the two apart. Numbers are made up.
 */
function reviewed(
	answer: { [kind: string]: number } | undefined,
	more: {
		tools?: { [kind: string]: number };
		label?: string;
		[key: string]: unknown;
	} = {},
): RecordShot {
	const {
		tools = { code_render: 0.79 },
		label = "code_render",
		...rest
	} = more;
	const { shots } = buildAnalysisRecord({
		breakdown: {
			source: { duration: 1 },
			shots: [
				{
					start: 0,
					end: 1,
					base: { label, confidence: 0.6, decided_by: "fused_agent" },
					deterministic: { probs: tools },
					...(answer ? { review: { raw_probs: answer } } : {}),
					...rest,
				},
			],
		},
	});
	return shots[0] as RecordShot;
}

describe("cut method from the 판독 answer, not the merged kind (#2570)", () => {
	const planned = (s: RecordShot) =>
		planRemake({
			record: {
				source: { duration_us: 1_000_000 },
				shots: [s],
				captions: [],
				sfx: [],
			} as unknown as AnalysisRecord,
			bgm: null,
			sfx: null,
			canvas: CANVAS,
			writable: ALL,
		}).cuts[0];

	test("a clear answer replaces the tools' kind, and the reason keeps what the tools alone read", () => {
		const cut = planned(reviewed({ screen_capture: 0.75, code_render: 0.25 }));
		expect(cut).toMatchObject({
			kind: "screen_capture",
			method: "harness",
			decided_by: "review",
		});
		expect(cut?.reason).toContain("screen_capture");
		expect(cut?.reason).toContain("the tools alone: code_render 0.79");
	});
	test("the answer moves the method both ways", () => {
		expect(
			planned(reviewed({ live_action: 0.75, code_render: 0.25 })),
		).toMatchObject({
			kind: "live_action",
			method: "previz",
			decided_by: "review",
		});
		expect(
			planned(
				reviewed(
					{ screen_capture: 0.75, live_action: 0.25 },
					{ tools: { live_action: 0.79 }, label: "live_action" },
				),
			),
		).toMatchObject({
			kind: "screen_capture",
			method: "harness",
			decided_by: "review",
		});
	});
	test("an answer that differs and is not clear leaves the kind, and the reason says it is not settled", () => {
		const cut = planned(reviewed({ live_action: 0.55, code_render: 0.45 }));
		expect(cut).toMatchObject({
			kind: "code_render",
			method: "harness",
			decided_by: "default",
		});
		expect(cut?.reason).toContain("not settled");
		expect(cut?.reason).toContain("live_action 0.55");
		expect(cut?.reason).toContain("code_render 0.79");
	});
	test("an answer about AI that the tools do not confirm is not settled either way", () => {
		const saidAi = planned(reviewed({ ai_video: 0.9, code_render: 0.1 }));
		expect(saidAi).toMatchObject({
			kind: "code_render",
			method: "harness",
			decided_by: "default",
		});
		expect(saidAi?.reason).toContain("not settled");
		const saidNotAi = planned(
			reviewed(
				{ code_render: 0.9, ai_video: 0.1 },
				{ tools: { ai_video: 0.9 }, label: "ai_video" },
			),
		);
		expect(saidNotAi).toMatchObject({
			kind: "ai_video",
			method: "previz",
			decided_by: "default",
		});
		expect(saidNotAi?.reason).toContain("not settled");
	});
	test("a survey look alone is not a 판독, and a person's correction is one", () => {
		const survey = decideMethod(
			reviewed(undefined, {
				survey_look: { label_probs: { code_render: 1 } },
			}),
		);
		expect(survey.decided_by).toBe("default");
		const person = decideMethod(
			reviewed(
				{ screen_capture: 0.75, code_render: 0.25 },
				{
					label: "live_action",
					base: { label: "live_action", confidence: 1, decided_by: "user" },
				},
			),
		);
		expect(person).toMatchObject({ method: "previz", decided_by: "review" });
	});
	test("an agent's answer beside an image model's is a 판독 too", () => {
		const both = reviewed(
			{ screen_capture: 0.75, code_render: 0.25 },
			{
				base: { label: "code_render", confidence: 0.6, decided_by: "fused" },
				vlm: { label_probs: { code_render: 1 } },
			},
		);
		expect(decideMethod(both).decided_by).toBe("review");
	});
	test("the detector reads a doubted cg_3d cut unless a 판독 settled it", () => {
		const doubt = {
			tools: { cg_3d: 0.7 },
			label: "cg_3d",
			base: {
				label: "cg_3d",
				confidence: 0.6,
				decided_by: "fused_agent",
				evidence: ["the transcode erased the sensor noise"],
			},
		};
		expect(
			needsEvidence(reviewed({ cg_3d: 0.8, live_action: 0.2 }, doubt)),
		).toBe(false);
		expect(
			needsEvidence(reviewed({ live_action: 0.55, cg_3d: 0.45 }, doubt)),
		).toBe(true);
		expect(
			needsEvidence(
				reviewed(undefined, {
					...doubt,
					survey_look: { label_probs: { cg_3d: 1 } },
				}),
			),
		).toBe(true);
	});
});

describe("caption -> text 조각", () => {
	test("times land on the frame grid CapCut keeps (frame-grid.ts), within half a frame", () => {
		expect(snapToFrameGrid(1_010_000, FPS)).toBe(1_000_000);
		expect(snapToFrameGrid(1_020_000, FPS)).toBe(1_033_333);
		expect(snapToFrameGrid(2 * (1e6 / 30), FPS)).toBe(66_666);
		const t = planTexts(
			[caption()],
			{ canvas: CANVAS, writable: ALL },
			3_000_000,
		).texts[0];
		expect(t?.at_us).toBe(1_000_000);
		expect((t?.at_us ?? 0) + (t?.duration_us ?? 0)).toBe(2_600_000);
		expect(Math.abs((t?.at_us ?? 0) - 1_010_000)).toBeLessThanOrEqual(
			1_000_000 / 30 / 2,
		);
	});
	test("the box centre becomes the core position (-1..1, y down)", () => {
		expect(boxCentre({ x: 0.2, y: 0.5, w: 0.4, h: 0.06 })).toEqual({
			x: -0.2,
			y: 0.06,
		});
		const t = planTexts([caption()], { canvas: CANVAS, writable: ALL }, 3e6)
			.texts[0];
		expect(t).toMatchObject({ x: -0.2, y: 0.06, color: "#F6F0F0" });
		expect(t?.text).toBe("you can ask\nthe flowers");
	});
	test("the line height becomes CapCut size units through TEXT_RULES", () => {
		const s = sizeUnits(0.03, CANVAS);
		const em = (0.03 * 1920) / TEXT_RULES.naturalLineHeight;
		expect(s).toBeCloseTo(em / (1080 * TEXT_RULES.emPerSizePerWidth), 1);
	});
	test("an outline: centred core width is twice rea-video's outer share", () => {
		const t = planTexts(
			[
				caption({
					style: {
						...caption().style,
						stroke: "#464241",
						stroke_ratio: 0.05,
					},
				}),
			],
			{ canvas: CANVAS, writable: ALL },
			3e6,
		).texts[0];
		expect(t?.stroke).toEqual({
			color: "#464241",
			width_px: REMAKE_RULES.stroke_centred_factor * 0.05 * 0.03 * 1920,
		});
	});
	test("fade, type-on, slide and pop in-animations are set when the writer can make them", () => {
		const r = planTexts(
			[
				caption(),
				// three texts: one place and time would be one text (text-groups.ts)
				caption({
					id: "text_002",
					anim_in: { kind: "type-on", raw: "reveal" },
					bbox: { x: 0.2, y: 0.3, w: 0.4, h: 0.06 },
				}),
				caption({
					id: "text_003",
					anim_in: { kind: "cut", raw: "cut" },
					bbox: { x: 0.2, y: 0.7, w: 0.4, h: 0.06 },
				}),
			],
			{ canvas: CANVAS, writable: ALL },
			3e6,
		);
		expect(r.texts[0]?.animation_in).toEqual({
			preset: "fade_linear",
			kind: "fade",
			duration_us: 500_000,
		});
		expect(r.texts[1]?.animation_in?.preset).toBe("type_on");
		expect(r.texts[2]?.animation_in).toBeNull();
		expect(r.skipped).toEqual([]);
		// the writer cannot make type-on: reported, not substituted
		const r2 = planTexts(
			[
				caption({
					id: "text_002",
					anim_in: { kind: "type-on", raw: "reveal" },
				}),
			],
			{
				canvas: CANVAS,
				writable: { in: new Set(["fade_linear"]), out: new Set() },
			},
			3e6,
		);
		expect(r2.texts[0]?.animation_in).toBeNull();
		expect(r2.skipped[0]?.reason).toContain("type-on");
	});
	test("a preset the CapCut cache cannot make is reported, not substituted", () => {
		const r = planTexts(
			[caption()],
			{ canvas: CANVAS, writable: { in: new Set(), out: new Set() } },
			3e6,
		);
		expect(r.texts[0]?.animation_in).toBeNull();
		expect(r.skipped[0]?.reason).toContain("CapCut cache");
	});
	test("an animation takes at most half of a short text", () => {
		const t = planTexts(
			[caption({ start_us: 0, end_us: 400_000 })],
			{ canvas: CANVAS, writable: ALL },
			3e6,
		).texts[0];
		expect(t?.animation_in?.duration_us).toBe(200_000);
	});
});

function bgmRecord(
	over: Partial<NonNullable<BgmRecord["segment"]>> = {},
): BgmRecord {
	return {
		schema: "fishcut.bgm-record",
		reference_id: "asset_1",
		song: {
			title: "Song",
			artist: "Artist",
			status: "identified",
			evidence: [],
		},
		audio: {
			asset_id: "a",
			path: "/p/song.m4a",
			sha256: "ab",
			bytes: 1,
			duration_us: 200_000_000,
			source_url: "https://example.org/x",
			source_title: "x",
			source_channel: null,
			picked_by: [],
			skipped: [],
			downloaded_with: "yt-dlp",
		},
		segment: {
			status: "confirmed",
			method: "chroma-xcorr",
			confidence: 0.9,
			score: 0.8,
			margin: 0.2,
			speed: 1.1,
			speed_mode: "resample",
			pitch_shift_semitones: 1.65,
			matched_with: "music-stem",
			reference_start_us: 1_000_000,
			reference_end_us: 9_000_000,
			original_start_us: 30_000_000,
			original_end_us: 38_800_000,
			original_duration_us: 8_800_000,
			runner_up: null,
			candidates: [],
			...over,
		},
		usage: {
			basis: "x",
			gain_db: -6,
			fade_in_us: 100_000,
			fade_out_us: 300_000,
			ducking: [{ start_us: 2e6, end_us: 3e6, delta_db: -4 }],
			curve: [],
		},
		trail: [],
	};
}

describe("BGM placement", () => {
	test("original time = original start + (t - reference start) x speed", () => {
		const r = planBgm(bgmRecord(), undefined, 20_000_000, FPS);
		expect(r.bgm[0]).toMatchObject({
			at_us: 1_000_000,
			source: { in_us: 30_000_000, out_us: 38_800_000 },
			speed: 1.1,
			pitch_follows: true,
			fade_in_us: 100_000,
			fade_out_us: 300_000,
		});
		expect(r.bgm[0]?.volume).toBeCloseTo(0.501, 3);
		// the timeline length is the source range / speed = the reference stretch
		const b = r.bgm[0] as NonNullable<(typeof r.bgm)[0]>;
		expect((b.source.out_us - b.source.in_us) / b.speed).toBeCloseTo(
			8_000_000,
			-1,
		);
		expect(r.skipped.map((s) => s.what)).toEqual(["ducking"]);
	});
	test("a stretch past the timeline end is cut at the end", () => {
		const r = planBgm(bgmRecord(), undefined, 5_000_000, FPS);
		expect(r.bgm[0]?.source.out_us).toBe(30_000_000 + 4_000_000 * 1.1);
	});
	// The rule is no fade-out at the end of the video (.agents/skills/fishcut/references/audio-mix.md). The recorded fade-out
	// sits at the end of the song's stretch: it is carried over when that stretch ends inside the video and dropped
	// when the stretch reaches the video's end.
	test("a stretch that ends inside the video keeps the recorded fade-out", () => {
		const r = planBgm(bgmRecord(), undefined, 20_000_000, FPS);
		expect(r.bgm[0]?.fade_in_us).toBe(100_000);
		expect(r.bgm[0]?.fade_out_us).toBe(300_000);
	});
	test("a stretch that reaches the end of the video drops the recorded fade-out and keeps the fade-in", () => {
		const r = planBgm(bgmRecord(), undefined, 9_000_000, FPS);
		expect(r.bgm[0]?.fade_in_us).toBe(100_000);
		expect(r.bgm[0]?.fade_out_us).toBe(0);
	});
	test("a stretch cut at the end of a shorter video has no fade-out either", () => {
		const r = planBgm(bgmRecord(), undefined, 5_000_000, FPS);
		expect(r.bgm[0]?.fade_out_us).toBe(0);
	});
	test("ending less than a frame before the video's end counts as reaching it; a frame or more before does not", () => {
		const frame = 1_000_000 / 30;
		const near = planBgm(bgmRecord(), undefined, 9_000_000 + 0.9 * frame, FPS);
		expect(near.bgm[0]?.fade_out_us).toBe(0);
		const apart = planBgm(bgmRecord(), undefined, 9_000_000 + 1.1 * frame, FPS);
		expect(apart.bgm[0]?.fade_out_us).toBe(300_000);
	});
	test("a song that is only a candidate is placed and said", () => {
		const rec = bgmRecord();
		const r = planBgm(
			{ ...rec, song: { ...rec.song, status: "candidate" } },
			undefined,
			2e7,
			FPS,
		);
		expect(r.bgm[0]?.song_status).toBe("candidate");
		expect(r.notes[0]).toContain("not identified");
	});
	test("an unconfirmed placement (a cover) is placed and said", () => {
		const r = planBgm(
			bgmRecord({ status: "unconfirmed" }),
			undefined,
			2e7,
			FPS,
		);
		expect(r.bgm).toHaveLength(1);
		expect(r.notes[0]).toContain("unconfirmed");
	});
	test("no record: nothing placed, the reason kept", () => {
		const r = planBgm(null, "job reference.bgm failed: offline", 2e7, FPS);
		expect(r.bgm).toEqual([]);
		expect(r.skipped[0]?.reason).toContain("offline");
	});
});

/** CapCut 9.8.0 saved the R1 remake draft (research capcut-open/r1): these are its before/after values at 30 fps. */
const CAPCUT_SAVE: readonly [number, number, number, number][] = [
	// [written start us, saved start us, written length us, saved length us]
	[70_000, 100_000, 145_011, 133_333],
	[27_074_000, 27_100_000, 2_047_007, 2_033_333],
	[30_778_000, 30_800_000, 682_993, 666_666],
	[39_938_000, 39_966_667, 2_000_000, 2_000_000],
];

describe("audio frame grid (CapCut save rule)", () => {
	// dae2c7d22 (#1531): when a BGM clip is shortened, floor its timeline length before converting back to source time.
	test("fractional last frames are dropped consistently at different playback speeds", () => {
		for (const speed of [0.75, 1, 1.1, 1.5]) {
			for (const frames of [1, 5, 31, 67, 128]) {
				for (const fraction of [0.1, 0.5, 0.9]) {
					const referenceEnd =
						1_000_000 + Math.floor(((frames + fraction) * 1e6) / 30);
					const clip = planBgm(
						bgmRecord({ speed, reference_end_us: referenceEnd }),
						undefined,
						20_000_000,
						FPS,
					).bgm[0];
					expect(
						clip?.source,
						JSON.stringify({ speed, frames, fraction }),
					).toEqual({
						in_us: 30_000_000,
						out_us:
							30_000_000 + Math.round(Math.floor((frames * 1e6) / 30) * speed),
					});
				}
			}
		}
	});
	// dae2c7d22 (#1531), 62f4240e5 (#1567): sounds start on the next frame; visible text takes its nearest frame.
	test("generated subframe offsets put sounds and captions on their respective integer-microsecond boundaries", () => {
		for (const fps of [
			{ num: 24, den: 1 },
			{ num: 30, den: 1 },
			{ num: 30000, den: 1001 },
		]) {
			const micros = (frame: number) =>
				Math.floor((frame * 1_000_000 * fps.den) / fps.num);
			for (const index of [0, 1, 4, 11, 17, 109, 127]) {
				for (const offset of [0.1, 0.45, 0.6, 0.95]) {
					const at = micros(index + offset);
					const e = sfxEvent({ at_us: at });
					const sfx = planSfx(
						record({ sfx: [e] }),
						report([match(0, e, true)]),
						undefined,
						fps,
					);
					expect(
						sfx.sfx.map((s) => s.at_us),
						JSON.stringify({ fps, index, offset }),
					).toEqual([micros(index + 1)]);
					const text = planTexts(
						[caption({ start_us: at, end_us: at + 1_000_000 })],
						{ canvas: { ...CANVAS, fps }, writable: ALL },
						at + 2_000_000,
					).texts[0];
					expect(text?.at_us, JSON.stringify({ fps, index, offset })).toBe(
						micros(index + Math.round(offset)),
					);
				}
			}
		}
	});
	test("start: the next frame boundary (ceil), as CapCut saves it", () => {
		for (const [at, saved] of CAPCUT_SAVE)
			expect(ceilToFrameGrid(at, FPS)).toBeCloseTo(saved, -1);
		// nearest would be 66_667 for the first point; CapCut moved it up
		expect(ceilToFrameGrid(70_000, FPS)).toBe(100_000);
	});
	test("length: whole frames cut down (floor)", () => {
		for (const [, , len, saved] of CAPCUT_SAVE)
			expect(floorToFrameGrid(len, FPS)).toBeCloseTo(saved, -1);
	});
	test("a time already on a frame boundary does not move", () => {
		expect(ceilToFrameGrid(500_000, FPS)).toBe(500_000);
		expect(ceilToFrameGrid(1_000_000, FPS)).toBe(1_000_000);
		expect(floorToFrameGrid(2_000_000, FPS)).toBe(2_000_000);
		expect(floorToFrameGrid(8_800_000 / 1.1, FPS)).toBe(8_000_000);
	});
	test("saving again changes nothing (idempotent)", () => {
		for (const [at, , len] of CAPCUT_SAVE) {
			const a = ceilToFrameGrid(at, FPS);
			expect(ceilToFrameGrid(a, FPS)).toBe(a);
			const d = floorToFrameGrid(len, FPS);
			expect(floorToFrameGrid(d, FPS)).toBe(d);
		}
	});
	test("planned SFX starts and BGM length are whole frames", () => {
		const events = CAPCUT_SAVE.map(([at]) => sfxEvent({ at_us: at }));
		const r = planSfx(
			record({ sfx: events }),
			report(events.map((e, i) => match(i, e, true))),
			undefined,
			FPS,
		);
		expect(r.sfx).toHaveLength(4);
		const f = 1e6 / 30;
		for (const s of r.sfx) {
			expect(Math.abs(s.at_us / f - Math.round(s.at_us / f))).toBeLessThan(
				1e-4,
			);
			expect(s.at_us).toBe(ceilToFrameGrid(s.at_us, FPS));
		}
		const b = planBgm(bgmRecord(), undefined, 20_000_000, FPS).bgm[0];
		const len =
			((b?.source.out_us ?? 0) - (b?.source.in_us ?? 0)) / (b?.speed ?? 1);
		expect(floorToFrameGrid(len, FPS)).toBeCloseTo(len, -1);
		expect(b?.at_us).toBe(snapToFrameGrid(b?.at_us ?? 0, FPS));
	});
});

describe("효과음 placement rule", () => {
	const heard = sfxEvent();
	const strong = sfxEvent({
		at_us: 900_000,
		source: "deterministic_anchored",
		strength: 3.2,
		level_db: null,
	});
	const weak = sfxEvent({
		at_us: 1_500_000,
		source: "deterministic_anchored",
		strength: 1.2,
	});
	const lost = sfxEvent({ at_us: 2_000_000 });
	const rec = record({ sfx: [heard, strong, weak, lost] });
	test("heard and anchored-with-a-transient are placed at the analysed start", () => {
		const r = planSfx(
			rec,
			report([
				match(0, heard, true),
				match(1, strong, true),
				match(2, weak, true),
				match(3, lost, false),
			]),
			undefined,
			FPS,
		);
		// the analysed start 0.5 s is frame 15 exactly; 0.9 s is frame 27 exactly
		expect(r.sfx.map((s) => [s.event, s.at_us, s.evidence])).toEqual([
			[0, 500_000, "heard"],
			[1, 900_000, "anchored"],
		]);
		expect(r.sfx[0]?.name).toBe("sfx-001-pop-pop_1.wav");
		expect(r.skipped.map((s) => [s.id, s.reason.slice(0, 20)])).toEqual([
			["sfx-3", "anchored event witho"],
			["sfx-4", "no sound found in an"],
		]);
	});
	test("no report: every event is skipped with the reason", () => {
		const r = planSfx(rec, null, "CLAP is not installed", FPS);
		expect(r.sfx).toEqual([]);
		expect(r.skipped).toHaveLength(4);
		expect(r.skipped[0]?.reason).toContain("CLAP");
	});
});

describe("whole plan", () => {
	test("cuts, texts, sounds and notes", () => {
		const p = planRemake({
			record: record(),
			bgm: null,
			sfx: null,
			canvas: CANVAS,
			writable: ALL,
		});
		expect(p.duration_us).toBe(3_000_000);
		expect(p.cuts.map((c) => c.method)).toEqual([
			"previz",
			"harness",
			"harness",
		]);
		expect(p.texts).toHaveLength(1);
		expect(p.notes.join(" ")).toContain("weight");
	});
});

describe("shotEvidence", () => {
	test("reads a desk frame like previz does: person, hands, objects with confidences", () => {
		const e = shotEvidence(
			{
				model: "rtdetr",
				boxes: [
					{ label: "person", conf: 0.93, box: [0.1, 0.05, 0.9, 0.95] },
					{ label: "laptop", conf: 0.81, box: [0.2, 0.5, 0.7, 0.8] },
					{ label: "cup", conf: 0.6, box: [0.75, 0.6, 0.85, 0.75] },
				],
			},
			9 / 16,
		);
		expect(e.person).not.toBe("none");
		expect(e.person_conf).toBe(0.93);
		expect(e.objects).toBeGreaterThanOrEqual(2);
		expect(e.object_conf).toBe(0.81);
		expect(e.detector).toBe("rtdetr");
	});
	test("an empty frame gives nothing", () => {
		const e = shotEvidence({ boxes: [] }, 9 / 16);
		expect(e).toMatchObject({ person: "none", hands: 0, objects: 0 });
	});
});
