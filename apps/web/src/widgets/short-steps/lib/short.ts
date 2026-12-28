// What the "만들기" steps send: daemon commands and job params built from the document and the frame/style data
// (packages/core/templates is the one source of tracks, regions, presets and rates, and of the steps a frame takes:
// frameSteps, glossary 만들기 단계). Pure; nothing here changes the document. The same commands the CLI recipe sends
// (scripts/proof/fixtures/dev-demo/build.sh).
import { CARD_SFX, hasMeasuredWords } from "@fishcut/core/commands";
import type {
	Asset,
	ScriptLine,
	Segment,
	VideoDocument,
} from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import {
	mergeReadings,
	type ReadingOverrides,
	spokenText,
} from "@fishcut/core/providers/readings";
import {
	type VoiceFrom,
	type VoiceRecord,
	voiceFromOf,
	voiceHistoryOf,
	voiceRecordOf,
	voicesMadeOf,
} from "@fishcut/core/providers/voice-record";
import {
	type Frame,
	findStyle,
	frameTitleText,
	regionTransform,
	type Style,
	styleOfDocument,
	styleVoice,
	trackOf,
} from "@fishcut/core/templates";
import { findAsset } from "@/entities/project";
import { frameOf } from "@/features/edit";
import type { CommandJson, ImportAnswer } from "@/shared/api";

const rand = () => crypto.randomUUID().slice(0, 8);
const cmd = (type: string, params: { [key: string]: Json }): CommandJson => ({
	type,
	params,
});

/** The frame whose tracks the document has; one copy, in features/edit (에셋 inserts fit to it too). */
export { frameOf };

/**
 * The script style the steps use: the document's own (`doc.style`, the template card it was made from, when it fits
 * the document's frame; styleOfDocument) before the frame's default (the registry checks that the default declares
 * the frame: explainer on fullscreen). A document without a style keeps the frame default.
 */
export function styleFor(doc: VideoDocument, frame: Frame): Style | undefined {
	return (
		styleOfDocument(doc) ??
		styleOfDocument({
			frame: frame.id,
			style: frame.default_style,
			template_snapshot: doc.template_snapshot,
		}) ??
		findStyle(frame.default_style, frame.id)
	);
}

/** The language the script is in: the document's (a language version keeps its source's style, #682), else the style's. */
export const scriptLanguage = (doc: VideoDocument, style: Style): string =>
	doc.language ?? style.language;

function trackId(frame: Frame, role: Parameters<typeof trackOf>[1]) {
	const t = trackOf(frame, role);
	if (!t) throw new Error(`frame ${frame.id} has no ${role} track`);
	return t.id;
}

/** Segments of the frame's track with this role; none when the frame has no such track (list-card, product-stage: no subtitles). */
export const segmentsOfRole = (
	doc: VideoDocument,
	frame: Frame,
	role: Parameters<typeof trackOf>[1],
) => {
	const t = trackOf(frame, role);
	return t ? segmentsOn(doc, t.id) : [];
};

const segmentsOn = (doc: VideoDocument, id: string) =>
	doc.tracks.find((t) => t.id === id)?.segments ?? [];

/** Segments of every track of the frame with this role (letterbox has two title tracks). */
const segmentsOfAll = (
	doc: VideoDocument,
	frame: Frame,
	role: Parameters<typeof trackOf>[1],
) =>
	frame.tracks
		.filter((t) => t.role === role)
		.flatMap((t) => segmentsOn(doc, t.id));

/** The asset a segment plays. */
export const assetOf = (doc: VideoDocument, s: Segment | undefined) =>
	s && findAsset(doc, s.asset_id);

/** Planned times for bound segments while nothing is measured (#690). Empty once the narration is aligned. */
function estimate(doc: VideoDocument, style: Style): CommandJson[] {
	const language = scriptLanguage(doc, style);
	return hasMeasuredWords(doc)
		? []
		: [
				cmd("script.estimate", {
					language,
					rate: styleVoice(style, language).rate,
				}),
			];
}

export const scriptText = (doc: VideoDocument): string =>
	doc.script.lines.map((l) => l.text).join("\n");

/** One script line per non-empty text line; line ids stay by position so bindings survive an edit. */
export function scriptCommands(
	doc: VideoDocument,
	text: string,
	style: Style,
): CommandJson[] {
	const taken = new Set<string>();
	const lines = text
		.split("\n")
		.map((t) => t.trim().replace(/\s+/g, " "))
		.filter(Boolean)
		.map((t, i) => {
			let id = doc.script.lines[i]?.id ?? `l${i + 1}`;
			while (taken.has(id)) id = `l${i + 1}_${rand()}`;
			taken.add(id);
			return { id, text: t };
		});
	return [cmd("script.set", { lines }), ...estimate(doc, style)];
}

/**
 * The first script line split by words into the frame's title line count (letterbox: two halves; post-app: the
 * whole line as the one post title).
 */
export function defaultTitle(doc: VideoDocument, count = 2): string[] {
	const words = (doc.script.lines[0]?.text ?? "").split(" ").filter(Boolean);
	const per = Math.ceil(words.length / Math.max(1, count));
	return Array.from({ length: Math.max(1, count) }, (_, i) =>
		words.slice(i * per, (i + 1) * per).join(" "),
	);
}

/** The title's lines as the title tracks show them now. */
export function currentTitle(
	doc: VideoDocument,
	frame: Frame,
): string[] | undefined {
	const texts = frameTitleText(doc, frame);
	return texts
		? Array.from(
				{ length: frame.regions.title?.lines ?? 0 },
				(_, i) => texts[i] ?? "",
			)
		: undefined;
}

export function titleCommands(
	doc: VideoDocument,
	frame: Frame,
	style: Style,
	lines: string[],
): CommandJson[] {
	return [
		cmd("frame.set_title", { frame: frame.id, style: style.id, lines }),
		...estimate(doc, style),
	];
}

const firstWord = (l: ScriptLine | undefined) => l?.words[0];

/**
 * A screen picture or clip for one script line: on the frame's screen track, fitted to the screen region,
 * bound from the line's first word to the next line's first word (the last line: to its last word + the
 * title tail). With measured words it lands on their times now; before narration the estimate lays it out.
 */
export function screenCommands(
	doc: VideoDocument,
	frame: Frame,
	style: Style,
	media: ImportAnswer,
	lineId: string,
): CommandJson[] {
	const lines = doc.script.lines;
	const i = lines.findIndex((l) => l.id === lineId);
	const first = firstWord(lines[i]);
	if (!first) throw new Error(`no script line ${lineId}`);
	const next = firstWord(lines[i + 1]);
	const last = lines.at(-1)?.words.at(-1);
	const tail = frame.title.tail_us;
	const end: { [key: string]: Json } = next
		? { word_id: next.id, edge: "start" }
		: { word_id: last?.id ?? "", edge: "end", offset_us: tail };
	const startUs = first.start_us;
	const endUs = next
		? next.start_us
		: last?.end_us !== undefined
			? last.end_us + tail
			: undefined;
	const measured =
		startUs !== undefined && endUs !== undefined && endUs > startUs;
	const props = media.asset.props as { width?: number; height?: number };
	const fit =
		props.width && props.height
			? regionTransform(frame, frame.regions.screen, {
					width: props.width,
					height: props.height,
				})
			: undefined;
	const id = `seg_screen_${rand()}`;
	const at = measured ? startUs : 0;
	const duration = measured ? endUs - startUs : 1_000_000;
	const timed = media.kind === "video";
	const length = timed
		? Math.min(duration, media.default_duration_us ?? duration)
		: duration;
	return [
		cmd("segment.add", {
			track_id: trackId(frame, "screen"),
			id,
			asset: { ...media.asset, id: `asset_${rand()}` },
			at_us: at,
			duration_us: length,
			...(timed ? { source: { in_us: 0, out_us: length } } : {}),
			...(measured ? { timing: "measured" } : {}),
			...(fit ? { props: fit } : {}),
		}),
		cmd("segment.set_anchors", {
			segment_id: id,
			start: { word_id: first.id, edge: "start" },
			end,
		}),
		...estimate(doc, style),
	];
}

/**
 * Script lines a screen picture may go with: on a frame with a title card, the lines after the title line (the card
 * covers it); otherwise every line.
 */
export const screenLines = (doc: VideoDocument, frame?: Frame) =>
	doc.script.lines
		.slice(frame && !frame.card ? 0 : 1)
		.filter((l) => l.words.length > 0);

/**
 * The clips a screen job made on the frame's screen track: a Manim diagram (provenance `manim_dir` = the frame's
 * Manim folder) or a HyperFrames composition (`composition_dir` = the frame's composition folder), placeholders
 * of a running job included.
 */
export function screenJobSegments(
	doc: VideoDocument,
	frame: Frame,
	kind: "manim" | "composition",
) {
	const dir = kind === "manim" ? frame.manim?.dir : frame.composition?.dir;
	const key = kind === "manim" ? "manim_dir" : "composition_dir";
	if (!dir) return [];
	return segmentsOfRole(doc, frame, "screen").filter(
		(s) => assetOf(doc, s)?.provenance?.params?.[key] === dir,
	);
}

/**
 * The job the frame's Manim step starts (`manim.render`, apps/server/README.md "Manim 도식 작업"): the frame's Manim
 * folder onto its screen track, as long as the video (the narration) is; the clock is read from the words.
 */
export function manimParams(
	frame: Frame,
	model?: string,
): { [key: string]: Json } {
	return {
		dir: frame.manim?.dir ?? "manim",
		track_id: trackId(frame, "screen"),
		...(model ? { model } : {}),
	};
}

/**
 * The job the frame's composition step starts: `composition.render` of the frame's composition folder onto its
 * screen track, or `composition.rerender` of the clip already there (same segment, after the HTML was edited).
 */
export function compositionJob(
	doc: VideoDocument,
	frame: Frame,
	model?: string,
): { type: string; params: { [key: string]: Json } } {
	const placed = screenJobSegments(doc, frame, "composition")[0];
	const m: { [key: string]: Json } = model ? { model } : {};
	if (placed)
		return {
			type: "composition.rerender",
			params: { segment_id: placed.id, ...m },
		};
	return {
		type: "composition.render",
		params: {
			dir: frame.composition?.dir ?? "hf",
			entry: frame.composition?.entry ?? "index.html",
			track_id: trackId(frame, "screen"),
			...m,
		},
	};
}

/** The narration audio segment on the frame's narration track. */
export function narrationSegment(doc: VideoDocument, frame: Frame) {
	return segmentsOn(doc, trackId(frame, "narration"))[0];
}

/** Narration is ready when its segment holds a finished audio asset and the words are measured. */
export function narrationState(
	doc: VideoDocument,
	frame: Frame,
): "none" | "rendering" | "synthesized" | "aligned" {
	const s = narrationSegment(doc, frame);
	if (!s) return "none";
	if (assetOf(doc, s)?.kind !== "audio") return "rendering";
	return hasMeasuredWords(doc) ? "aligned" : "synthesized";
}

export interface VoiceOptions {
	/** A 목소리 프리셋 id (shared or mine): the daemon takes its model, voice, instruction and speed from it (#1675). */
	preset?: string;
	model?: string;
	voice?: string;
	/** `clone` or `design` (a voice the lists cannot name): sent with the voice so the run speaks as the record did. */
	voiceMode?: string;
	instruct?: string;
	/** Only where the speed is known already: 시험 듣기 of the voice the rule gives. A run leaves it to the daemon. */
	rate?: number;
	alignModel?: string;
}

/** What the narration that is there was read with. */
export interface NarrationVoices {
	/** The voice it was made with; undefined without a finished narration. */
	now: VoiceRecord | undefined;
	/** What gave it that voice; undefined for one made before #2290. */
	from: VoiceFrom | undefined;
	/** Its speed, in syllables per second. */
	rate: number | undefined;
	/** `now` first, then the voices made before it, newest first, each once. */
	made: VoiceRecord[];
}

export const NO_VOICES: NarrationVoices = {
	now: undefined,
	from: undefined,
	rate: undefined,
	made: [],
};

/**
 * The voice the narration was made with and the voices made before it (나레이션 목소리 기록: the asset's provenance,
 * `@fishcut/core/providers/voice-record`). A narration that is still a placeholder (making it again did not finish) has
 * no voice now, but the voices it carried stay listed to go back to.
 */
export function narrationVoices(
	doc: VideoDocument,
	frame: Frame,
): NarrationVoices {
	const asset = assetOf(doc, segmentsOfRole(doc, frame, "narration")[0]);
	const params = asset?.provenance?.params;
	if (asset?.kind === "placeholder")
		return { ...NO_VOICES, made: voiceHistoryOf(params) };
	if (asset?.kind !== "audio") return NO_VOICES;
	return {
		now: voiceRecordOf(params),
		from: voiceFromOf(params),
		rate: typeof params?.rate === "number" ? params.rate : undefined,
		made: voicesMadeOf(params),
	};
}

/** What there is to say of a video's narration outside its step; undefined for a video that is not narrated. */
export function narrationOf(doc: VideoDocument):
	| {
			language: string;
			voice: VoiceRecord | undefined;
			rate: number | undefined;
	  }
	| undefined {
	const frame = frameOf(doc);
	const style = frame && styleFor(doc, frame);
	if (!style || !trackOf(frame, "narration")) return undefined;
	const { now, rate } = narrationVoices(doc, frame);
	return { language: scriptLanguage(doc, style), voice: now, rate };
}

/** The options of a run that speaks as a record did: model and voice together, with the mode when it is not a preset. */
export function recordOptions(r: VoiceRecord): VoiceOptions {
	return {
		model: r.model,
		...(r.voice.name ? { voice: r.voice.name } : {}),
		...(r.voice.mode !== "preset" ? { voiceMode: r.voice.mode } : {}),
		...(r.voice.instruct ? { instruct: r.voice.instruct } : {}),
	};
}

/** A voice's options as the speech jobs take them. */
const voiceParams = (o: VoiceOptions): { [key: string]: Json } => ({
	...(o.preset ? { preset: o.preset } : {}),
	...(o.model ? { model: o.model } : {}),
	...(o.voice ? { voice: o.voice } : {}),
	...(o.voiceMode ? { voice_mode: o.voiceMode } : {}),
	...(o.instruct ? { instruct: o.instruct } : {}),
	...(o.rate ? { rate: o.rate } : {}),
});

export function synthesizeParams(
	doc: VideoDocument,
	frame: Frame,
	style: Style,
	o: VoiceOptions,
): { [key: string]: Json } {
	const existing = narrationSegment(doc, frame);
	return {
		track_id: trackId(frame, "narration"),
		at_us: 0,
		// the style supplies its voice, speakers and effects. No `rate` is sent: the daemon takes the speed of the preset or
		// the style, and of the model's own shared preset when the model is not the style's (a rate sent here would keep
		// the style's speed on another model, #1675)
		style: style.id,
		language: scriptLanguage(doc, style),
		...(existing ? { segment_id: existing.id } : {}),
		...voiceParams(o),
	};
}

/**
 * The script line a 시험 듣기 reads: the first one that has no speaker (a speaker's line is read with that speaker's
 * voice in the narration, which is not the voice being tried), else the first one. Undefined without a line to read.
 */
export function sampleLine(doc: VideoDocument): ScriptLine | undefined {
	const spoken = doc.script.lines.filter((l) => l.text.trim() !== "");
	return spoken.find((l) => l.speaker === undefined) ?? spoken[0];
}

/**
 * Job params of a 시험 듣기 (`speech.sample`): the same style, language, speed and voice options as the narration run
 * (the cached raw clips are keyed by them, so the line is not made twice when the person takes the voice) and the one
 * line. `confirmPaid` for an API model.
 */
export function sampleParams(
	doc: VideoDocument,
	style: Style,
	line: ScriptLine,
	o: VoiceOptions,
	confirmPaid: boolean,
): { [key: string]: Json } {
	return {
		style: style.id,
		language: scriptLanguage(doc, style),
		line_ids: [line.id],
		...voiceParams(o),
		...(confirmPaid ? { confirm_paid: true } : {}),
	};
}

export function subtitleCommands(frame: Frame, style: Style): CommandJson[] {
	return [cmd("subtitles.build", { frame: frame.id, style: style.id })];
}

/**
 * Background music under the whole short: a picked file on the frame's BGM track, from 0 to the end of everything else and
 * again from its start when it is shorter (`frame.set_bgm`, which also gives it the frame's level under the voice).
 * Replaces the music that is there.
 */
export const bgmCommands = (
	frame: Frame,
	media: ImportAnswer,
): CommandJson[] => [
	cmd("frame.set_bgm", { frame: frame.id, asset: media.asset }),
];

/** The music that is there, made to end with the short again (`bgmFit` says when it does not). */
export const bgmFitCommands = (frame: Frame): CommandJson[] => [
	cmd("frame.set_bgm", { frame: frame.id }),
];

/**
 * Has the script changed since the narration was made? Lines are compared with what the narration read (the
 * speech job's provenance: line ids and, since #1000, their texts); words that lost their measured time count
 * too. A line also counts when the readings it is read through changed after the narration (#2168): the spoken text
 * of its saved text through the readings stored with the narration (`params.readings`, none when it was read through
 * readings.json alone) is compared with the spoken text now (`readingsNow`: the project's and my dictionary's over
 * readings.json). Null when there is no finished narration or it still matches.
 */
export function narrationStale(
	doc: VideoDocument,
	frame: Frame,
	readingsNow?: { language: string; spokenOf(text: string): string },
): { lines: number; words: number } | null {
	const m = assetOf(doc, narrationSegment(doc, frame));
	if (m?.kind !== "audio") return null;
	const params = m.provenance?.params ?? {};
	const ids = Array.isArray(params.line_ids) ? params.line_ids : null;
	const texts = Array.isArray(params.line_texts) ? params.line_texts : null;
	let lines = 0;
	if (ids) {
		const read = new Map<Json, Json | undefined>(
			ids.map((id, i) => [id, texts?.[i]]),
		);
		const made = params.readings;
		const language = readingsNow?.language ?? "ko";
		const thenDictionary = mergeReadings(
			language,
			made && typeof made === "object" && !Array.isArray(made)
				? (made as unknown as ReadingOverrides)
				: {},
		);
		const readAsNow = (text: Json | undefined, l: ScriptLine) =>
			typeof text !== "string" ||
			(text === l.text &&
				(!readingsNow ||
					spokenText(text, language, thenDictionary) ===
						readingsNow.spokenOf(l.text)));
		const now = new Set(doc.script.lines.map((l) => l.id));
		lines =
			doc.script.lines.filter(
				(l) => !read.has(l.id) || !readAsNow(read.get(l.id), l),
			).length +
			ids.filter((id) => typeof id === "string" && !now.has(id)).length;
	}
	const words = hasMeasuredWords(doc)
		? doc.script.lines.reduce(
				(n, l) => n + l.words.filter((w) => w.start_us === undefined).length,
				0,
			)
		: 0;
	return lines > 0 || words > 0 ? { lines, words } : null;
}

/** The title card's sound: the segment on the frame's sfx track made for it (this screen or the CLI recipe). */
export const cardSfxSegment = (doc: VideoDocument, frame: Frame) =>
	segmentsOfRole(doc, frame, "sfx").find((s) => s.id.startsWith(CARD_SFX));

/**
 * The card sound from a picked file: it replaces the one there, on the title line's first word + the frame's card_sfx
 * offset (`frame.set_card_sfx`, #830). Needs the placed title.
 */
export const cardSfxCommands = (
	frame: Frame,
	media: ImportAnswer,
): CommandJson[] => [
	cmd("frame.set_card_sfx", { frame: frame.id, asset: media.asset }),
];

/**
 * Does this asset play the library sound `id`? A library file goes into a project under its library name
 * (`sfx_026-띠딩2.wav`, `starter_sfx_chime_1.ogg`), whatever the asset is called there.
 */
export function playsSound(asset: Asset | undefined, id: string): boolean {
	const file = asset?.source?.path.split("/").at(-1) ?? "";
	return file.startsWith(`${id}-`) || file.startsWith(`${id}.`);
}

/**
 * #1010, #1012: has the script moved away from the placed title? The title lines themselves run the whole video
 * and follow its end by themselves (a document rule in core). What can still go off: the card, bound from the
 * first line's first word to the second line's first word (a line added, removed or rewritten at the top leaves it
 * on other words), and a title placed before #1012, still bound to the old last line's words. Either way the step
 * offers to place the same title again.
 */
export function titleStale(
	doc: VideoDocument,
	frame: Frame,
): "card" | "old-title" | null {
	const [first, second] = doc.script.lines;
	if (!first || !second) return null;
	if (segmentsOfAll(doc, frame, "title").some((s) => s.anchors))
		return "old-title";
	const card = segmentsOfAll(doc, frame, "card").find((s) => s.anchors?.end);
	if (!card) return null;
	return card.anchors?.start?.word_id !== firstWord(first)?.id ||
		card.anchors?.end?.word_id !== firstWord(second)?.id
		? "card"
		: null;
}

const loose = (t: string) => t.replace(/[\s\p{P}]/gu, "");

/**
 * #1010: do the subtitles still say the script? `subtitles.build` binds each chunk to its words; after the script
 * changes, a new line has no chunk and a rewritten line keeps its old chunk text. Counts the script lines (but the
 * one the card covers) whose words are not all shown by a chunk with the same text. Zero before any subtitle.
 */
export function subtitlesStale(doc: VideoDocument, frame: Frame): number {
	const subs = segmentsOfRole(doc, frame, "subtitle").filter(
		(s) => s.anchors?.start,
	);
	if (subs.length === 0) return 0;
	const words = doc.script.lines.flatMap((l) =>
		l.words.map((w) => ({ id: w.id, text: w.text, line: l.id })),
	);
	const index = new Map(words.map((w, i) => [w.id, i]));
	const card = segmentsOfAll(doc, frame, "card").find((s) => s.anchors?.start);
	const cardWord = card?.anchors?.start?.word_id;
	const cardLine =
		cardWord !== undefined ? words[index.get(cardWord) ?? -1]?.line : undefined;
	const shown = new Set<number>();
	for (const s of subs) {
		const a = index.get(s.anchors?.start?.word_id ?? "");
		const end = s.anchors?.end;
		let b = end ? index.get(end.word_id) : a;
		if (a === undefined || b === undefined) continue;
		if (end?.edge === "start") b -= 1;
		const props = assetOf(doc, s)?.props;
		const text = typeof props?.text === "string" ? props.text : "";
		const said = words
			.slice(a, b + 1)
			.map((w) => w.text)
			.join(" ");
		if (loose(text) !== loose(said)) continue;
		for (let i = a; i <= b; i++) shown.add(i);
	}
	const missing = new Set<string>();
	words.forEach((w, i) => {
		if (w.line !== cardLine && !shown.has(i)) missing.add(w.line);
	});
	return missing.size;
}
