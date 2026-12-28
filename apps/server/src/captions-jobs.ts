// 자동 자막 job (glossary 자동 자막, #1143). `captions.generate` hears every recorded segment the timeline plays with
// sound (video and audio segments on tracks that are not muted, whose file is in the project) with the local
// alignment provider used as a plain transcriber (default whispermlx, the same capability as `cuts.suggest`),
// places each heard word on the timeline through the segment that plays it, and puts the words on a 자막 track as
// subtitle segments: one command batch built by core `captionCommands` (the editor's 자막 파일 import sends the same
// commands), so it is one history entry and one undo. `replace` first deletes the text segments on the subtitle
// tracks (the panel's "현재 자막 지우기"); with `track_ids` only those on the track the run writes to (#1716). In a draft project the subtitles take CapCut's own caption look
// (`draftSubtitleLook`, #1715), and the end takes the project's draft turn like a request (`endsByApply`). A run may hear
// only some tracks (`track_ids`), bound a subtitle's characters (`max_chars`) and change the look within what a draft's
// caption holds (`look`), so two runs give two speakers two looks; the first word after each pause the worker measured
// starts where the pause ends (`recordedOnsets`, #1716), on the file's clock before the word goes on the timeline.
// `captions.translate` (glossary 이중 언어 자막) sends a subtitle track's words to the translation provider and puts
// the answer on a second subtitle track. The worker side is captions-work.ts; the providers get file paths, words and
// languages, never the document.
import { existsSync } from "node:fs";
import { draftSubtitleLook } from "@fishcut/core/capcut/seed-for";
import {
	findAsset,
	newId,
	type Segment,
	type VideoDocument,
} from "@fishcut/core/document";
import { defined, type Json, truthy } from "@fishcut/core/kernel";
import {
	localTimeAtSource,
	Planner,
	sampleAtOrAfterUs,
	sampleTimeUs,
} from "@fishcut/core/planner";
import {
	CAPABILITIES,
	MAX_TRANSLATION_LINES,
	type ProviderSet,
	recordedOnsets,
	type Span,
} from "@fishcut/core/providers";
import {
	captionCommands,
	changedLook,
	cuesFromWords,
	type HeardWordAt,
	LANGUAGE_TAG,
	SUBTITLE_LOOK_CHANGES,
	type SubtitleLookChange,
	subtitleLook,
	translationCues,
	translationSource,
} from "@fishcut/core/templates";
import { apiError, badParams, notFound } from "./errors.ts";
import { inside } from "./files.ts";
import {
	catalogModel,
	modelIdParam,
	only,
	recognitionLanguage,
	requireJobProvider,
} from "./job-params.ts";
import type { JobType } from "./jobs.ts";

const KINDS = ["video", "audio"];

/** Read the actual audio plan without decoding PCM. The planner owns mute, disabled, gain, fades and keyframes. */
function audibleSpans(
	doc: VideoDocument,
): Map<string, { start: number; end: number }[]> {
	const planner = new Planner(doc);
	const rate = planner.sample_rate;
	const spans = new Map<string, { start: number; end: number }[]>();
	for (const voice of planner.audioActivity(
		0,
		sampleAtOrAfterUs(planner.duration, rate),
	)) {
		const list = spans.get(voice.segment_id) ?? [];
		list.push({
			start: sampleTimeUs(voice.from, rate),
			end: sampleTimeUs(voice.to, rate),
		});
		spans.set(voice.segment_id, list);
	}
	return spans;
}

/** History label of the batch (the screen and the CLI show it as the last edit). */
export const CAPTIONS_LABEL = "자동 자막";
/** History label of a translation batch (glossary 이중 언어 자막). */
export const TRANSLATED_CAPTIONS_LABEL = "이중 언어 자막";

interface Heard {
	readonly file: string;
	readonly words: readonly {
		readonly text: string;
		readonly start_us: number;
		readonly end_us: number;
	}[];
	/** The pauses the worker measured in the file (absent: it could not measure them). */
	readonly pauses?: readonly Span[];
}

/** The params of `captions.generate`. */
const GENERATE_PARAMS = [
	"model",
	"language",
	"replace",
	"track_ids",
	"max_chars",
	"look",
];
/** The most `max_chars` takes. */
const MAX_CHARS_LIMIT = 500;
const RGB = /^#[0-9A-Fa-f]{6}$/;

/** `track_ids`: tracks of the document, at least one, each once. */
function readTrackIds(
	doc: VideoDocument,
	value: Json | undefined,
): ReadonlySet<string> | undefined {
	if (value === undefined) return undefined;
	if (
		!Array.isArray(value) ||
		value.length === 0 ||
		!value.every((x) => typeof x === "string")
	)
		throw badParams("params.track_ids must be a list of one or more track ids");
	for (const id of value as string[])
		if (!doc.tracks.some((t) => t.id === id))
			throw notFound(`no track "${id}"`);
	return new Set(value as string[]);
}

/** `look`: only what a CapCut draft's caption holds too (SUBTITLE_LOOK_CHANGES), in core units. */
function readLook(value: Json | undefined): SubtitleLookChange | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw badParams("params.look must be an object");
	const o = value as { readonly [key: string]: Json };
	for (const key of Object.keys(o))
		if (!(SUBTITLE_LOOK_CHANGES as readonly string[]).includes(key))
			throw badParams(
				`unknown look field "${key}" (a subtitle look takes ${SUBTITLE_LOOK_CHANGES.join(", ")})`,
			);
	const color = (key: "color" | "stroke_color") => {
		const v = o[key];
		if (v !== undefined && (typeof v !== "string" || !RGB.test(v)))
			throw badParams(`params.look.${key} must be #RRGGBB`);
		return v as string | undefined;
	};
	const number = (key: string, ok: (n: number) => boolean, what: string) => {
		const v = o[key];
		if (v !== undefined && (typeof v !== "number" || !ok(v)))
			throw badParams(`params.look.${key} must be ${what}`);
		return v as number | undefined;
	};
	const change: SubtitleLookChange = {
		color: color("color"),
		font_size: number(
			"font_size",
			(n) => n >= 1 && n <= 1000,
			"a size in canvas px from 1 to 1000",
		),
		stroke_color: color("stroke_color"),
		stroke_width: number(
			"stroke_width",
			(n) => n > 0 && n <= 100,
			"an outline width in canvas px above 0 and at most 100",
		),
		x: number("x", (n) => n >= -1 && n <= 1, "from -1 to 1 (on the picture)"),
		y: number("y", (n) => n >= -1 && n <= 1, "from -1 to 1 (on the picture)"),
	};
	if (
		(change.stroke_color === undefined) !==
		(change.stroke_width === undefined)
	)
		throw badParams(
			"params.look.stroke_color and params.look.stroke_width go together (an outline needs both)",
		);
	return defined({ ...change });
}

/** A batch the project refused, as the job's error. */
function rejected(
	what: string,
	applied: { errors: readonly { path: string; code: string }[] },
) {
	return new Error(
		`${what} rejected: ${applied.errors.map((e) => `${e.path} ${e.code}`).join(", ")}`,
	);
}

/** A word heard in a segment's file, on the timeline: through the segment's source range and speed. */
function onTimeline(
	segment: Segment,
	word: { start_us: number; end_us: number },
): { start_us: number; end_us: number } | undefined {
	const src = segment.source;
	if (!src) return undefined;
	if (word.end_us <= src.in_us || word.start_us >= src.out_us) return undefined;
	const at = (us: number) =>
		Math.round(segment.at_us + localTimeAtSource(segment, us));
	return { start_us: at(word.start_us), end_us: at(word.end_us) };
}

export function captionsGenerateJob(set: ProviderSet): JobType {
	return {
		type: "captions.generate",
		description:
			"자동 자막: hear the recorded video and audio segments the timeline plays and put what is said on a 자막 track as subtitle segments, one history entry (params: model?, language? default the document's, else ko, replace? true deletes the current subtitle segments first (with track_ids only those on the 자막 track this run writes to), default false, track_ids? the tracks to hear, default all, max_chars? most characters of one subtitle, spaces counted, a longer word stands alone, look? {color, font_size, stroke_color, stroke_width, x, y} in core units, only what a CapCut draft's caption holds too)",
		prepare(project, params, request) {
			only(params, GENERATE_PARAMS);
			const replace = params.replace ?? false;
			if (typeof replace !== "boolean")
				throw badParams("params.replace must be true or false");
			const language = recognitionLanguage(params, project.doc.language);
			const maxChars = params.max_chars;
			if (
				maxChars !== undefined &&
				!(
					typeof maxChars === "number" &&
					Number.isInteger(maxChars) &&
					maxChars >= 1 &&
					maxChars <= MAX_CHARS_LIMIT
				)
			)
				throw badParams(
					`params.max_chars must be a whole number from 1 to ${MAX_CHARS_LIMIT}`,
				);
			const trackIds = readTrackIds(project.doc, params.track_ids);
			const lookChange = readLook(params.look);
			if (lookChange && project.isDraft)
				try {
					draftSubtitleLook(project.doc.canvas, lookChange);
				} catch (error) {
					throw badParams(`params.look: ${(error as Error).message}`);
				}
			const modelId = modelIdParam(params);
			const model = catalogModel(
				set,
				CAPABILITIES.alignment,
				language,
				modelId,
			);
			requireJobProvider(set, model.served_by, CAPABILITIES.alignment);
			const heardTracks = (doc: VideoDocument) =>
				doc.tracks.filter((t) => !t.muted && (!trackIds || trackIds.has(t.id)));
			// what the timeline plays with sound: one file per asset, heard once however many segments play it
			const files = new Map<string, string>();
			const audible = audibleSpans(project.doc);
			for (const track of heardTracks(project.doc)) {
				for (const s of track.segments) {
					if (!audible.has(s.id)) continue;
					const asset = findAsset(project.doc, s.asset_id);
					if (!asset || !KINDS.includes(asset.kind) || !s.source) continue;
					if (asset.props.has_audio === false) continue;
					const source = asset.source;
					const file =
						source?.root === "project"
							? inside(project.dir, source.path)
							: undefined;
					if (file && existsSync(file)) files.set(asset.id, file);
				}
			}
			if (files.size === 0)
				throw apiError(
					422,
					"nothing_to_hear",
					trackIds
						? "those tracks play no recorded video or audio with sound from the project folder"
						: "the timeline plays no recorded video or audio with sound from the project folder",
				);
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					media: [...new Set(files.values())],
					language,
				},
				endsByApply: true,
				finish(target, raw) {
					const heard = (raw as unknown as { heard: Heard[] }).heard;
					// #1716: on the file's clock, before a word goes on the timeline. A file is often longer than what the
					// timeline plays of it, so the words counted as moved are the ones that go on the timeline
					let measured = 0;
					const movedWords = new Set<object>();
					const byFile = new Map(
						heard.map((h) => {
							if (!h.pauses) return [h.file, h.words];
							measured++;
							const r = recordedOnsets(h.words, h.pauses);
							r.words.forEach((w, i) => {
								if (w !== h.words[i]) movedWords.add(w);
							});
							return [h.file, r.words];
						}),
					);
					let moved = 0;
					const words: HeardWordAt[] = [];
					const playing = audibleSpans(target.doc);
					for (const track of heardTracks(target.doc)) {
						for (const s of track.segments) {
							const file = files.get(s.asset_id);
							const list = file ? byFile.get(file) : undefined;
							for (const w of list ?? []) {
								const t = onTimeline(s, w);
								if (
									t &&
									playing
										.get(s.id)
										?.some(
											(span) => span.start < t.end_us && span.end > t.start_us,
										)
								) {
									words.push({ text: w.text, ...t });
									if (movedWords.has(w)) moved++;
								}
							}
						}
					}
					// a draft's caption takes the change through the codec (what follows from it, the box's padding, too)
					const look = target.isDraft
						? draftSubtitleLook(target.doc.canvas, lookChange)
						: lookChange
							? changedLook(subtitleLook(target.doc), lookChange)
							: subtitleLook(target.doc);
					const cues = cuesFromWords(
						target.doc,
						words,
						look,
						defined({ maxChars }),
					);
					// a run that hears chosen tracks replaces only the captions on the track it writes (#1716)
					const plan = captionCommands(target.doc, cues, {
						replace: replace && trackIds ? "target" : replace,
						newId,
						look,
					});
					const summary = {
						model: model.id,
						language,
						// files heard: in a draft every 조각 has its own entry, so several assets may name one file
						files: new Set(files.values()).size,
						pauses_measured: measured,
						starts_moved: moved,
						heard_words: words.length,
						captions: plan.segmentIds.length,
						removed: plan.removed.length,
					};
					if (plan.commands.length === 0)
						return { ...summary, segment_ids: [], entry: null };
					const apply = () =>
						target.apply({
							commands: plan.commands,
							actor: "system",
							label: CAPTIONS_LABEL,
						});
					// a draft project: the write the start asked for (`capcut`), and what it wrote
					const { value: applied, draft } = target.isDraft
						? target.withDraftWrite(request.draft, apply)
						: { value: apply(), draft: undefined };
					if (!applied.ok) throw rejected("subtitles", applied);
					return {
						...summary,
						segment_ids: plan.segmentIds,
						entry: (applied.entry ?? null) as unknown as Json,
						// a draft project: the write of the draft (target, backup, files, read back)
						...truthy({ draft: draft as unknown as Json }),
					};
				},
			};
		},
	};
}

/**
 * 이중 언어 자막 (glossary, #1162): the words of a subtitle track's text segments go to the translation provider and
 * come back as a second subtitle track `자막 <language>` at the same times, under the source; one history entry.
 * No translation provider is registered by default (packages/core/providers/translation/types.ts), so without a
 * provider module the job is refused before it starts (`no_translation_model`).
 */
export function captionsTranslateJob(set: ProviderSet): JobType {
	return {
		type: "captions.translate",
		description:
			"이중 언어 자막: translate the text segments of a subtitle track and put them on a second subtitle track (자막 <language>) at the same times, below the source, one history entry; translating again into the same language replaces the last one (params: language, the one to translate into; track_id? default the top 자막 track that has text; from? the source language, default the document's; model?)",
		prepare(project, params) {
			only(params, ["language", "track_id", "from", "model"]);
			const language = params.language;
			if (typeof language !== "string" || !LANGUAGE_TAG.test(language))
				throw badParams(
					"params.language must be the language to translate into (e.g. en)",
				);
			const from = params.from ?? project.doc.language;
			if (
				from !== undefined &&
				(typeof from !== "string" || !LANGUAGE_TAG.test(from))
			)
				throw badParams("params.from must be a language");
			if (from === language)
				throw badParams(`the subtitles are already in ${language}`);
			const modelId = modelIdParam(params);
			const model =
				modelId !== undefined
					? set.catalog.pick(CAPABILITIES.translation, language, modelId)
					: (set.catalog.defaultFor(CAPABILITIES.translation, language) ??
						set.catalog.forCapability(CAPABILITIES.translation)[0]);
			if (!model)
				throw apiError(
					400,
					modelId ? "unknown_model" : "no_translation_model",
					modelId
						? `model "${modelId}" is not a ${CAPABILITIES.translation} model in the catalog`
						: "no translation model is installed on this machine; a provider module adds one (FISHCUT_PROVIDER_MODULES, packages/core/providers/translation/types.ts)",
				);
			requireJobProvider(set, model.served_by, CAPABILITIES.translation);
			const trackId = params.track_id;
			if (trackId !== undefined && typeof trackId !== "string")
				throw badParams("params.track_id must be a track id");
			const track = translationSource(project.doc, trackId);
			if (!track)
				throw apiError(
					trackId !== undefined ? 404 : 422,
					trackId !== undefined ? "not_found" : "nothing_to_translate",
					trackId !== undefined
						? `no track "${trackId}"`
						: "the document has no 자막 track with words",
				);
			const cues = translationCues(project.doc, track);
			if (cues.length === 0)
				throw apiError(
					422,
					"nothing_to_translate",
					`track "${track.id}" has no text segment with words`,
				);
			if (cues.length > MAX_TRANSLATION_LINES)
				throw apiError(
					422,
					"too_many_lines",
					`track "${track.id}" has ${cues.length} subtitles; one translation takes at most ${MAX_TRANSLATION_LINES}`,
				);
			return {
				worker: {
					provider: model.served_by,
					model: model.id,
					texts: cues.map((c) => c.text),
					to: language,
					...defined({ from }),
				},
				endsByApply: true,
				finish(target, raw) {
					const texts = (raw as unknown as { texts: string[] }).texts;
					// the segments still on the track; one the person removed meanwhile gets no translation
					const currentTrack = target.doc.tracks.find((t) => t.id === track.id);
					const here = new Set(currentTrack?.segments.map((s) => s.id) ?? []);
					const currentWords = new Map(
						currentTrack
							? translationCues(target.doc, currentTrack).map((c) => [
									c.segment_id,
									c.text,
								])
							: [],
					);
					if (
						cues.some(
							(c) =>
								here.has(c.segment_id) &&
								currentWords.get(c.segment_id) !== c.text,
						)
					)
						throw new Error(
							"stale: subtitle text changed during translation; run captions.translate again",
						);
					if (here.size === 0)
						throw new Error(`track "${track.id}" was removed during the job`);
					const lines = cues
						.map((c, i) => ({ segment_id: c.segment_id, text: texts[i] ?? "" }))
						.filter((l) => here.has(l.segment_id) && l.text.trim() !== "");
					const summary = {
						model: model.id,
						language,
						from: from ?? null,
						track_id: track.id,
						captions: lines.length,
					};
					if (lines.length === 0) return { ...summary, entry: null };
					// the same command an agent sends with its own translation (captions.add_translation)
					const applied = target.apply({
						commands: [
							{
								type: "captions.add_translation",
								params: { language, track_id: track.id, lines },
							},
						],
						actor: "system",
						label: TRANSLATED_CAPTIONS_LABEL,
					});
					if (!applied.ok) throw rejected("translated subtitles", applied);
					return {
						...summary,
						entry: (applied.entry ?? null) as unknown as Json,
					};
				},
			};
		},
	};
}

export function captionsJobTypes(set: ProviderSet): JobType[] {
	return [captionsGenerateJob(set), captionsTranslateJob(set)];
}
