// 분석 기록 (glossary): the structured, typed reading of one reference's analysis, built from rea-video's
// 분석 묶음 (`breakdown.json`) or from a `reference.analyze` job result. Later work (BGM, 효과음, 리메이크 조립) calls
// `readAnalysisRecord` instead of walking rea-video's JSON itself. Nothing here runs a tool, reaches a document or
// writes a file: the daemon owns documents and the 분석 묶음 stays rea-video's; the record is a pure projection of
// it, so a new analysis replaces it and human notes (which live on the document) are never touched
// (docs/reference-analysis-design.md: 관찰, 해석, 사람의 선택은 따로).
//
// Sorting of what rea-video says:
// - observation: times, boxes, colours, levels, beats, speech lines, sound types it measured.
// - interpretation: `material.kind` (live_action, cg_3d, ai_video, ...), a sound's `type`, the confidence labels.
//   They carry `confidence` and `decided_by` so a person can overrule them in a note.
// - human choice: not stored here.
// A 효과음 event is a *usage* (when it plays, what it lands on); `sound` holds only what describes the sound itself, so
// a later row can search a matching 에셋 for it. All times are integer µs; positions are 0..1 of the picture.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ANALYSIS_RECORD_SCHEMA = "fishcut.analysis-record";
/** The file rea-video leaves in a 분석 묶음. */
export const BREAKDOWN_FILE = "breakdown.json";
/** rea-video's energy curve has one value per half second (rea_video/audio.py, `0.5 / T_HOP`). */
export const ENERGY_STEP_US = 500_000;

/** Box of a text on the picture, each value 0..1 of its width or height (rea-video `bbox` = [x, y, w, h]). */
export interface RecordBox {
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
}

export type CaptionAnimationKind =
	| "type-on"
	| "slide"
	| "fade"
	| "pop"
	| "cut"
	| "other";

export interface CaptionAnimation {
	/** Fishcut's word for the way the text arrives or leaves; `other` keeps rea-video's own word in `raw`. */
	readonly kind: CaptionAnimationKind;
	/** rea-video's label (`reveal`, `slide`, `fade_out`, ...). */
	readonly raw: string;
}

export interface CaptionStyle {
	/** `#rrggbb` of the glyph fill, null when unknown. */
	readonly fill: string | null;
	readonly fill_name: string | null;
	readonly stroke: string | null;
	readonly stroke_name: string | null;
	/** Stroke width as a share of the line height. */
	readonly stroke_ratio: number | null;
	/** Background box behind the text. */
	readonly box: string | null;
	/** Stroke thickness of the glyphs relative to the line height: rea-video's measure of font weight (higher = bolder). */
	readonly weight: number | null;
	/** The colour spoken keywords are highlighted in. */
	readonly highlight_name: string | null;
	readonly multicolor: boolean;
}

/** One caption group: a text that stays on the picture from `start_us` to `end_us`. */
export interface RecordCaption {
	readonly id: string;
	readonly start_us: number;
	readonly end_us: number;
	/** The text with rea-video's `/` between rows. */
	readonly text: string;
	readonly lines: readonly string[];
	/** rea-video's kind: `subtitle`, `label`, `huazi`, `title`, ... */
	readonly kind: string;
	readonly bbox: RecordBox | null;
	/** Tilt in degrees. */
	readonly angle: number | null;
	/** `top`, `middle`, `bottom`. */
	readonly band: string | null;
	/** Line height as a share of the picture height. */
	readonly line_height: number | null;
	readonly style: CaptionStyle;
	readonly anim_in: CaptionAnimation | null;
	readonly anim_out: CaptionAnimation | null;
	/** OCR confidence 0..1. */
	readonly confidence: number | null;
	/** 1-based index of the 컷 the text sits in. */
	readonly shot: number | null;
	/** `packaging` (rea-video grouped it) or `ocr_items` (grouped here from per-frame OCR items). */
	readonly source: "packaging" | "ocr_items";
}

export interface RecordSfx {
	readonly at_us: number;
	readonly duration_us: number;
	/** rea-video's type: `pop`, `ding`, `whoosh`, `click`, `impact`, `typing`, `hit`, or `unknown`. */
	readonly type: string;
	readonly level_db: number | null;
	/** How far it rises over the bed (dB, rea-video `strength` of an anchored event). */
	readonly strength: number | null;
	readonly confidence: string | null;
	/** `effects_stem` (heard on the separated effects) or `deterministic_anchored` (placed at an on-screen event). */
	readonly source: string;
	/** What it lands on, e.g. `text label "W" appears`, `cut`; null when rea-video gave none. A heard event carries it in `on.what`. */
	readonly anchor: string | null;
	/** rea-video's type of the thing it lands on (`subtitle_in`, `cut`, `label_in`, ...); null when it gave none. */
	readonly anchor_type: string | null;
	/** Sound start minus the time of what it lands on (µs, positive = the sound comes after it; rea-video's `on.dt` negated); null when unmeasured. */
	readonly anchor_offset_us: number | null;
	/** Describes the sound itself, for finding a similar 에셋. */
	readonly sound: {
		readonly centroid_hz: number | null;
		readonly hf_ratio: number | null;
		readonly bed_db: number | null;
	};
}

export interface RecordRecognitionMatch {
	readonly start_us: number;
	readonly duration_us: number;
	readonly matched: boolean;
	readonly title: string | null;
	readonly artist: string | null;
	readonly url: string | null;
}

export interface RecordMusic {
	/** Stretches of the reference where music plays. */
	readonly segments: readonly { start_us: number; end_us: number }[];
	readonly tempo_bpm: number | null;
	readonly tempo_alternatives: readonly number[];
	readonly beats_us: readonly number[];
	readonly beat_strength: number | null;
	readonly key: { tonic: string; mode: string; confidence: number } | null;
	readonly section_changes_us: readonly number[];
	/** Loudness (dBFS) of the whole mix, one value per `energy_step_us`. */
	readonly energy_curve_db: readonly number[];
	readonly energy_step_us: number;
	/** What 곡 인식 found, when a `reference.analyze` run asked for it; null when it did not run. */
	readonly recognition: {
		readonly status: string;
		readonly matches: readonly RecordRecognitionMatch[];
	} | null;
	/** rea-video's guess where the song comes from (`popular_song`, `ai_generated`, `existing_library`); an interpretation. */
	readonly source_guess: string | null;
}

export interface RecordSpeechLine {
	readonly start_us: number;
	readonly end_us: number;
	readonly text: string;
	readonly emotion: string | null;
	readonly lang: string | null;
	/** Whether rea-video measured the line's time or estimated it from the clip. */
	readonly timing: string | null;
}

/**
 * The kind of a 편집점 (glossary): a hard cut, a jump cut or a match cut; a whip pan, which is a camera movement and
 * not a 전환; or a 전환 that blends the two cuts. `unknown`: a word rea-video wrote that is not one of these.
 */
export type RecordEditPointType =
	| "cut"
	| "jump_cut"
	| "match_cut"
	| "whip_pan"
	| "fade"
	| "flash"
	| "dissolve"
	| "wipe"
	| "slide"
	| "zoom"
	| "spin"
	| "blur"
	| "glitch"
	| "shake"
	| "morph"
	| "layout_change"
	| "effect"
	| "unknown";

export interface RecordShot {
	readonly id: string;
	readonly index: number;
	readonly start_us: number;
	readonly end_us: number;
	/**
	 * How the picture changes into this cut (rea-video `transition_in` and `transition`). A plain cut takes no time.
	 * Absent: the reference's first cut, or not said (a record written before the field).
	 */
	readonly edit_point?: {
		readonly type: RecordEditPointType;
		readonly start_us: number;
		readonly end_us: number;
	};
	readonly framing: {
		/** `close-up`, `medium`, `wide`, ... */
		readonly shot_size: string | null;
		readonly camera_angle: string | null;
		/** What the picture is about: `face`, `product`, ... */
		readonly subject: string | null;
		/** `centred`, `left`, ... */
		readonly position: string | null;
		/** Centre of the subject, 0..1. */
		readonly center: { readonly x: number; readonly y: number } | null;
		readonly face: {
			/** Face height as a share of the picture height. */
			readonly height: number;
			readonly area: number | null;
		} | null;
	};
	readonly camera: {
		/** `fixed`, `handheld`, ... (rea-video's result, after review). */
		readonly support: string | null;
		/** Measured motion: `static`, `pan`, `zoom`, ... */
		readonly motion: string | null;
		readonly move: string | null;
		readonly shake: number | null;
		readonly zoom_per_s: number | null;
		readonly pan_px_per_s: number | null;
		readonly pan_dir_deg: number | null;
		readonly rot_deg_per_s: number | null;
	};
	/** Interpretation: what the cut is made of. */
	readonly production: {
		/** `live_action`, `cg_3d`, `ai_video`, `avatar`, `screen_capture`, `anim_2d`, ... */
		readonly kind: string | null;
		readonly confidence: number | null;
		/** `real` material or not, from rea-video's `material.origin`. */
		readonly origin: string | null;
		/** Who decided: `fused_agent`, `vlm`, `deterministic`, ... */
		readonly decided_by: string | null;
		/** What the cut is for in the story (`mood`, `hook`, ...), when rea-video or a 판독 said. */
		readonly role: string | null;
		/**
		 * rea-video's own verdict says a platform transcode (Douyin/TikTok) compressed the sensor noise away, so its
		 * live action vs rendered call rests on weaker cues (`base.evidence`). Absent: not said.
		 */
		readonly noise_erased?: boolean;
		/**
		 * rea-video's review step would put this cut first: its tools are not sure what the cut is made of. Whether
		 * somebody has looked since is `decided_by`. Absent: the breakdown holds no tool reading to say it from.
		 */
		readonly needs_review?: boolean;
		/** rea-video marks its own verdict `uncertain` or `disputed`. Absent: not said. */
		readonly doubted?: boolean;
		/**
		 * An agent or a person answered this cut: rea-video's review or a person's correction. `decided_by` alone does
		 * not say it: a cut an image model and an agent both saw is `fused`. A survey look is not counted.
		 */
		readonly answered?: boolean;
		/**
		 * The tools' own first kind, from their readings alone (`deterministic.probs`). `kind` has a look's answer mixed
		 * in already, so this is the only second opinion on that answer. Absent: the breakdown holds no tool reading.
		 */
		readonly tools?: { readonly kind: string; readonly probability: number };
		/**
		 * What the one who looked at the cut said before rea-video mixed it in: the first kind of the review (`raw_probs`,
		 * else `label_probs`, which is softened toward even and so reads less clear), else of the image model's answer
		 * (`vlm.label_probs`), else of a survey look where it is the only look. `lead` is how far it is ahead of the
		 * second kind.
		 */
		readonly look?: {
			readonly kind: string;
			readonly probability: number;
			readonly lead: number;
			readonly from: "review" | "vlm" | "survey";
		};
		/** A survey look is all that saw the cut: no review, no image model's answer, no correction. */
		readonly survey_only?: boolean;
	};
}

export interface AnalysisRecord {
	readonly schema: typeof ANALYSIS_RECORD_SCHEMA;
	readonly provider: "rea-video";
	readonly provider_version: string | null;
	readonly source: {
		readonly duration_us: number;
		readonly width: number | null;
		readonly height: number | null;
		readonly fps: number | null;
	};
	readonly shots: readonly RecordShot[];
	readonly captions: readonly RecordCaption[];
	readonly sfx: readonly RecordSfx[];
	readonly music: RecordMusic | null;
	readonly speech: readonly RecordSpeechLine[];
	/**
	 * Which readings ran, so that nothing found is told apart from not looked for: `speech` the transcription, `sound` the
	 * pass over the sound track that finds music and effects. A video without a sound track counts as read. Absent (a
	 * record written before the field): not said. A job result keeps no `speech.ok`, so a transcript that ran there
	 * and heard nothing reads as not analyzed.
	 */
	readonly analyzed?: { readonly speech: boolean; readonly sound: boolean };
}

type Obj = { readonly [key: string]: unknown };
const obj = (v: unknown): Obj | undefined =>
	typeof v === "object" && v !== null && !Array.isArray(v)
		? (v as Obj)
		: undefined;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** What `read` makes of each item of a list; the items it makes nothing of (null, undefined) drop out. */
const read = <T>(
	v: unknown,
	f: (item: unknown, i: number) => T | null | undefined,
): T[] =>
	arr(v).flatMap((item, i) => {
		const r = f(item, i);
		return r == null ? [] : [r];
	});
const num = (v: unknown): number | null =>
	typeof v === "number" && Number.isFinite(v) ? v : null;
/** Bundle text comes from an external video: control characters (terminal escapes, newlines) become spaces. */
const str = (v: unknown): string | null => {
	if (typeof v !== "string") return null;
	const clean = v.replace(/\p{Cc}/gu, " ").trim();
	return clean === "" ? null : clean;
};
const COLOUR = /^#[0-9a-fA-F]{6}$/;
const colour = (v: unknown): string | null => {
	const c = str(v);
	return c !== null && COLOUR.test(c) ? c : null;
};
const SAFE_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const safeId = (v: unknown): string | null => {
	const c = typeof v === "string" ? v : null;
	return c !== null && SAFE_ID.test(c) ? c : null;
};
const us = (seconds: unknown): number | null => {
	const n = num(seconds);
	return n === null ? null : Math.round(n * 1e6);
};

function box(v: unknown): RecordBox | null {
	const b = arr(v).map(num);
	if (b.length !== 4 || b.some((n) => n === null)) return null;
	const [x, y, w, h] = b as number[];
	return { x: x as number, y: y as number, w: w as number, h: h as number };
}

const ANIMATION: Readonly<Record<string, CaptionAnimationKind>> = {
	reveal: "type-on",
	slide: "slide",
	slide_out: "slide",
	fade: "fade",
	fade_out: "fade",
	pop: "pop",
	pop_out: "pop",
	cut: "cut",
	cut_out: "cut",
};

function animation(v: unknown): CaptionAnimation | null {
	const raw = str(obj(v)?.kind);
	return raw ? { kind: ANIMATION[raw] ?? "other", raw } : null;
}

function style(v: unknown): CaptionStyle {
	const s = obj(v);
	return {
		fill: colour(s?.fill),
		fill_name: str(s?.fill_name),
		stroke: colour(s?.stroke),
		stroke_name: str(s?.stroke_name),
		stroke_ratio: num(s?.stroke_ratio),
		box: colour(s?.box_color),
		weight: num(s?.weight),
		highlight_name: str(s?.highlight_name),
		multicolor: s?.multicolor === true,
	};
}

const rows = (text: string) =>
	text
		.split("/")
		.map((t) => t.trim())
		.filter(Boolean);

function captionFromCue(c: Obj, i: number): RecordCaption | null {
	const start = us(c.t0);
	const end = us(c.t1);
	const text = str(c.text);
	if (start === null || end === null || end <= start || !text) return null;
	return {
		id: safeId(c.id) ?? `text_${String(i + 1).padStart(3, "0")}`,
		start_us: start,
		end_us: end,
		text,
		lines: rows(text),
		kind: str(c.kind) ?? "subtitle",
		bbox: box(c.bbox),
		angle: num(c.angle),
		band: str(c.band),
		line_height: num(c.line_h),
		style: style(c.style),
		anim_in: animation(c.anim_in),
		anim_out: animation(c.anim_out),
		confidence: num(c.conf),
		shot: num(c.shot),
		source: "packaging",
	};
}

/**
 * Per-frame OCR items (`shots[].text.items`: one reading at time `t` of a text) merged into captions: a reading of
 * the same text that follows the last one within 1.5 sampling steps extends that caption; the caption ends one step
 * after its last reading. The fallback for a 분석 묶음 without `packaging.text_cues`.
 */
function captionsFromItems(
	shots: readonly Obj[],
	stepS: number,
): RecordCaption[] {
	const out: RecordCaption[] = [];
	const open = new Map<string, number>();
	const reading = shots.flatMap((s) =>
		arr(obj(s.text)?.items).map((it) => ({ shot: num(s.index), it: obj(it) })),
	);
	reading.sort((a, b) => (num(a.it?.t) ?? 0) - (num(b.it?.t) ?? 0));
	for (const { shot, it } of reading) {
		const t = us(it?.t);
		const text = str(it?.text);
		if (!it || t === null || !text) continue;
		const key = text.toLowerCase().replace(/\s+/g, " ");
		const at = open.get(key);
		const last = at === undefined ? undefined : out[at];
		if (last && t - last.end_us <= Math.round(stepS * 1.5 * 1e6)) {
			out[at as number] = {
				...last,
				end_us: Math.max(last.end_us, t + Math.round(stepS * 1e6)),
			};
			continue;
		}
		open.set(key, out.length);
		out.push({
			id: `ocr_${String(out.length + 1).padStart(3, "0")}`,
			start_us: t,
			end_us: t + Math.round(stepS * 1e6),
			text,
			lines: [text],
			kind: "subtitle",
			bbox: box(it.bbox),
			angle: num(it.angle),
			band: str(it.band),
			line_height: null,
			style: style(it.style),
			anim_in: null,
			anim_out: null,
			confidence: num(it.conf),
			shot,
			source: "ocr_items",
		});
	}
	return out.sort((a, b) => a.start_us - b.start_us);
}

function sfx(breakdown: Obj): RecordSfx[] {
	const audio = obj(breakdown.audio);
	const packaging = obj(breakdown.packaging);
	const events: RecordSfx[] = [];
	const add = (e: unknown, fallbackSource: string) => {
		const o = obj(e);
		const at = us(o?.t);
		if (!o || at === null) return;
		const on = obj(o.on);
		const dt = us(on?.dt);
		events.push({
			at_us: at,
			duration_us: us(o.dur) ?? 0,
			type: str(o.type) ?? "unknown",
			level_db: num(o.level_db),
			strength: num(o.strength),
			confidence: str(o.confidence),
			source: str(o.source) ?? fallbackSource,
			anchor: str(o.anchor) ?? str(on?.what),
			anchor_type: str(on?.type),
			anchor_offset_us: dt === null || dt === 0 ? dt : -dt,
			sound: {
				centroid_hz: num(o.centroid_hz),
				hf_ratio: num(o.hf_ratio),
				bed_db: num(o.bed_db),
			},
		});
	};
	for (const e of arr(obj(audio?.sfx)?.events)) add(e, "effects_stem");
	// an event rea-video placed at an on-screen event (`anchor`); the same sound heard on the effects stem within
	// 100 ms is one event: keep the heard one and give it the anchor
	for (const e of arr(packaging?.sfx_anchored)) {
		const o = obj(e);
		const at = us(o?.t);
		const twin = events.findIndex(
			(x) => at !== null && Math.abs(x.at_us - at) <= 100_000,
		);
		if (twin >= 0 && str(o?.anchor)) {
			const t = events[twin] as RecordSfx;
			events[twin] = { ...t, anchor: t.anchor ?? str(o?.anchor) };
		} else if (twin < 0) add(e, "deterministic_anchored");
	}
	return events.sort((a, b) => a.at_us - b.at_us);
}

function range(v: unknown): { start_us: number; end_us: number } | null {
	const [a, b] = arr(v);
	const start = us(a);
	const end = us(b);
	return start !== null && end !== null && end > start
		? { start_us: start, end_us: end }
		: null;
}

function recognition(v: unknown): RecordMusic["recognition"] {
	const r = obj(v);
	if (!r) return null;
	return {
		status: str(r.status) ?? "unknown",
		matches: arr(r.matches).flatMap((m) => {
			const o = obj(m);
			const start = num(o?.start_us);
			const duration = num(o?.duration_us);
			if (!o || start === null || duration === null) return [];
			return [
				{
					start_us: start,
					duration_us: duration,
					matched: o.matched === true,
					title: str(o.title),
					artist: str(o.artist),
					url: str(o.url),
				},
			];
		}),
	};
}

function music(breakdown: Obj, recognized: unknown): RecordMusic | null {
	const audio = obj(breakdown.audio);
	const m = obj(audio?.music);
	if (!m) return null;
	if (m.present !== true) return null;
	const key = obj(m.key);
	const sources = obj(obj(obj(breakdown.sound_sources)?.music)?.probs);
	const guess = sources
		? Object.entries(sources)
				.filter((e): e is [string, number] => typeof e[1] === "number")
				.sort((a, b) => b[1] - a[1])[0]?.[0]
		: undefined;
	return {
		segments: read(m.segments, range),
		tempo_bpm: num(m.tempo_bpm),
		tempo_alternatives: read(m.tempo_alternatives, num),
		beats_us: read(m.beats, us),
		beat_strength: num(m.beat_strength),
		key:
			key && str(key.tonic) && str(key.mode)
				? {
						tonic: key.tonic as string,
						mode: key.mode as string,
						confidence: num(key.confidence) ?? 0,
					}
				: null,
		section_changes_us: read(m.section_changes, us),
		energy_curve_db: read(audio?.energy_curve, num),
		energy_step_us: ENERGY_STEP_US,
		recognition: recognition(recognized),
		source_guess: guess ?? null,
	};
}

/** rea-video's review step takes a reading as clear from this probability and this far ahead of the next kind. */
export const CLEAR_READING = { probability: 0.65, lead: 0.25 } as const;

/** A probability table's kinds, the most likely first. */
const ranked = (probs: unknown) =>
	Object.entries(obj(probs) ?? {})
		.filter((e): e is [string, number] => num(e[1]) !== null)
		.sort((a, b) => b[1] - a[1]);

// The rule of rea-video 0.1.0 `rea_video/review.py` `_priority` ("high": look at this cut first), read from the
// tools' own probabilities. Its extra hint from the user's past corrections is not in the breakdown.
const PULLDOWN_24FPS: readonly string[] = ["24→30", "24→60", "25→30?"];
function needsReview(s: Obj, base: Obj | undefined): boolean | undefined {
	const tools = obj(s.deterministic);
	const [first, second] = ranked(tools?.probs);
	const flagged = Boolean(base?.uncertain) || Boolean(base?.disputed);
	if (!first) return flagged ? true : undefined;
	const [kind, probability] = first;
	const facts = obj(tools?.facts);
	return (
		flagged ||
		probability < CLEAR_READING.probability ||
		(second !== undefined && probability - second[1] < CLEAR_READING.lead) ||
		(kind === "ai_video" &&
			PULLDOWN_24FPS.includes(str(facts?.pulldown) ?? "")) ||
		(Boolean(facts?.transcode_degraded) &&
			(kind === "ai_video" || kind === "live_action"))
	);
}

// An image model's answer goes to `vlm`, a review's to `review`. A survey look is neither: it counts only where it is
// the only look (`surveyOnly`), and rea-video leaves it out of the verdict otherwise.
function answeredBy(s: Obj, base: Obj | undefined): boolean {
	return base?.decided_by === "user" || obj(s.review) !== undefined;
}

function toolsReading(s: Obj): RecordShot["production"]["tools"] {
	const [first] = ranked(obj(s.deterministic)?.probs);
	const kind = str(first?.[0]);
	if (!first || !kind || first[1] <= 0 || first[1] > 1) return undefined;
	return { kind, probability: first[1] };
}

function lookAnswer(s: Obj): RecordShot["production"]["look"] {
	const review = obj(s.review);
	const reviewed = obj(review?.raw_probs) ?? obj(review?.label_probs);
	const imaged = obj(obj(s.vlm)?.label_probs);
	// beside a review or an image model's answer rea-video does not mix the survey look in
	const surveyed =
		review || obj(s.vlm) ? undefined : obj(s.survey_look)?.label_probs;
	const [first, second] = ranked(reviewed ?? imaged ?? surveyed);
	const kind = str(first?.[0]);
	if (!first || !kind || first[1] <= 0 || first[1] > 1) return undefined;
	// rea-video rounds to three places; so does the lead, so 0.7 over 0.45 is 0.25 and not a hair under
	const lead = Math.round((first[1] - (second?.[1] ?? 0)) * 1000) / 1000;
	return {
		kind,
		probability: first[1],
		lead,
		from: reviewed ? "review" : imaged ? "vlm" : "survey",
	};
}

// as rea-video's fusion tells it (pipeline.py `survey_only`), less the cuts a person corrected
const surveyOnly = (s: Obj, base: Obj | undefined) =>
	obj(s.survey_look) !== undefined &&
	obj(s.review) === undefined &&
	obj(s.vlm) === undefined &&
	base?.decided_by !== "user";

// rea-video 0.1.0's words for `transition_in` (shots.py, transitions.py, survey.py) -> the record's
const EDIT_POINTS: ReadonlyMap<string, RecordEditPointType> = new Map([
	["cut", "cut"],
	["jump", "jump_cut"],
	["match", "match_cut"],
	["whip", "whip_pan"],
	["fade", "fade"],
	["flash", "flash"],
	["dissolve", "dissolve"],
	["wipe", "wipe"],
	["slide", "slide"],
	["zoom", "zoom"],
	["spin", "spin"],
	["blur", "blur"],
	["glitch", "glitch"],
	["shake", "shake"],
	["morph", "morph"],
	["mg_transition", "layout_change"],
	["effect", "effect"],
]);

// `transition_in` is a word, with the times beside it in `transition`; the object form is read too. `start` is the
// reference's first frame, which nothing leads into.
function editPoint(s: Obj, start: number): RecordShot["edit_point"] {
	const given = obj(s.transition_in);
	const word = str(given ? given.type : s.transition_in);
	if (word === null || word === "start") return undefined;
	const span = obj(s.transition) ?? given;
	const from = us(span?.start) ?? start;
	return {
		type: EDIT_POINTS.get(word) ?? "unknown",
		start_us: from,
		end_us: Math.max(from, us(span?.end) ?? from),
	};
}

function shot(s: Obj, i: number, fallbackEnd: number): RecordShot | null {
	const start = us(s.start);
	// a shot without an end runs to the next shot's start (or the end of the reference)
	const end = us(s.end) ?? fallbackEnd;
	if (start === null || end === null || end <= start) return null;
	const aspects = obj(s.aspects);
	const framing = obj(obj(aspects?.framing)?.measured);
	const framed = obj(obj(aspects?.framing)?.result);
	const camera = obj(obj(aspects?.camera)?.measured);
	const cameraResult = obj(obj(aspects?.camera)?.result);
	const features = obj(s.features);
	const base = obj(s.base);
	const material = obj(s.material);
	const review = needsReview(s, base);
	const into = editPoint(s, start);
	const tools = toolsReading(s);
	const look = lookAnswer(s);
	const cx = num(framing?.center_x);
	const cy = num(framing?.center_y);
	const faceH = num(framing?.face_h);
	return {
		id: safeId(s.id) ?? `shot_${String(i + 1).padStart(3, "0")}`,
		index: num(s.index) ?? i + 1,
		start_us: start,
		end_us: end,
		...(into ? { edit_point: into } : {}),
		framing: {
			shot_size: str(framed?.shot_size) ?? str(framing?.shot_size),
			camera_angle: str(framed?.camera_angle),
			subject: str(framed?.subject) ?? str(framing?.subject),
			position: str(framed?.position) ?? str(framing?.position),
			center: cx !== null && cy !== null ? { x: cx, y: cy } : null,
			face:
				faceH !== null
					? { height: faceH, area: num(features?.face_area) }
					: null,
		},
		camera: {
			support: str(cameraResult?.support) ?? str(camera?.support),
			motion: str(camera?.motion) ?? str(features?.camera),
			move: str(cameraResult?.move) ?? str(camera?.move),
			shake: num(camera?.shake),
			zoom_per_s: num(features?.zoom_per_s),
			pan_px_per_s: num(features?.pan_px_per_s),
			pan_dir_deg: num(features?.pan_dir_deg),
			rot_deg_per_s: num(features?.rot_deg_per_s),
		},
		production: {
			kind: str(base?.label),
			confidence: num(base?.confidence),
			origin: str(material?.origin),
			decided_by: str(base?.decided_by),
			role: str(obj(s.narrative)?.role),
			noise_erased: arr(base?.evidence).some(
				(e) =>
					typeof e === "string" && /transcode/i.test(e) && /noise/i.test(e),
			),
			...(review === undefined ? {} : { needs_review: review }),
			doubted: Boolean(base?.uncertain) || Boolean(base?.disputed),
			answered: answeredBy(s, base),
			...(tools ? { tools } : {}),
			...(look ? { look } : {}),
			...(surveyOnly(s, base) ? { survey_only: true } : {}),
		},
	};
}

function speech(
	breakdown: Obj,
	resultLines: readonly unknown[],
): RecordSpeechLine[] {
	const sp = obj(breakdown.speech);
	const out: RecordSpeechLine[] = [];
	if (sp?.ok === true)
		for (const l of arr(sp.lines)) {
			const o = obj(l);
			const start = us(o?.start);
			const end = us(o?.end);
			const text = str(o?.text);
			if (!o || start === null || end === null || end <= start || !text)
				continue;
			out.push({
				start_us: start,
				end_us: end,
				text,
				emotion: str(o.emotion),
				lang: str(o.lang),
				timing: str(o.timing),
			});
		}
	// a job result keeps the lines Fishcut already turned into 전사 notes (µs)
	else
		for (const l of resultLines) {
			const o = obj(l);
			const start = num(o?.start_us);
			const end = num(o?.end_us);
			const text = str(o?.text);
			if (start !== null && end !== null && text)
				out.push({
					start_us: start,
					end_us: end,
					text,
					emotion: null,
					lang: null,
					timing: null,
				});
		}
	return out.sort((a, b) => a.start_us - b.start_us);
}

export interface AnalysisRecordInput {
	/** rea-video's `breakdown.json`. */
	readonly breakdown: unknown;
	/** `analysis.music_recognition` of a job result (곡 인식), when it ran. */
	readonly music_recognition?: unknown;
	/** `lines` of a job result (µs), used only when the breakdown holds no speech. */
	readonly lines?: readonly unknown[];
}

/** The record of a `breakdown.json` object. Throws when it is not a rea-video breakdown. */
export function buildAnalysisRecord(
	input: AnalysisRecordInput,
): AnalysisRecord {
	const breakdown = obj(input.breakdown);
	if (!breakdown || !Array.isArray(breakdown.shots))
		throw new Error("not a rea-video breakdown: no shots list");
	const source = obj(breakdown.source);
	const summary = obj(breakdown.summary);
	const duration =
		us(source?.duration) ??
		us(summary?.duration) ??
		us(obj(breakdown.audio)?.duration);
	if (duration === null)
		throw new Error("not a rea-video breakdown: no duration");
	const shotObjs = read(breakdown.shots, obj);
	const packaging = obj(breakdown.packaging);
	const cues = read(packaging?.text_cues, (c, i) => {
		const o = obj(c);
		return o ? captionFromCue(o, i) : null;
	});
	const step = num(obj(packaging?.ocr)?.step_s) ?? 0.5;
	const audio = obj(breakdown.audio);
	// no sound track: there is nothing to hear, which is an answer
	const silent = audio?.has_audio === false;
	const lines = speech(breakdown, input.lines ?? []);
	const captions = cues.length > 0 ? cues : captionsFromItems(shotObjs, step);
	return {
		schema: ANALYSIS_RECORD_SCHEMA,
		provider: "rea-video",
		provider_version: str(obj(breakdown.tool)?.version),
		source: {
			duration_us: duration,
			width: num(source?.width),
			height: num(source?.height),
			fps: num(source?.fps),
		},
		shots: shotObjs
			.map((s, i) => shot(s, i, us(shotObjs[i + 1]?.start) ?? duration))
			.filter((s) => s !== null),
		captions: captions.sort((a, b) => a.start_us - b.start_us),
		sfx: sfx(breakdown),
		music: music(breakdown, input.music_recognition),
		speech: lines,
		analyzed: {
			speech: silent || obj(breakdown.speech)?.ok === true || lines.length > 0,
			sound: silent || obj(audio?.music) !== undefined,
		},
	};
}

function isJobResult(v: Obj): boolean {
	return obj(v.analysis) !== undefined && !Array.isArray(v.shots);
}

/**
 * The record of a reference's analysis. `source` is a 분석 묶음 folder (`analysis/references/<id>/rea-video/`), a
 * `breakdown.json` object, or a `reference.analyze` job result (its `analysis` holds only some of the breakdown:
 * summary, shots, audio, packaging, but not the per-frame speech, so its `lines` fill in the speech). Returns
 * undefined for a folder without `breakdown.json`; throws for a file that is not a rea-video breakdown.
 */
export function readAnalysisRecord(
	source: string | object,
): AnalysisRecord | undefined {
	if (typeof source === "string") {
		const file = join(source, BREAKDOWN_FILE);
		if (!existsSync(file)) return undefined;
		return buildAnalysisRecord({
			breakdown: JSON.parse(readFileSync(file, "utf8")),
		});
	}
	const o = obj(source) ?? {};
	if (isJobResult(o)) {
		const a = obj(o.analysis) as Obj;
		return buildAnalysisRecord({
			breakdown: {
				schema: "rea_video.breakdown.v1",
				tool: { version: str(obj(a.metadata)?.version) },
				source: {},
				summary: a.summary,
				shots: a.shots,
				audio: a.audio,
				packaging: a.packaging,
			},
			music_recognition: a.music_recognition,
			lines: arr(o.lines),
		});
	}
	return buildAnalysisRecord({ breakdown: o });
}
