// 재현 초안 (glossary): the plan of a remake draft built from one reference's analysis. Pure: the 분석 기록
// (analysis-record.ts), the 원곡 record (bgm-types.ts), the 효과음 맞춤 report (sfx-match.ts) and a method file go in,
// plain placements come out: one 컷 per analysed shot with its visual method, one text per text the reference shows
// (text-groups.ts joins the OCR readings of one block and drops noise) with its look and in-animation, the BGM 조각 and the 효과음 조각 with their times, and every item that is not placed with the
// reason. The CLI turns the plan into core commands (one undo entry) and the CapCut draft (`capcut write`). No file,
// process or document here, so the rules are tested on plain numbers.
import {
	ceilToFrameGrid,
	floorToFrameGrid,
	snapToFrameGrid,
} from "../capcut/frame-grid.ts";
import { TEXT_RULES } from "../capcut/text.ts";
import { ANIMATION_DEFAULT_US } from "../kinds/segment-animation.ts";
import type {
	AnalysisRecord,
	CaptionAnimationKind,
	RecordCaption,
	RecordShot,
} from "../providers/reference/analysis-record.ts";
import type { BgmRecord } from "../providers/reference/bgm-types.ts";
import {
	type CutReading,
	guessOf,
	isCutAnswered,
	readCut,
} from "../providers/reference/cut-reading.ts";
import type { SfxMatchReport } from "../providers/reference/sfx-match.ts";
import { evidenceText, type ShotEvidence } from "./evidence.ts";
import { groupCaptions, type TextGroupRules } from "./text-groups.ts";

export const REMAKE_SUMMARY_SCHEMA = "fishcut.remake-summary";
export const REMAKE_METHODS_SCHEMA = "fishcut.remake-methods";

/** How a 컷 of the remake is made: CozyClay previz (live action, AI video) or the Fishcut harness (free to make). */
export type CutMethod = "previz" | "harness";

export const REMAKE_RULES = {
	/**
	 * rea-video production kinds (rea_video/classify.py LABELS) whose picture is filmed or generated footage: a remake
	 * cannot make it for free, so it is previz (decided 2026-11-18).
	 */
	previz_kinds: [
		"live_action",
		"ai_video",
		"film_footage",
		"avatar",
		"stop_motion",
	],
	/**
	 * Kinds that are previz only when rea-video says the picture's origin is real footage: on R2 a transcode erased the
	 * noise evidence and live action came out as `cg_3d` (goal row 6 notes), so the label alone is not trusted.
	 */
	previz_when_real: ["cg_3d"],
	/**
	 * A `previz_when_real` cut whose origin is not `real` is still previz when rea-video's own verdict says the transcode
	 * erased the noise evidence (`production.noise_erased`) and the detector (evidence.ts) finds footage in the first
	 * frame: any tall person or hand (the reading already drops detections under previz-rules `desk.min_conf`), or at
	 * least `min_objects` object(s) of which the strongest reaches `min_object_conf`. Only a frame with nothing (text, flat
	 * graphic card, or one faint object) stays harness. Measured on R2 (row 17): its 20 `cg_3d`/`rendered` cuts are desks,
	 * hands and people; the rule has no negative among them, so the harness side is covered by unit tests only.
	 */
	live_action: {
		min_objects: 1,
		min_object_conf: 0.5,
	},
	/**
	 * An `anchored` 효과음 event is placed only when rea-video's transient in the mix rose at least this far over its
	 * surroundings. 1.6 is rea-video's own floor (rea_video/packaging.py `anchored_sfx`: `strength < 1.6` is dropped, and
	 * the frame must be within 30 dB of the mix's loudest), so an event that reaches it was heard in the mix, not only
	 * seen on screen.
	 */
	anchored_min_strength: 1.6,
	/** Caption animation kind -> core preset per slot. `cut` is no animation (the text appears at once). */
	caption_animation: {
		in: {
			fade: "fade_linear",
			pop: "pop",
			slide: "rise",
			"type-on": "type_on",
		},
		out: { fade: "fade_linear", pop: null, slide: null, "type-on": null },
	} as const satisfies {
		readonly [slot in "in" | "out"]: {
			readonly [kind in Exclude<CaptionAnimationKind, "cut" | "other">]:
				| string
				| null;
		};
	},
	/** BGM ducking smaller than this (dB) is not reported: nobody hears it. */
	ducking_min_db: 1,
	/** An animation takes at most this share of its text's time on screen. */
	animation_max_share: 0.5,
	/** A sound effect longer than this is cut (sfx-match.ts takes no longer candidate either). */
	sfx_max_us: 12_000_000,
	/**
	 * rea-video's `stroke_ratio` is the outline's outer thickness as a share of the line height; the core strokes
	 * centred on the glyph edge (capcut/text.ts TEXT_RULES.strokeEmPerUnit), so its width is twice that.
	 */
	stroke_centred_factor: 2,
	/** Outline share of the line height when rea-video saw an outline colour but no width. */
	default_stroke_ratio: 0.06,
	/** CapCut's text size range the `text add` command takes. */
	size_min: 1,
	size_max: 200,
	/**
	 * Which OCR readings become texts and which readings are one text (text-groups.ts, #1488). Measured on R1 (34
	 * readings of 15 lyric blocks) and R2 (269 readings: 13 overlay texts, the rest print in the footage); the nearest
	 * kept and dropped value of each rule on the two references is pinned in text-groups.test.ts.
	 */
	text: {
		min_chars: 3,
		// R2 overlays from 40% ("4:58pm"); dropped up to 22% (":TI/3.85 01.51", a desk clock)
		min_letter_share: 0.3,
		// R1 and R2 texts are read at 0.975 or more; R2 misreadings up to 0.897
		min_confidence: 0.9,
		// one reading at rea-video's dense step (0.1 s)
		flicker_max_us: 100_000,
		// R2 overlays up to 4.0 degrees ("5:38pm"); print in the footage from 4.8 ("STAN" on a tumbler)
		max_angle: 4.5,
		edge: 0.005,
		min_time_overlap: 0.5,
		max_gap_us: 300_000,
		min_x_overlap: 0.3,
		max_row_gap: 1,
		fill_tolerance: 32,
	} satisfies TextGroupRules,
} as const;

/** One cut's method from a method file (or 판독): by shot id (`shot_003`) or 1-based index. */
export interface MethodOverride {
	readonly method: CutMethod;
	readonly reason?: string;
}

export interface MethodFile {
	readonly schema?: typeof REMAKE_METHODS_SCHEMA;
	/** Who decided (a person's or agent's name), recorded with each override. */
	readonly decided_by?: string;
	readonly cuts: { readonly [shotOrIndex: string]: MethodOverride };
}

export interface CutDecision {
	readonly method: CutMethod;
	readonly reason: string;
	readonly decided_by: "method-file" | "review" | "evidence" | "default";
}

const oneOf = (list: readonly string[], value: string | null): boolean =>
	value !== null && list.includes(value);

const overrideOf = (shot: RecordShot, methods: MethodFile | undefined) =>
	methods?.cuts[shot.id] ?? methods?.cuts[String(shot.index)];

/** A 판독 settled what the cut is: an agent or a person answered it and the reading is not left open. */
const reviewSettled = (shot: RecordShot, reading: CutReading) =>
	isCutAnswered(shot) && reading.open === undefined;

const LOOKERS = {
	review: "the agent",
	vlm: "the image model",
	survey: "a survey look",
} as const;

const readingText = (said: { kind: string; probability: number }) =>
	`${said.kind} ${said.probability.toFixed(2)}`;

/** The kind as `readCut` reads it, from whom, and what stands against it. */
function kindText(shot: RecordShot, reading: CutReading): string {
	const { kind: merged, origin, look, tools } = shot.production;
	const { kind, decided_by, instead } = reading;
	const parts = [
		kind === merged || instead
			? `${instead ? "kind" : "production.kind"} ${kind ?? "unknown"}`
			: `kind ${kind}, production.kind ${merged ?? "unknown"}`,
		origin ? `origin ${origin}` : "",
		decided_by ? `decided by ${decided_by}` : "",
		instead?.kind && instead.confidence !== null
			? `the tools alone: ${readingText({ kind: instead.kind, probability: instead.confidence })}`
			: "",
	];
	if (guessOf(shot) === "unsettled") {
		const against = [
			look ? `${LOOKERS[look.from]} said ${readingText(look)}` : "",
			tools ? `the tools alone ${readingText(tools)}` : "",
		].filter(Boolean);
		parts.push(
			`${reading.open === "generated" ? "whether AI made it is not settled" : "kind not settled"}${against.length ? ` (${against.join(", ")})` : ""}`,
		);
	}
	return parts.filter(Boolean).join(", ");
}

/** Whether `decideMethod` reads the detector's evidence for this cut (so a caller scans only these). */
export function needsEvidence(shot: RecordShot, methods?: MethodFile): boolean {
	if (overrideOf(shot, methods)) return false;
	const p = shot.production;
	const reading = readCut(shot);
	return (
		oneOf(REMAKE_RULES.previz_when_real, reading.kind) &&
		p.origin !== "real" &&
		p.noise_erased === true &&
		!reviewSettled(shot, reading)
	);
}

/** The evidence's verdict by `REMAKE_RULES.live_action`: why it is footage, or null. */
function footageSign(e: ShotEvidence): string | null {
	const r = REMAKE_RULES.live_action;
	if (e.person !== "none") return `a person (${e.person}) was detected`;
	if (e.hands > 0) return "a hand was detected";
	if (e.objects >= r.min_objects && (e.object_conf ?? 0) >= r.min_object_conf)
		return `${e.objects} objects were detected`;
	return null;
}

/**
 * A 컷's method: the method file first, then the default by the kind `readCut` reads, which is a 판독 answer's where
 * that settles it. A kind left open keeps its method (both are free) and the reason says it is not settled.
 */
export function decideMethod(
	shot: RecordShot,
	methods?: MethodFile,
	evidence?: ShotEvidence | null,
): CutDecision {
	const o = overrideOf(shot, methods);
	if (o)
		return {
			method: o.method,
			reason: `method file${methods?.decided_by ? ` (${methods.decided_by})` : ""}: ${o.reason ?? o.method}`,
			decided_by: "method-file",
		};
	const p = shot.production;
	const reading = readCut(shot);
	const { kind } = reading;
	const by = reviewSettled(shot, reading) ? "review" : "default";
	const decide = (
		method: CutMethod,
		why: string,
		decided_by: CutDecision["decided_by"] = by,
	): CutDecision => ({ method, reason: `${said}${why}`, decided_by });
	const said = kindText(shot, reading);
	if (oneOf(REMAKE_RULES.previz_kinds, kind))
		return decide("previz", ": filmed or generated footage");
	if (oneOf(REMAKE_RULES.previz_when_real, kind)) {
		if (needsEvidence(shot) && evidence) {
			const sign = footageSign(evidence);
			const why = `, rea-video says the transcode erased the noise evidence; ${evidenceText(evidence)}`;
			return sign
				? decide("previz", `${why}: ${sign}, so the cut is footage`, "evidence")
				: decide(
						"harness",
						`${why}: no person, hand or confident object, so a text or graphic card`,
						"evidence",
					);
		}
		return p.origin === "real"
			? decide("previz", ": real footage")
			: decide(
					"harness",
					`: rendered picture (a 판독 or method file can say it is footage)${p.noise_erased ? "; rea-video says the transcode erased the noise evidence and no detector reading was given" : ""}`,
				);
	}
	return kind === null
		? decide("previz", ": unknown kind, treated as footage", "default")
		: decide("harness", ": free to make (text, graphic, screen, still)");
}

export interface PlannedCut extends CutDecision {
	/** 1-based, the analysis's cut number. */
	readonly index: number;
	readonly shot_id: string;
	readonly start_us: number;
	readonly end_us: number;
	readonly kind: string | null;
	/** The detector reading the decision used, null when it read none. */
	readonly evidence: ShotEvidence | null;
}

export interface PlannedAnimation {
	readonly preset: string;
	readonly duration_us: number;
	/** The analysis's word (`fade`, ...). */
	readonly kind: string;
}

export interface PlannedText {
	/** The first OCR reading of the text (it seeds the 조각 id). */
	readonly caption_id: string;
	/** Every OCR reading the text holds (text-groups.ts), by start. */
	readonly caption_ids: readonly string[];
	/** Rows joined with a line break (rea-video writes `/` between rows). */
	readonly text: string;
	readonly at_us: number;
	readonly duration_us: number;
	/** Core position of the text box centre, -1..1, y down. */
	readonly x: number;
	readonly y: number;
	/** CapCut size units (`font_size`). */
	readonly size: number;
	/** `#RRGGBB`. */
	readonly color: string;
	readonly stroke: { readonly color: string; readonly width_px: number } | null;
	readonly animation_in: PlannedAnimation | null;
	readonly animation_out: PlannedAnimation | null;
	/** rea-video's glyph weight (not applied: see `notes`). */
	readonly weight: number | null;
}

export interface PlannedBgm {
	readonly file: string;
	readonly name: string;
	readonly at_us: number;
	/** Part of the original song that plays (its own clock). */
	readonly source: { readonly in_us: number; readonly out_us: number };
	readonly speed: number;
	/** True: the pitch follows the speed (rea `resample`); false: CapCut keeps the pitch (rea `tempo`). */
	readonly pitch_follows: boolean;
	/** Linear gain, 1 = the original's level. */
	readonly volume: number;
	readonly fade_in_us: number;
	/** The recorded fade-out, or 0 when the song's stretch reaches the end of the video (see `planBgm`). */
	readonly fade_out_us: number;
	readonly status: "confirmed" | "candidate" | "unconfirmed";
	/** Whether the song itself is known (`identified`) or only a guess (`candidate`, `unidentified`). */
	readonly song_status: "identified" | "candidate" | "unidentified";
	readonly sha256: string | null;
	readonly title: string;
	readonly artist: string;
	readonly source_url: string | null;
	readonly confidence: number;
}

export interface PlannedSfx {
	/** Index in the 분석 기록's `sfx` list. */
	readonly event: number;
	readonly at_us: number;
	/** Upper bound of the 조각 length; the CLI cuts it to the file's own length. */
	readonly max_duration_us: number;
	readonly type: string;
	readonly evidence: "heard" | "anchored";
	readonly file: string;
	/** The 조각 name in the draft (also `file` of the summary). */
	readonly name: string;
	readonly source: string;
	readonly license: string;
	readonly score: number;
	readonly audio_sim: number;
	readonly good_enough: boolean;
}

export interface Skipped {
	readonly what: "sfx" | "bgm" | "text-animation" | "ducking" | "text" | "cut";
	readonly id: string;
	readonly reason: string;
}

/** One thing left out of the plan, and why. */
const skip = (what: Skipped["what"], id: string, reason: string): Skipped => ({
	what,
	id,
	reason,
});

export interface RemakePlan {
	readonly duration_us: number;
	readonly cuts: readonly PlannedCut[];
	readonly texts: readonly PlannedText[];
	readonly bgm: readonly PlannedBgm[];
	readonly sfx: readonly PlannedSfx[];
	readonly skipped: readonly Skipped[];
	/** Things the remake does not carry over for every item, said once. */
	readonly notes: readonly string[];
}

export interface PlanInput {
	readonly record: AnalysisRecord;
	/** Detector evidence by shot id for the cuts `needsEvidence` names (the CLI scans only those). */
	readonly evidence?: ReadonlyMap<string, ShotEvidence>;
	readonly bgm: BgmRecord | null;
	/** Why there is no BGM record (a job error), when `bgm` is null. */
	readonly bgm_missing?: string;
	readonly sfx: SfxMatchReport | null;
	readonly sfx_missing?: string;
	readonly methods?: MethodFile;
	readonly canvas: {
		readonly width: number;
		readonly height: number;
		readonly fps: { readonly num: number; readonly den: number };
	};
	/** Core presets the CapCut writer can create on a text, per slot (capcut/animation-rows.ts `writableAnimations`). */
	readonly writable: {
		readonly in: ReadonlySet<string>;
		readonly out: ReadonlySet<string>;
	};
	/** Natural line height (em) of the text font, when known; else TEXT_RULES.naturalLineHeight. */
	readonly line_height_em?: number;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** CapCut size units of a caption whose line pitch is `lineHeight` of the picture height (TEXT_RULES). */
export function sizeUnits(
	lineHeight: number,
	canvas: { readonly width: number; readonly height: number },
	lineHeightEm: number = TEXT_RULES.naturalLineHeight,
): number {
	const em = (lineHeight * canvas.height) / lineHeightEm;
	const size = em / (canvas.width * TEXT_RULES.emPerSizePerWidth);
	return (
		Math.round(
			Math.min(REMAKE_RULES.size_max, Math.max(REMAKE_RULES.size_min, size)) *
				100,
		) / 100
	);
}

/** The core position (-1..1, y down) of a box's centre given in 0..1 of the picture. */
export function boxCentre(b: {
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
}): { x: number; y: number } {
	const r = (v: number) => Math.round(v * 10000) / 10000;
	return { x: r((b.x + b.w / 2) * 2 - 1), y: r((b.y + b.h / 2) * 2 - 1) };
}

function animationOf(
	c: RecordCaption,
	slot: "in" | "out",
	length: number,
	writable: ReadonlySet<string>,
): { anim: PlannedAnimation | null; skip: string | null } {
	const a = slot === "in" ? c.anim_in : c.anim_out;
	if (!a || a.kind === "cut") return { anim: null, skip: null };
	const table = REMAKE_RULES.caption_animation[slot] as {
		readonly [k: string]: string | null;
	};
	const preset = a.kind in table ? table[a.kind] : null;
	if (preset === null || preset === undefined)
		return {
			anim: null,
			skip: `not-supported: ${slot} animation ${a.kind} (${a.raw}) has no core preset`,
		};
	if (!writable.has(preset))
		return {
			anim: null,
			skip: `not-supported: ${slot} animation ${a.kind} (core ${preset}) has no CapCut animation with a known name in this Mac's CapCut cache (packages/core/capcut/animations.json)`,
		};
	return {
		anim: {
			preset,
			kind: a.kind,
			duration_us: Math.max(
				1,
				Math.min(
					ANIMATION_DEFAULT_US,
					Math.round(length * REMAKE_RULES.animation_max_share),
				),
			),
		},
		skip: null,
	};
}

/**
 * One text per text the reference shows (groupCaptions: the OCR readings of one block joined, noise and print in the
 * footage dropped with the reason in `skipped`), on the frame grid, with its place, look and animations.
 */
export function planTexts(
	captions: readonly RecordCaption[],
	input: Pick<PlanInput, "canvas" | "writable" | "line_height_em">,
	durationUs: number,
): { texts: PlannedText[]; skipped: Skipped[] } {
	const texts: PlannedText[] = [];
	const skipped: Skipped[] = [];
	const { canvas } = input;
	const grouped = groupCaptions(captions, REMAKE_RULES.text, canvas);
	for (const d of grouped.dropped) skipped.push(skip("text", d.id, d.reason));
	for (const c of grouped.groups) {
		const at = snapToFrameGrid(c.start_us, canvas.fps);
		const end = Math.min(
			snapToFrameGrid(c.end_us, canvas.fps),
			snapToFrameGrid(durationUs, canvas.fps),
		);
		const text = (c.lines.length > 0 ? c.lines : c.text.split("/")).join("\n");
		if (end <= at || text.trim() === "") {
			const why = end <= at ? "shorter than one frame" : "no words";
			skipped.push(...c.members.map((id) => skip("text", id, why)));
			continue;
		}
		const lineHeight =
			c.line_height ?? (c.bbox ? c.bbox.h / Math.max(1, c.lines.length) : 0.04);
		const centre = c.bbox ? boxCentre(c.bbox) : { x: 0, y: 0 };
		const color =
			c.style.fill && HEX.test(c.style.fill)
				? c.style.fill.toUpperCase()
				: "#FFFFFF";
		const stroke =
			c.style.stroke && HEX.test(c.style.stroke)
				? {
						color: c.style.stroke.toUpperCase(),
						width_px:
							Math.round(
								REMAKE_RULES.stroke_centred_factor *
									(c.style.stroke_ratio ?? REMAKE_RULES.default_stroke_ratio) *
									lineHeight *
									canvas.height *
									100,
							) / 100,
					}
				: null;
		const ain = animationOf(c, "in", end - at, input.writable.in);
		const aout = animationOf(c, "out", end - at, input.writable.out);
		for (const s of [ain.skip, aout.skip])
			if (s) skipped.push(skip("text-animation", c.id, s));
		texts.push({
			caption_id: c.id,
			caption_ids: c.members,
			text,
			at_us: at,
			duration_us: end - at,
			x: centre.x,
			y: centre.y,
			size: sizeUnits(lineHeight, canvas, input.line_height_em),
			color,
			stroke,
			animation_in: ain.anim,
			// an in and an out on a short text must not overlap
			animation_out:
				aout.anim &&
				ain.anim &&
				ain.anim.duration_us + aout.anim.duration_us > end - at
					? null
					: aout.anim,
			weight: c.style.weight,
		});
	}
	return { texts, skipped };
}

/**
 * The BGM 조각: the reference's stretch [reference_start, reference_end) plays the original from original_start at
 * `speed` (original time = original_start + (t - reference_start) x speed), so its source range is
 * [original_start, original_end) and its timeline length is that range / speed.
 *
 * The fades are the recorded ones, except at the end of the video: the production rule is no fade-out of the music
 * there (`.agents/skills/fishcut/references/audio-mix.md`). The recorded fade-out is measured at the end of the song's
 * stretch (`usage_curve` in `bgm_align_job.py`), so it is carried over when that stretch ends inside the video and
 * dropped when the stretch reaches the video's end (it is cut there, or ends less than a frame before it).
 */
export function planBgm(
	r: BgmRecord | null,
	missing: string | undefined,
	durationUs: number,
	fps: { readonly num: number; readonly den: number },
): { bgm: PlannedBgm[]; skipped: Skipped[]; notes: string[] } {
	const none = (reason: string) => ({
		bgm: [],
		skipped: [skip("bgm", r?.reference_id ?? "bgm", reason)],
		notes: [],
	});
	if (!r) return none(`no 원곡 record${missing ? `: ${missing}` : ""}`);
	if (!r.audio?.path)
		return none(
			`the original song's audio was not downloaded (${r.song.title} - ${r.song.artist}, ${r.song.status})`,
		);
	if (!r.segment)
		return none("the original song was found but not placed (no 원곡 구간)");
	const s = r.segment;
	const at = snapToFrameGrid(s.reference_start_us, fps);
	// a reference that starts later than the timeline cut: play from where the timeline starts
	const refEnd = Math.min(s.reference_end_us, durationUs);
	const frameUs = (1e6 * fps.den) / fps.num;
	const reachesVideoEnd = refEnd > durationUs - frameUs;
	const speed = s.speed > 0 ? s.speed : 1;
	const inUs = Math.max(
		0,
		Math.round(s.original_start_us + (at - s.reference_start_us) * speed),
	);
	const outRaw = Math.min(
		r.audio.duration_us,
		Math.round(s.original_start_us + (refEnd - s.reference_start_us) * speed),
	);
	// the 조각 is whole frames long on the timeline (CapCut cuts it down on save): the source part follows
	const timelineUs = floorToFrameGrid((outRaw - inUs) / speed, fps);
	const outUs = inUs + Math.round(timelineUs * speed);
	const notes: string[] = [];
	const skipped: Skipped[] = [];
	if (outUs <= inUs) return none("the 원곡 구간 is empty");
	const u = r.usage;
	const volume =
		u?.gain_db !== null && u?.gain_db !== undefined
			? Math.min(6, Math.max(0, 10 ** (u.gain_db / 20)))
			: 1;
	for (const d of u?.ducking ?? [])
		if (Math.abs(d.delta_db) >= REMAKE_RULES.ducking_min_db)
			skipped.push(
				skip(
					"ducking",
					`${d.start_us}-${d.end_us}`,
					`not-supported: BGM ducking ${d.delta_db} dB under speech needs volume keyframes on an audio 조각, which the CapCut writer does not write yet`,
				),
			);
	if (r.song.status !== "identified")
		notes.push(
			`the BGM song is ${r.song.status}, not identified: ${r.song.title} - ${r.song.artist} (${r.song.evidence.map((e) => e.source).join(", ")}); a 원곡 record made without the video's title and tags can pick the wrong recording`,
		);
	if (s.status !== "confirmed")
		notes.push(
			`BGM placement is ${s.status} (confidence ${s.confidence}): ${r.song.title} - ${r.song.artist} placed at the best-guess 원곡 구간`,
		);
	return {
		bgm: [
			{
				file: r.audio.path,
				name: `bgm-${r.song.title}`
					.replace(/[^\p{L}\p{N}._ -]/gu, "_")
					.slice(0, 80),
				at_us: at,
				source: { in_us: inUs, out_us: outUs },
				speed,
				pitch_follows: s.speed_mode === "resample",
				volume: Math.round(volume * 1000) / 1000,
				fade_in_us: Math.max(0, u?.fade_in_us ?? 0),
				fade_out_us: reachesVideoEnd ? 0 : Math.max(0, u?.fade_out_us ?? 0),
				status: s.status,
				song_status: r.song.status,
				sha256: r.audio.sha256,
				title: r.song.title,
				artist: r.song.artist,
				source_url: r.audio.source_url || null,
				confidence: s.confidence,
			},
		],
		skipped,
		notes,
	};
}

/**
 * The 효과음 조각. Rule (goal reference-remake row 6): a `heard` event (found on the separated effects stem) is placed;
 * an `anchored` event (rea-video put it at an on-screen pop) is placed only when its transient in the mix reached
 * `anchored_min_strength`, else it is skipped as a sound the reference may not have. An event with no chosen sound is
 * skipped. The sound starts at the event's analysed start (= the anchor's time + the measured offset).
 */
export function planSfx(
	record: AnalysisRecord,
	report: SfxMatchReport | null,
	missing: string | undefined,
	fps: { readonly num: number; readonly den: number },
): { sfx: PlannedSfx[]; skipped: Skipped[] } {
	const sfx: PlannedSfx[] = [];
	const skipped: Skipped[] = [];
	const byIndex = new Map(report?.matches.map((m) => [m.event.index, m]) ?? []);
	for (const [i, { strength }] of record.sfx.entries()) {
		const m = byIndex.get(i);
		const unheard =
			m?.event.evidence === "anchored" &&
			(strength === null || strength < REMAKE_RULES.anchored_min_strength);
		if (!m?.chosen || unheard) {
			const why = !m
				? report
					? "the 효과음 맞춤 report has no match for this event"
					: `no 효과음 맞춤 report${missing ? `: ${missing}` : ""}`
				: !m.chosen
					? "no sound found in any source"
					: `anchored event without a transient in the mix (strength ${strength ?? "none"} < ${REMAKE_RULES.anchored_min_strength})`;
			skipped.push(skip("sfx", `sfx-${i + 1}`, why));
			continue;
		}
		const base = (m.chosen.file.split("/").pop() ?? "sound").replace(
			/[^A-Za-z0-9._-]/g,
			"_",
		);
		sfx.push({
			event: i,
			at_us: ceilToFrameGrid(Math.max(0, m.event.at_us), fps),
			max_duration_us: REMAKE_RULES.sfx_max_us,
			type: m.event.type,
			evidence: m.event.evidence,
			file: m.chosen.file,
			name: `sfx-${String(i + 1).padStart(3, "0")}-${m.event.type}-${base}`,
			source: m.chosen.source,
			license: m.chosen.license,
			score: m.chosen.score,
			audio_sim: m.chosen.audio_sim,
			good_enough: m.chosen.good_enough,
		});
	}
	return { sfx, skipped };
}

/** The whole plan. */
export function planRemake(input: PlanInput): RemakePlan {
	const { record, canvas } = input;
	const duration = snapToFrameGrid(record.source.duration_us, canvas.fps);
	const cuts: PlannedCut[] = [];
	const skipped: Skipped[] = [];
	for (const shot of record.shots) {
		const start = snapToFrameGrid(shot.start_us, canvas.fps);
		const end = Math.min(snapToFrameGrid(shot.end_us, canvas.fps), duration);
		if (end <= start) {
			skipped.push(skip("cut", shot.id, "shorter than one frame"));
			continue;
		}
		const evidence = input.evidence?.get(shot.id);
		const d = decideMethod(shot, input.methods, evidence);
		cuts.push({
			index: shot.index,
			shot_id: shot.id,
			start_us: start,
			end_us: end,
			kind: readCut(shot).kind,
			...d,
			evidence: d.decided_by === "evidence" ? (evidence ?? null) : null,
		});
	}
	const t = planTexts(record.captions, input, duration);
	const b = planBgm(input.bgm, input.bgm_missing, duration, canvas.fps);
	const s = planSfx(record, input.sfx, input.sfx_missing, canvas.fps);
	const notes = [...b.notes];
	if (t.texts.some((x) => x.weight !== null))
		notes.push(
			"caption weight is recorded but not applied: in CapCut a font weight is a font file choice, and the writer does not change a text's font family or weight (use `capcut text font`)",
		);
	if (record.captions.some((c) => c.style.box))
		notes.push("caption background boxes are not applied");
	if (record.captions.some((c) => c.angle !== null && Math.abs(c.angle) >= 1))
		notes.push("caption tilt (angle) is not applied");
	if (s.sfx.length > 0)
		notes.push(
			"효과음 조각 play at volume 1: the 효과음 맞춤 report measures similarity, not the loudness to match",
		);
	return {
		duration_us: duration,
		cuts,
		texts: t.texts,
		bgm: b.bgm,
		sfx: s.sfx,
		skipped: [...skipped, ...t.skipped, ...b.skipped, ...s.skipped],
		notes,
	};
}
