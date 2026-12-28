// Script and word-timing commands. The script (lines -> words) is what narration is made from; word times
// come from alignment; segments bound to words (`anchors`) follow those times and become "measured".
import {
	byStart,
	endOf,
	mapSegments,
	newId,
	type ScriptLine,
	type ScriptWord,
	type Segment,
	SPEAKER,
	type Timing,
	type VideoDocument,
	type WordAnchor,
} from "../document/index.ts";
import { defined, type Json } from "../kernel/index.ts";
import { sourceTime } from "../planner/speed.ts";
import { estimateWordTimes } from "../providers/speech/estimate.ts";
import { frameTrackRoles } from "../templates/index.ts";
import { followCardLine } from "./card-follow.ts";
import { CommandHandler } from "./command.ts";
import {
	endedAfter,
	locateSegment,
	locateTrack,
	markEdited,
	setTrack,
	updateSegment,
	withMovedAnchors,
	without,
} from "./edit.ts";
import { Params } from "./params.ts";
import { placeSegments } from "./timeline.ts";
import { badParam, type CommandContext, fail, notFound } from "./types.ts";

/** Split a line into words at whitespace (the default when a caller gives no words). */
export function splitWords(text: string): string[] {
	return text.split(/\s+/).filter(Boolean);
}

export class SetScriptCommand extends CommandHandler {
	readonly type = "script.set";
	readonly description =
		"Replace the script lines; words default to the line split at spaces. A word with the same id and text keeps its measured time. A segment bound to a word that is gone or changed follows its line: it is bound to the word at the same place in the line with the same id (first stays first, last stays last). A title card that was bound to the first line with words after its title line follows whatever line is there now (#1953); one bound to another line stays";
	readonly params = {
		lines:
			"[{id?, text, words?: [{id?, text}], speaker?}] in reading order (ids are generated when missing; speaker picks the line's voice)",
	};

	run(doc: VideoDocument, p: Params, _ctx: CommandContext): VideoDocument {
		const raw = p.raw("lines");
		p.done();
		if (!Array.isArray(raw)) badParam("lines", "lines must be a list");
		const old = new Map(
			doc.script.lines.flatMap((l) => l.words).map((w) => [w.id, w]),
		);
		const lines: ScriptLine[] = (raw as Json[]).map((value, i) =>
			readLine(
				new Params(value, `params.lines[${i}]`),
				old,
				`params.lines[${i}]`,
			),
		);
		const next = rebindToLines(
			{ ...doc, script: { ...doc.script, lines } },
			doc.script.lines,
		);
		return followCardLine(doc, next);
	}
}

/**
 * Set or remove one reading of this video (glossary 이 영상의 읽기, #2168): how the voice model is given a written
 * word, phrase, or number with its unit, over the reading dictionary and the user's own. The reading is in the
 * document (`script.readings`, a Fishcut-only record that rides in the CapCut namespace file), so it is one undoable entry
 * and the narration made from the script reads it.
 */
export class SetReadingCommand extends CommandHandler {
	readonly type = "script.set_reading";
	readonly description =
		"Set how one written word, phrase or number with its unit is spoken in this video (the voice model is given the spoken form), or remove the reading when spoken is absent. A written form is matched ignoring case and runs of spaces; setting it again replaces the earlier reading. The script lines and their word times do not change, the narration is made again for the lines that read the word";
	readonly params = {
		written:
			'the written form as it stands in the script, e.g. "24시간" (a stretch the reading rules matched, not its particle: "24시간을" is "24시간")',
		spoken:
			"how it is spoken, one line; omit to remove this video's reading of the written form",
	};

	run(doc: VideoDocument, p: Params, _ctx: CommandContext): VideoDocument {
		const written = p.string("written").trim();
		const raw = p.raw("spoken");
		p.done();
		const oneLine = (value: string, path: string) => {
			if (value.trim() === "" || /[\r\n]/u.test(value))
				fail("bad_params", path, "must be one non-empty line");
		};
		oneLine(written, "params.written");
		if (raw !== undefined && raw !== null && typeof raw !== "string")
			badParam("spoken", "spoken must be a string");
		const spoken = typeof raw === "string" ? raw.trim() : undefined;
		if (spoken !== undefined) oneLine(spoken, "params.spoken");
		const key = (s: string) => s.trim().toLowerCase().split(/\s+/).join(" ");
		const rest = (doc.script.readings ?? []).filter(
			(r) => key(r.written) !== key(written),
		);
		const readings =
			spoken === undefined ? rest : [...rest, { written, spoken }];
		const { readings: _old, ...script } = doc.script;
		return {
			...doc,
			script: readings.length > 0 ? { ...script, readings } : script,
		};
	}
}

/** Where a word was: its line, its index, the line's word count and its text. */
interface WordPlace {
	readonly line: string;
	readonly text: string;
	readonly index: number;
	readonly count: number;
}

/**
 * Anchors whose word is gone or has other text after a script change follow their line (#682: a translated line
 * has other words, and `<line>.w3` may now be a middle word): the word at the same relative place in the new line
 * with the same id. The first word's start stays on the first
 * word and the last word's end on the last word. An anchor whose line is gone too stays as it is, so the result
 * check rejects it (dangling_ref).
 */
function rebindToLines(
	doc: VideoDocument,
	before: readonly ScriptLine[],
): VideoDocument {
	const now = new Map<string, string>();
	const lines = new Map<string, readonly ScriptWord[]>();
	for (const l of doc.script.lines) {
		lines.set(l.id, l.words);
		for (const w of l.words) now.set(w.id, w.text);
	}
	const places = new Map<string, WordPlace>();
	for (const l of before)
		l.words.forEach((w, index) => {
			places.set(w.id, {
				line: l.id,
				text: w.text,
				index,
				count: l.words.length,
			});
		});
	const follow = (a: WordAnchor | undefined): WordAnchor | undefined => {
		if (!a) return a;
		const place = places.get(a.word_id);
		if (!place || now.get(a.word_id) === place.text) return a;
		const words = place && lines.get(place.line);
		if (!words || words.length === 0) return a;
		const last = words.length - 1;
		let index: number;
		if (a.edge === "start" && place.index === 0) index = 0;
		else if (a.edge === "end" && place.index === place.count - 1) index = last;
		else if (place.count === 1) index = a.edge === "start" ? 0 : last;
		else index = Math.round((place.index / (place.count - 1)) * last);
		const word = words[index];
		return word ? { ...a, word_id: word.id } : a;
	};
	return mapSegments(doc, (s) => withMovedAnchors(s, follow));
}

/** One script line from params {id?, text, words?}; a word with the same id and text keeps its measured time. */
function readLine(
	lp: Params,
	old: ReadonlyMap<string, ScriptWord>,
	path: string,
): ScriptLine {
	const id = lp.optString("id") ?? newId("ln");
	const text = lp.text("text");
	const given = lp.raw("words");
	const speaker = lp.optString("speaker");
	lp.done();
	if (speaker !== undefined && !SPEAKER.test(speaker))
		fail(
			"bad_params",
			`${path}.speaker`,
			"a speaker id is lowercase letters, digits and '-' (like clawd)",
		);
	let words: ScriptWord[];
	if (given === undefined)
		words = splitWords(text).map((t, k) => ({
			id: `${id}.w${k + 1}`,
			text: t,
		}));
	else {
		if (!Array.isArray(given))
			fail("bad_params", `${path}.words`, "words must be a list");
		words = (given as Json[]).map((w, k) => {
			const wp = new Params(w, `${path}.words[${k}]`);
			const word = {
				id: wp.optString("id") ?? `${id}.w${k + 1}`,
				text: wp.string("text"),
			};
			wp.done();
			return word;
		});
	}
	words = words.map((w) => {
		const prev = old.get(w.id);
		return prev && prev.text === w.text && prev.start_us !== undefined
			? prev
			: w;
	});
	return { id, text, words, ...defined({ speaker }) };
}

/** True when some script word has a measured time (the narration was aligned). */
export function hasMeasuredWords(doc: VideoDocument): boolean {
	return doc.script.lines.some((l) =>
		l.words.some((w) => w.start_us !== undefined),
	);
}

interface EstimateOptions {
	readonly language: string;
	readonly rate?: number;
	readonly start_us?: number;
}

/**
 * Planned timing (#690): segments bound to script words go to the words' estimated times (estimateWordTimes,
 * the same counter as the tempo fit) and stay `estimated`. Measured and hand-edited segments stay.
 */
export function layOutEstimated(
	doc: VideoDocument,
	ctx: CommandContext,
	options: EstimateOptions,
): VideoDocument {
	const times = estimateWordTimes(
		doc.script.lines,
		options.language,
		options.rate,
		options.start_us ?? 0,
	);
	return putRetimed(
		doc,
		(s) =>
			s.timing === "measured" || !s.anchors
				? s
				: retimeAnchored(
						s,
						times,
						ctx.kinds.get(s.kind)?.timed ?? false,
						"estimated",
					),
		ctx,
	);
}

/**
 * `doc` with every segment `retime` changed put back in time order. On an audio track that is not a frame's own (the
 * frame's sound effect track is) a sound that would now overlap another goes onto another audio track
 * (`placeSegments`) instead of failing the whole alignment (decision 2026-11-23, #1626). On a visual track a video
 * bound at its start gives way to the segment after it, or follows it again (`fitVideos`, #1755). Other tracks keep
 * the overlap check.
 */
function putRetimed(
	doc: VideoDocument,
	retime: (s: Segment) => Segment,
	ctx: CommandContext,
): VideoDocument {
	let next = doc;
	const roles = frameTrackRoles(doc);
	for (const track of doc.tracks) {
		const changed = new Map<string, Segment>();
		for (const s of track.segments) {
			const moved = retime(s);
			if (moved !== s) changed.set(s.id, moved);
		}
		if (changed.size === 0) continue;
		const role = roles.get(track.id);
		if (track.type === "audio" && (role === undefined || role === "sfx")) {
			next = placeSegments(next, track.id, changed);
			continue;
		}
		const { index, track: now } = locateTrack(next, track.id);
		let segments = now.segments
			.map((s) => changed.get(s.id) ?? s)
			.sort(byStart);
		if (track.type === "visual")
			segments = fitVideos(next, now.segments, segments, ctx);
		next = setTrack(next, index, { ...now, segments });
	}
	return next;
}

/** A video that follows its start word and is not a sound: the only kind that gives way to its neighbour (#1755). */
function followsItsStart(s: Segment, ctx: CommandContext): boolean {
	return (
		(ctx.kinds.get(s.kind)?.timed ?? false) &&
		s.source !== undefined &&
		s.anchors?.start !== undefined
	);
}

/**
 * Length of the asset a segment plays from, when the kind knows it. A video is extended only up to this, not up to
 * the one frame past it that the document check allows.
 */
function assetLength(
	doc: VideoDocument,
	s: Segment,
	ctx: CommandContext,
): number | undefined {
	const asset = doc.assets.find((m) => m.id === s.asset_id);
	const length = asset && ctx.kinds.get(asset.kind)?.assetDuration(asset);
	return typeof length === "number" ? length : undefined;
}

/**
 * `s` lasting `room` µs when its asset has enough left after its range (it is only played on at the same speed,
 * never past the asset's end), else the longest length that fits, else as it is.
 */
function extendedInto(s: Segment, room: number, length: number): Segment {
	if (sourceTime(s, room) <= length) return endedAfter(s, room);
	let fits = s.duration_us;
	let over = room;
	while (over - fits > 1) {
		const mid = Math.floor((fits + over) / 2);
		if (sourceTime(s, mid) <= length) fits = mid;
		else over = mid;
	}
	return fits > s.duration_us ? endedAfter(s, fits) : s;
}

/**
 * A video bound at its start follows its word and keeps its length (`retimeAnchored`), so after a new alignment it
 * can run into the segment after it, or leave a gap where it used to touch that segment (#1755). On a visual track:
 *
 * - it ends where the next segment starts, the asset range ending at the same speed (the end-edge trim,
 *   `endedAfter`), whenever it would overlap that segment. Its start stays, so a segment that would then have no
 *   length (the next one starts at or before it) still fails the document check;
 * - it is extended to the next segment's start, as far as its asset goes, when it touched that same segment before.
 *   A length a person set (`edited.duration_us`, `edited.source`) is not extended: the gap is the lesser harm.
 *   Shortening is not optional, so it also takes a person's length.
 *
 * The `edited` markers stay as they were: this is the alignment's doing, not a person's trim, and a mark would hold
 * the length against the next alignment. `before` and `after` are the track's segments before and after `retime`.
 */
function fitVideos(
	doc: VideoDocument,
	before: readonly Segment[],
	after: readonly Segment[],
	ctx: CommandContext,
): Segment[] {
	const touched = new Map<string, string>();
	const was = [...before].sort(byStart);
	for (let i = 0; i + 1 < was.length; i++) {
		const a = was[i] as Segment;
		const b = was[i + 1] as Segment;
		if (endOf(a) === b.at_us) touched.set(a.id, b.id);
	}
	const fitted = after.slice();
	for (let i = 0; i + 1 < fitted.length; i++) {
		const a = fitted[i] as Segment;
		const b = fitted[i + 1] as Segment;
		if (!followsItsStart(a, ctx) || b.at_us <= a.at_us) continue;
		const end = endOf(a);
		if (end > b.at_us) fitted[i] = endedAfter(a, b.at_us - a.at_us);
		else if (
			end < b.at_us &&
			touched.get(a.id) === b.id &&
			!a.edited?.duration_us &&
			!a.edited?.source
		) {
			const length = assetLength(doc, a, ctx);
			if (length !== undefined)
				fitted[i] = extendedInto(a, b.at_us - a.at_us, length);
		}
	}
	return fitted;
}

const ESTIMATE_PARAMS = {
	language:
		"Script language for the syllable count (default: the document's language, else ko)",
	rate: "Syllables per second (default: the language rule in providers/speech/rules.json)",
	start_us: "Where the first line starts (default 0)",
};

function readEstimate(p: Params, doc: VideoDocument): EstimateOptions {
	const language = p.optString("language") ?? doc.language ?? "ko";
	const rate = p.has("rate") ? p.number("rate") : undefined;
	const start_us = p.optInt("start_us");
	if (rate !== undefined && rate <= 0) badParam("rate", "rate must be above 0");
	return { language, ...defined({ rate, start_us }) };
}

export class EstimateTimesCommand extends CommandHandler {
	readonly type = "script.estimate";
	readonly description =
		"Before narration: lay out segments bound to script words (anchors) at estimated times; they stay estimated. Rejected once words are measured (use speech.align)";
	readonly params = ESTIMATE_PARAMS;

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const options = readEstimate(p, doc);
		p.done();
		if (hasMeasuredWords(doc))
			fail(
				"conflict",
				"params",
				"the script has measured word times (the narration is aligned); run speech.align after changing the narration",
			);
		return layOutEstimated(doc, ctx, options);
	}
}

export class InsertLineCommand extends CommandHandler {
	readonly type = "script.insert_line";
	readonly description =
		"Insert one script line after another (or first). With planned timing (no measured words) the bound segments are laid out again at estimated times, so later lines move by the new line's length (#690). A title card that was bound to the first line with words after its title line follows the new line when it is inserted there (#1953)";
	readonly params = {
		after: "Line id to insert after; null inserts first; absent appends",
		id: "Optional line id",
		text: "Line text",
		words: "Optional [{id?, text}] (default: split at spaces)",
		speaker: "Optional speaker id (picks the line's voice)",
		...ESTIMATE_PARAMS,
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const has = p.has("after");
		const after = has ? p.raw("after") : undefined;
		if (after !== undefined && after !== null && typeof after !== "string")
			badParam("after", "after must be a line id or null");
		const line = readLine(
			new Params(
				{
					...defined({ id: p.optString("id") }),
					text: p.text("text"),
					...defined({
						words: p.raw("words"),
						speaker: p.optString("speaker"),
					}),
				},
				"params",
			),
			new Map(),
			"params",
		);
		const options = readEstimate(p, doc);
		p.done();
		const lines = [...doc.script.lines];
		let index = lines.length;
		if (after === null) index = 0;
		else if (typeof after === "string") {
			const i = lines.findIndex((l) => l.id === after);
			if (i < 0) notFound("after", `script line "${after}" does not exist`);
			index = i + 1;
		}
		lines.splice(index, 0, line);
		const next = followCardLine(doc, {
			...doc,
			script: { ...doc.script, lines },
		});
		return hasMeasuredWords(doc) ? next : layOutEstimated(next, ctx, options);
	}
}

export interface WordTimes {
	readonly start_us: number;
	readonly end_us: number;
}

/** The measured times of the script's words, by word id. */
export function measuredWordTimes(
	lines: readonly ScriptLine[],
): Map<string, WordTimes> {
	const times = new Map<string, WordTimes>();
	for (const { id, start_us, end_us } of lines.flatMap((l) => l.words))
		if (start_us !== undefined && end_us !== undefined)
			times.set(id, { start_us, end_us });
	return times;
}

function edgeTime(
	a: WordAnchor,
	times: ReadonlyMap<string, WordTimes>,
): number | undefined {
	const t = times.get(a.word_id);
	if (!t) return undefined;
	return (a.edge === "start" ? t.start_us : t.end_us) + a.offset_us;
}

/**
 * A segment bound to words, moved to the words' measured times. Timed kinds (audio, video) only shift, so
 * their speed stays; other kinds take both edges when both are bound. Fields a person edited stay.
 */
export function retimeAnchored(
	segment: Segment,
	times: ReadonlyMap<string, WordTimes>,
	timed: boolean,
	timing: Timing = "measured",
): Segment {
	const anchors = segment.anchors;
	if (!anchors || (!anchors.start && !anchors.end)) return segment;
	const start = anchors.start && edgeTime(anchors.start, times);
	const end = anchors.end && edgeTime(anchors.end, times);
	if (
		(anchors.start && start === undefined) ||
		(anchors.end && end === undefined)
	)
		return segment;
	const edited = segment.edited ?? {};
	let at = segment.at_us;
	let duration = segment.duration_us;
	if (start !== undefined && end !== undefined && !timed) {
		at = start;
		duration = end - start;
	} else if (start !== undefined) at = start;
	else if (end !== undefined) at = end - duration;
	if (edited.at_us) at = segment.at_us;
	if (edited.duration_us) duration = segment.duration_us;
	let next: Segment = { ...segment };
	if (at !== segment.at_us || duration !== segment.duration_us) {
		next = {
			...(duration === segment.duration_us
				? next
				: without(next, "source_clock")),
			at_us: Math.max(0, Math.round(at)),
			duration_us: Math.max(1, Math.round(duration)),
		};
		if (next.keyframes && next.duration_us < segment.duration_us)
			next = clipKeyframes(next);
	}
	if (!edited.timing && next.timing !== timing) next = { ...next, timing };
	return next;
}

/** Keyframes past a shortened segment's end are dropped (they could no longer play); a column left empty goes. */
export function clipKeyframes(segment: Segment): Segment {
	const columns = Object.entries(segment.keyframes ?? {})
		.map(
			([prop, list]) =>
				[prop, list.filter((k) => k.at_us <= segment.duration_us)] as const,
		)
		.filter(([, kept]) => kept.length > 0);
	return columns.length > 0
		? { ...segment, keyframes: Object.fromEntries(columns) }
		: without(segment, "keyframes");
}

export class SetWordTimesCommand extends CommandHandler {
	readonly type = "script.set_word_times";
	readonly description =
		"Set measured start/end times of script words; segments bound to those words (anchors) follow and become measured. A sound that would then overlap another on its audio track goes onto another audio track. On a visual track a video bound at its start ends where the next segment starts when it would overlap it, and is extended to that start (as far as its asset goes) when it touched that segment before";
	readonly params = {
		times: "[{word_id, start_us, end_us}] timeline times",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const raw = p.raw("times");
		p.done();
		if (!Array.isArray(raw)) badParam("times", "times must be a list");
		const times = new Map<string, WordTimes>();
		(raw as Json[]).forEach((value, i) => {
			const tp = new Params(value, `params.times[${i}]`);
			const id = tp.string("word_id");
			const t = { start_us: tp.int("start_us"), end_us: tp.int("end_us") };
			tp.done();
			times.set(id, t);
		});
		const known = new Set<string>();
		const lines = doc.script.lines.map((line) => {
			if (!line.words.some((w) => times.has(w.id))) return line;
			return {
				...line,
				words: line.words.map((w) => {
					known.add(w.id);
					const t = times.get(w.id);
					return t ? { ...w, ...t } : w;
				}),
			};
		});
		for (const id of times.keys())
			if (!known.has(id))
				notFound("times", `script word "${id}" does not exist`);
		// every measured word counts for anchors, not only the ones in this call
		const all = measuredWordTimes(lines);
		return putRetimed(
			{ ...doc, script: { ...doc.script, lines } },
			(s) => {
				const touches =
					(s.anchors?.start && times.has(s.anchors.start.word_id)) ||
					(s.anchors?.end && times.has(s.anchors.end.word_id));
				if (!touches) return s;
				return retimeAnchored(s, all, ctx.kinds.get(s.kind)?.timed ?? false);
			},
			ctx,
		);
	}
}

function readAnchor(p: Params, key: string): WordAnchor | null | undefined {
	const raw = p.raw(key);
	if (raw === null || !p.has(key)) return raw as null | undefined;
	const a = p.nested(key);
	const anchor = {
		word_id: a.string("word_id"),
		edge: a.oneOf("edge", ["start", "end"] as const),
		offset_us: a.optInt("offset_us") ?? 0,
	};
	a.done();
	return anchor;
}

export class SetAnchorsCommand extends CommandHandler {
	readonly type = "segment.set_anchors";
	readonly description =
		"Bind a segment's start and/or end to a script word edge and move it there now when the word has a measured time (null removes the binding)";
	readonly params = {
		segment_id: "Segment to bind",
		start: "{word_id, edge: start|end, offset_us?} or null",
		end: "{word_id, edge: start|end, offset_us?} or null",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const start = readAnchor(p, "start");
		const end = readAnchor(p, "end");
		p.done();
		const cur = loc.segment.anchors ?? {};
		const next: { start?: WordAnchor; end?: WordAnchor } = { ...cur };
		if (start === null) delete next.start;
		else if (start) next.start = start;
		if (end === null) delete next.end;
		else if (end) next.end = end;
		let segment: Segment =
			next.start || next.end
				? { ...loc.segment, anchors: next }
				: without(loc.segment, "anchors");
		// Binding moves the segment now (#1043): to the bound words' measured times, when every bound word has one.
		if (segment.anchors) {
			const times = measuredWordTimes(doc.script.lines);
			const timed = ctx.kinds.get(segment.kind)?.timed ?? false;
			const { start: bindStart, end: bindEnd } = segment.anchors;
			const s0 = bindStart && edgeTime(bindStart, times);
			const e0 = bindEnd && edgeTime(bindEnd, times);
			if (s0 !== undefined && e0 !== undefined && !timed && e0 <= s0)
				badParam(
					"end",
					`the end anchor (${Math.round(e0)}us) is not after the start anchor (${Math.round(s0)}us); the segment would have no length`,
				);
			// a person's earlier edits do not hold back an explicit binding, so the move runs without them
			const edited = segment.edited;
			const usable = defined({
				start: s0 === undefined ? undefined : bindStart,
				end: e0 === undefined ? undefined : bindEnd,
			});
			// an anchor whose word has no time yet does not stop the other edge from moving
			const moved = {
				...retimeAnchored(
					{ ...without(segment, "edited"), anchors: usable },
					times,
					timed,
					segment.timing ?? "measured",
				),
				anchors: segment.anchors,
			};
			segment = edited ? { ...moved, edited } : moved;
		}
		segment = markEdited(segment, ctx.actor, ["anchors"]);
		return updateSegment(doc, loc, segment);
	}
}
