// Subtitles made from timed cues (glossary 자동 자막, 자막 파일): the words a recording says (job `captions.generate`,
// apps/server) or the cues of a subtitle file a person picks (the editor's 자막 파일 panel). One builder turns cues into
// the commands both send, so a cue becomes the same subtitle segment whoever makes it: a text segment with the
// subtitle look on a track named 자막 (the frame's subtitle preset and place in a frame project). The track and
// preset names here are the editor's too (its 글자 and 자막 buttons put text on the same tracks).
import type { Track, VideoDocument } from "../document/index.ts";
import { defined, type Json } from "../kernel/index.ts";
import { frameAtUs, frameStartUs } from "../planner/time.ts";
import {
	findPreset,
	frameForCanvas,
	frameOfDocument,
	round6,
	toUnitY,
} from "./catalog.ts";
import { chunkWords, type TimedWord } from "./subtitles.ts";

/** Name of the track subtitle segments go on (a frame's subtitle track has it too). */
export const SUBTITLE_TRACK_NAME = "자막";
/** Name of the text track (glossary 글자 트랙): the editor's 글자 segments go on it, above the picture tracks. */
export const TEXT_TRACK_NAME = "글자";
/** Text style preset of a subtitle outside a frame project (white words on a black box). */
export const SUBTITLE_PRESET_ID = "letterbox.subtitle";
/** Centre height (-1..1) of a subtitle outside a frame project: the lower third. */
export const SUBTITLE_Y = 0.7;

/**
 * The look fields of a text style preset (glossary 글자 서식 프리셋): what the editor's preset grid changes: colour,
 * outline, box, 그림자 and 글자 발광. Size, font, spacing and wrap width stay as the person set them (CapCut식).
 */
export const TEXT_LOOK_FIELDS = [
	"color",
	"stroke_color",
	"stroke_width",
	"background",
	"background_pad_x",
	"background_pad_y",
	"background_radius",
	"shadow_color",
	"shadow_blur",
	"shadow_distance",
	"shadow_angle",
	"glow_color",
	"glow_size",
] as const;

/** The look a text has with no preset (the grid's 없음): white words, no outline, no box, no shadow, no glow. */
export const PLAIN_TEXT_LOOK: { readonly [field: string]: Json } = {
	color: "#FFFFFF",
	stroke_width: 0,
	stroke_color: null,
	background: null,
	background_pad_x: null,
	background_pad_y: null,
	background_radius: null,
	shadow_color: null,
	shadow_blur: null,
	shadow_distance: null,
	shadow_angle: null,
	glow_color: null,
	glow_size: null,
	style_preset: null,
};

/** One subtitle to place: its words and its time on the timeline. */
export interface Cue {
	readonly text: string;
	readonly start_us: number;
	readonly end_us: number;
}

/**
 * How heard words become cues: the chunk limits, and the pause that always starts a new cue. A run may also bound a
 * cue's characters (`cuesFromWords`' `maxChars`, the job's `max_chars`, #1716): `chunkWords` takes it with these.
 */
export const CAPTION_RULES = {
	max_words: 5,
	target_us: 1_500_000,
	/** A cue never spans a pause this long between two words. */
	pause_us: 700_000,
	/** A cue may run on past its last word into a gap shorter than this (it then ends where the next starts). */
	hold_us: 300_000,
} as const;

/** A word that ends a sentence (its cue ends with it). */
const SENTENCE_END = /[.?!。？！…]["'”’)\]]*$/u;

/** A word heard on the timeline (timeline times, not the file's). */
export interface HeardWordAt {
	readonly text: string;
	readonly start_us: number;
	readonly end_us: number;
}

/** A heard word that has something to show: a letter or a digit. */
const SPOKEN = /[\p{L}\p{N}]/u;

/**
 * Cues from heard words: split at pauses (`CAPTION_RULES.pause_us`) and sentence ends, then chunked like
 * `subtitles.build` (at most
 * `max_words` words, about `target_us`, no wider than the subtitle box at the look's size, and at most `maxChars`
 * characters when given: a word longer than that is a cue of its own).
 */
export function cuesFromWords(
	doc: VideoDocument,
	words: readonly HeardWordAt[],
	look: SubtitleLook = subtitleLook(doc),
	options: { readonly maxChars?: number } = {},
): Cue[] {
	const sorted = words
		// a "word" with no letter or digit (a lone "." the recogniser heard in noise) says nothing on screen
		.filter((w) => SPOKEN.test(w.text) && w.end_us > w.start_us)
		.slice()
		.sort((a, b) => a.start_us - b.start_us);
	const runs: TimedWord[][] = [];
	let run: TimedWord[] = [];
	sorted.forEach((w, i) => {
		const prev = run.at(-1);
		// a cue ends at a long pause and after a sentence's last word
		if (
			prev &&
			(w.start_us - prev.end_us >= CAPTION_RULES.pause_us ||
				SENTENCE_END.test(prev.text))
		) {
			runs.push(run);
			run = [];
		}
		run.push({
			id: `w${i}`,
			text: w.text.trim(),
			start_us: w.start_us,
			end_us: w.end_us,
		});
	});
	if (run.length > 0) runs.push(run);
	const chunks = runs.flatMap((r) =>
		chunkWords(r, {
			max_words: CAPTION_RULES.max_words,
			target_us: CAPTION_RULES.target_us,
			max_width_px: look.maxWidthPx,
			font_size: look.fontSize,
			...(options.maxChars !== undefined
				? { max_chars: options.maxChars }
				: {}),
		}),
	);
	return chunks.map((c, k) => {
		const first = c[0] as TimedWord;
		const last = c.at(-1) as TimedWord;
		const next = chunks[k + 1]?.[0]?.start_us;
		const end =
			next !== undefined && next - last.end_us < CAPTION_RULES.hold_us
				? next
				: last.end_us;
		return {
			text: c.map((w) => w.text).join(" "),
			start_us: first.start_us,
			end_us: Math.max(end, first.start_us + 1),
		};
	});
}

/** `HH:MM:SS,mmm` (or `.mmm`, or without hours) in µs; undefined when it is not a time. */
function cueTime(s: string): number | undefined {
	const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})$/.exec(s.trim());
	if (!m) return undefined;
	const [h, min, sec, frac] = [m[1] ?? "0", m[2], m[3], m[4]] as string[];
	const ms = Number((frac as string).padEnd(3, "0"));
	return (
		((Number(h) * 60 + Number(min)) * 60 + Number(sec)) * 1_000_000 + ms * 1000
	);
}

/**
 * The cues of an SRT subtitle file (WebVTT's cue blocks read the same): a block is an optional number line, a
 * `start --> end` line and the text lines. Tags (`<i>`, `{\an8}`) are dropped; blocks without a valid time or text
 * are skipped. Sorted by start.
 */
export function parseSrt(text: string): Cue[] {
	const cues: Cue[] = [];
	const blocks = text
		.replace(/^﻿/, "")
		.replace(/\r\n?/g, "\n")
		.split(/\n\s*\n/);
	for (const block of blocks) {
		const lines = block.split("\n").filter((l) => l.trim() !== "");
		const at = lines.findIndex((l) => l.includes("-->"));
		if (at < 0) continue;
		const [from, to] = (lines[at] as string).split("-->");
		const start = cueTime(from ?? "");
		// WebVTT puts cue settings after the end time
		const end = cueTime((to ?? "").trim().split(/\s+/)[0] ?? "");
		const words = lines
			.slice(at + 1)
			.map((l) =>
				l
					.replace(/<[^>]*>/g, "")
					.replace(/\{\\[^}]*\}/g, "")
					.trim(),
			)
			.filter((l) => l !== "")
			.join("\n");
		if (start === undefined || end === undefined || end <= start) continue;
		if (words === "") continue;
		cues.push({ text: words, start_us: start, end_us: end });
	}
	return cues.sort((a, b) => a.start_us - b.start_us);
}

/** What a new subtitle segment is made of: its text asset's look, its place, and the size its cues are chunked at. */
export interface SubtitleLook {
	readonly props: { readonly [key: string]: Json };
	readonly y: number;
	/** Centre x (-1..1); the segment keeps the default (the middle) when absent. */
	readonly x?: number;
	readonly fontSize: number;
	readonly maxWidthPx: number;
	/**
	 * The CapCut fields of the text asset of a subtitle saying `text` (a draft project's caption seed,
	 * packages/core/capcut `draftSubtitleLook`); a Fishcut project's subtitle has none.
	 */
	readonly capcut?: (text: string, assetId: string) => Json;
}

/**
 * What a 자동 자막 run may change of the subtitle look (#1716): only what a CapCut draft's caption holds too, so two runs
 * can give two speakers two looks in either kind of project. Core units: colours `#RRGGBB`, sizes in canvas px, the
 * place in -1..1 (y down).
 */
export interface SubtitleLookChange {
	readonly color?: string;
	readonly font_size?: number;
	readonly stroke_color?: string;
	readonly stroke_width?: number;
	readonly x?: number;
	readonly y?: number;
}

/** The fields of `SubtitleLookChange`, in the order a job's params name them. */
export const SUBTITLE_LOOK_CHANGES = [
	"color",
	"font_size",
	"stroke_color",
	"stroke_width",
	"x",
	"y",
] as const;

/** A look with a run's changes: the text fields go on the asset, the place on the segment, the size also chunks. */
export function changedLook(
	look: SubtitleLook,
	change: SubtitleLookChange,
): SubtitleLook {
	const { color, font_size, stroke_color, stroke_width, x, y } = change;
	const text = defined({ color, font_size, stroke_color, stroke_width });
	return {
		...look,
		props: { ...look.props, ...text },
		...defined({ fontSize: font_size, x, y }),
	};
}

/** The look and place of a new subtitle: the frame's subtitle preset and box in a frame project, else the default. */
export function subtitleLook(doc: VideoDocument): SubtitleLook {
	const base = frameOfDocument(doc);
	const frame = base ? frameForCanvas(base, doc.canvas) : undefined;
	const box = frame?.regions.subtitle;
	const preset = findPreset(frame?.subtitle?.preset ?? SUBTITLE_PRESET_ID, doc);
	const props: { readonly [key: string]: Json } = preset
		? { ...preset.props, style_preset: preset.id }
		: {};
	const fontSize = Number(props.font_size ?? 58);
	const maxWidth = Number(props.max_width ?? 0.85);
	return {
		props,
		y: frame && box ? round6(toUnitY(frame, box.center_y)) : SUBTITLE_Y,
		fontSize,
		maxWidthPx: box?.max_width ?? maxWidth * doc.canvas.width,
	};
}

/** The subtitle tracks of a document: visual tracks named 자막, top first. */
export function subtitleTracks(doc: VideoDocument): Track[] {
	return doc.tracks
		.filter((t) => t.type === "visual" && t.name === SUBTITLE_TRACK_NAME)
		.sort((a, b) => (b.layer ?? 0) - (a.layer ?? 0));
}

/** A command of a caption plan, as JSON (the editor and the job send it as is). */
export interface CaptionCommand {
	readonly type: string;
	readonly params: { readonly [key: string]: Json };
}

export interface CaptionPlan {
	readonly commands: CaptionCommand[];
	/** The new subtitle segments, in time order. */
	readonly segmentIds: string[];
	/** Subtitle segments the plan deletes first (`replace`). */
	readonly removed: string[];
}

/** A caption of a plan: its words over a look, its time and the place of its segment. */
interface PlacedCaption {
	readonly text: string;
	readonly look: { readonly [key: string]: Json };
	readonly capcut?: SubtitleLook["capcut"];
	readonly at_us: number;
	readonly duration_us: number;
	readonly props: { readonly [key: string]: Json };
}

/**
 * The plan that deletes `removed` and puts the captions on the track `to`, or without one on a new overlay track called
 * `name` (the first segment.insert makes it with `new_overlay`, track.set names it).
 */
function captionPlan(
	name: string,
	to: Track | undefined,
	removed: string[],
	captions: readonly PlacedCaption[],
	ids: { newId(prefix: string): string },
): CaptionPlan {
	const trackId = to?.id ?? ids.newId("trk");
	const segmentIds: string[] = [];
	const commands: CaptionCommand[] = removed.map((id) => ({
		type: "segment.delete",
		params: { segment_id: id },
	}));
	for (const c of captions) {
		const id = ids.newId("seg");
		const assetId = ids.newId("asset");
		commands.push({
			type: "segment.insert",
			params: {
				...(!to && segmentIds.length === 0
					? { to: "new_overlay", new_track_id: trackId }
					: { to: trackId }),
				id,
				asset: {
					id: assetId,
					kind: "text",
					name,
					props: { ...c.look, text: c.text },
					...(c.capcut ? { capcut: c.capcut(c.text, assetId) } : {}),
				},
				at_us: c.at_us,
				duration_us: c.duration_us,
				props: c.props,
			},
		});
		segmentIds.push(id);
	}
	if (!to && captions.length > 0)
		commands.push({ type: "track.set", params: { track_id: trackId, name } });
	return { commands, segmentIds, removed };
}

/**
 * Commands that put `cues` on the timeline as subtitle segments, as one batch (one history entry). With `replace`
 * every text segment on an unlocked subtitle track goes first (the panel's "현재 자막 지우기") and the cues go on the
 * first unlocked subtitle track; `replace: "target"` (#1716, a 자동 자막 run that hears chosen tracks) deletes only
 * the segments of that one track, the track the cues go on. Otherwise the cues go on the first unlocked subtitle
 * track when none of them overlaps what is there, else on a new 자막 track (the first segment.insert makes it with
 * `new_overlay`, so it sits where core puts a new overlay track, #1094; track.set names it). Cue times snap to frame
 * starts; a cue that would start before the previous one ends starts there, and one left with no length is dropped.
 * `look` defaults to the document's (`subtitleLook`).
 */
export function captionCommands(
	doc: VideoDocument,
	cues: readonly Cue[],
	options: {
		replace: boolean | "target";
		newId(prefix: string): string;
		look?: SubtitleLook;
	},
): CaptionPlan {
	const look = options.look ?? subtitleLook(doc);
	const fps = doc.canvas.fps;
	const snap = (us: number) =>
		frameStartUs(frameAtUs(Math.max(0, Math.round(us)), fps), fps);
	const placed: Cue[] = [];
	for (const c of [...cues].sort((a, b) => a.start_us - b.start_us)) {
		const start = Math.max(snap(c.start_us), placed.at(-1)?.end_us ?? 0);
		const end = snap(c.end_us);
		if (end > start)
			placed.push({ text: c.text, start_us: start, end_us: end });
	}
	const tracks = subtitleTracks(doc).filter((t) => !t.locked);
	const first = tracks[0];
	const cleared =
		options.replace === "target"
			? tracks.slice(0, 1)
			: options.replace
				? tracks
				: [];
	const overlaps = (t: Track) =>
		placed.some((c) =>
			t.segments.some(
				(s) => c.start_us < s.at_us + s.duration_us && s.at_us < c.end_us,
			),
		);
	return captionPlan(
		SUBTITLE_TRACK_NAME,
		first && (options.replace || !overlaps(first)) ? first : undefined,
		cleared.flatMap((t) => t.segments.map((s) => s.id)),
		placed.map((c) => ({
			text: c.text,
			look: look.props,
			capcut: look.capcut,
			at_us: c.start_us,
			duration_us: c.end_us - c.start_us,
			props: { ...defined({ x: look.x }), y: look.y },
		})),
		options,
	);
}

/** A language tag a translation takes: ko, en, ja, zh-Hans, pt-BR ... */
export const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/**
 * The languages the editor's 이중 언어 자막 list offers (after 없음), in the order of their English names, with the
 * name the screen shows. Any BCP 47 tag works through the CLI and the commands; this is only the list.
 */
export const TRANSLATION_LANGUAGES: readonly {
	readonly tag: string;
	readonly label: string;
}[] = [
	{ tag: "ar", label: "아랍어" },
	{ tag: "bn", label: "벵골어" },
	{ tag: "my", label: "버마어" },
	{ tag: "zh", label: "중국어" },
	{ tag: "nl", label: "네덜란드어" },
	{ tag: "en", label: "영어" },
	{ tag: "fr", label: "프랑스어" },
	{ tag: "de", label: "독일어" },
	{ tag: "hi", label: "힌디어" },
	{ tag: "id", label: "인도네시아어" },
	{ tag: "it", label: "이탈리아어" },
	{ tag: "ja", label: "일본어" },
	{ tag: "ko", label: "한국어" },
	{ tag: "ms", label: "말레이어" },
	{ tag: "pt", label: "포르투갈어" },
	{ tag: "ru", label: "러시아어" },
	{ tag: "es", label: "스페인어" },
	{ tag: "th", label: "태국어" },
	{ tag: "tr", label: "튀르키예어" },
	{ tag: "vi", label: "베트남어" },
];

/** The subtitle track a translation starts from: the named one, else the top 자막 track that has a text segment. */
export function translationSource(
	doc: VideoDocument,
	trackId?: string,
): Track | undefined {
	if (trackId !== undefined) return doc.tracks.find((t) => t.id === trackId);
	return subtitleTracks(doc).find((t) =>
		t.segments.some((s) => cueText(doc, s.asset_id) !== ""),
	);
}

/** The words of a text segment's asset, trimmed; "" for anything else. */
function cueText(doc: VideoDocument, assetId: string): string {
	const a = doc.assets.find((x) => x.id === assetId);
	return a?.kind === "text" ? String(a.props.text ?? "").trim() : "";
}

/** A subtitle to translate: a text segment of the source track with its time and words. */
export interface TranslationCue {
	readonly segment_id: string;
	readonly start_us: number;
	readonly end_us: number;
	readonly text: string;
}

/** The cues of a subtitle track that have words, in time order: what a translation (a provider or an agent) gets. */
export function translationCues(
	doc: VideoDocument,
	track: Track,
): TranslationCue[] {
	return [...track.segments]
		.sort((a, b) => a.at_us - b.at_us)
		.map((s) => ({
			segment_id: s.id,
			start_us: s.at_us,
			end_us: s.at_us + s.duration_us,
			text: cueText(doc, s.asset_id),
		}))
		.filter((c) => c.text !== "");
}

/** Name of the track a subtitle track's translation goes on (glossary 이중 언어 자막): 자막 and the language. */
export function translatedTrackName(language: string): string {
	return `${SUBTITLE_TRACK_NAME} ${language}`;
}

/** A subtitle segment's words in another language. */
export interface TranslatedLine {
	readonly segment_id: string;
	readonly text: string;
}

/**
 * Glossary 이중 언어 자막: commands that put `lines` (translations of the text segments of `sourceTrackId`) on a second
 * subtitle track named `자막 <language>`, each at its source segment's time with its source's look, just below it (the
 * height of the source's lines and of one line of the translation apart). The source track is not touched. A track of
 * that name that is not locked is emptied and reused, so translating again into the same language replaces the last
 * translation; otherwise the first segment.insert makes the track with `new_overlay` and track.set names it. One
 * batch, one history entry. A line with no words, or naming a segment that is not on the source track, is left out.
 */
export function translatedCaptionCommands(
	doc: VideoDocument,
	sourceTrackId: string,
	lines: readonly TranslatedLine[],
	options: { language: string; newId(prefix: string): string },
): CaptionPlan {
	const source = doc.tracks.find((t) => t.id === sourceTrackId);
	if (!source) throw new Error(`no track "${sourceTrackId}"`);
	const name = translatedTrackName(options.language);
	const reuse = doc.tracks.find(
		(t) => t.type === "visual" && t.name === name && !t.locked,
	);
	const H = doc.canvas.height;
	const words = new Map(lines.map((l) => [l.segment_id, l.text.trim()]));
	const captions: PlacedCaption[] = [];
	for (const s of source.segments) {
		const text = words.get(s.id);
		const asset = doc.assets.find((a) => a.id === s.asset_id);
		if (!text || asset?.kind !== "text") continue;
		const size = Number(asset.props.font_size ?? 58);
		const lineHeight = size * Number(asset.props.line_height ?? 1.2);
		const pad =
			typeof asset.props.background === "string"
				? Number(asset.props.background_pad_y ?? size * 0.25)
				: 0;
		const sourceLines = String(asset.props.text ?? "").split("\n").length;
		const scale = Number(s.props.scale_y ?? 1);
		// centre to centre: half the source block, half a one-line translation, a small gap; in -1..1 units
		const apart =
			((sourceLines * lineHeight + lineHeight) / 2 + 2 * pad + size * 0.15) *
			scale *
			(2 / H);
		const y = Math.min(0.95, Number(s.props.y ?? 0) + apart);
		const { text: _words, ...look } = asset.props;
		captions.push({
			text,
			look,
			at_us: s.at_us,
			duration_us: s.duration_us,
			props: { ...s.props, y: round6(y) },
		});
	}
	return captionPlan(
		name,
		reuse,
		reuse?.segments.map((s) => s.id) ?? [],
		captions,
		options,
	);
}
