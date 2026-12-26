// Language version (glossary 언어판, #682): a new project in another language made from a project. Pure: the daemon
// makes the folder, copies the asset files the new document still uses and writes it (apps/server/src/bundle.ts).
//
// What the new document keeps and empties:
//   keeps    canvas, tracks (the frame), every segment except narration and subtitles, their transforms, anchors
//            and hand edits, every asset except the narration's and subtitles' (references stay, with their
//            notes: glossary 레퍼런스, #904), slots, the script lines (ids, text, speakers) as the draft to translate. Word anchors need the words they name, so the lines stay; script.set with the
//            translated lines moves each anchor to the same place in its line (commands/script.ts).
//   empties  narration (segments on the frame's narration tracks and audio made by a speech provider: provenance
//            params.language), subtitles (the frame's subtitle tracks; subtitles.build makes them again from the new
//            words), every measured word time (bound segments go back to estimated, so script.estimate lays them
//            out for the new language), this video's readings (`script.readings`: they are the source language's words, #2168), timeline notes (they are about the source's timeline).
//   records  a new id, `language`, and `derived_from` (source id, folder, revision, hash, language).
// `languageCheck` lists what is still not in the target language: script lines and text segments with letters of
// another script (speech rules.json `letters`), and the pictures (image and video segments) a person checks by eye,
// since there is no OCR here.
import { dropUnusedAssets } from "../commands/edit.ts";
import type { CommandRunner } from "../commands/index.ts";
import {
	allTracks,
	DOCUMENT_VERSION,
	findAsset,
	hashDocument,
	type Segment,
	type Track,
	type VideoDocument,
} from "../document/index.ts";
import { expandCompounds } from "../planner/compound.ts";
import { SPEECH_RULES } from "../providers/speech/estimate.ts";
import { frameOfDocument, frameTrackRoles } from "../templates/index.ts";

/** Languages a version can be made in: the ones with speech rules (estimate, narration, letters). */
export const VERSION_LANGUAGES = Object.keys(SPEECH_RULES.languages);

/** Unicode scripts the check can name. A letter in none of them is "Other". */
const SCRIPTS = [
	"Latin",
	"Hangul",
	"Han",
	"Hiragana",
	"Katakana",
	"Cyrillic",
	"Greek",
	"Arabic",
	"Hebrew",
	"Thai",
	"Devanagari",
] as const;
const SCRIPT_RE = new Map(
	SCRIPTS.map((s) => [s, new RegExp(`\\p{Script=${s}}`, "u")] as const),
);

export class LanguageVersionError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

/** The letter scripts a language may use (speech rules.json). Throws for a language without rules. */
export function allowedLetters(language: string): readonly string[] {
	const rules = (
		SPEECH_RULES.languages as {
			[lang: string]: { letters?: readonly string[] };
		}
	)[language];
	if (!rules?.letters)
		throw new LanguageVersionError(
			"language_unsupported",
			`language "${language}" has no speech rules (${VERSION_LANGUAGES.join(", ")})`,
		);
	return rules.letters;
}

/** Scripts of the letters in `text` that `allowed` does not list, in order of first appearance. */
export function foreignScripts(
	text: string,
	allowed: readonly string[],
): string[] {
	const found: string[] = [];
	for (const ch of text) {
		if (!/\p{L}/u.test(ch)) continue;
		let script = "Other";
		for (const [name, re] of SCRIPT_RE)
			if (re.test(ch)) {
				script = name;
				break;
			}
		if (!allowed.includes(script) && !found.includes(script))
			found.push(script);
	}
	return found;
}

export interface LanguageCheckItem {
	/** `line`: a script line; `text`: a text segment; `picture`: an image or video segment to look at. */
	readonly kind: "line" | "text" | "picture";
	/** Line id or segment id. */
	readonly id: string;
	readonly text?: string;
	readonly at_us?: number;
	readonly track_id?: string;
	/** Scripts found that the language does not use (empty for pictures). */
	readonly scripts: readonly string[];
}

export interface LanguageCheck {
	readonly language: string;
	/** True when no line and no text segment has letters of another script. Pictures do not count. */
	readonly ok: boolean;
	readonly items: readonly LanguageCheckItem[];
}

/** What is still not in `language`: lines and text segments with other letters, then the pictures to look at. */
export function languageCheck(
	doc: VideoDocument,
	language: string,
): LanguageCheck {
	const allowed = allowedLetters(language);
	const items: LanguageCheckItem[] = [];
	for (const line of doc.script.lines) {
		const scripts = foreignScripts(line.text, allowed);
		if (scripts.length > 0)
			items.push({ kind: "line", id: line.id, text: line.text, scripts });
	}
	const pictures: LanguageCheckItem[] = [];
	for (const track of expandCompounds(doc).tracks)
		for (const s of track.segments) {
			const asset = findAsset(doc, s.asset_id);
			if (!asset) continue;
			if (asset.kind === "text" && typeof asset.props.text === "string") {
				const scripts = foreignScripts(asset.props.text, allowed);
				if (scripts.length > 0)
					items.push({
						kind: "text",
						id: s.id,
						text: asset.props.text,
						at_us: s.at_us,
						track_id: track.id,
						scripts,
					});
			} else if (asset.kind === "image" || asset.kind === "video")
				pictures.push({
					kind: "picture",
					id: s.id,
					at_us: s.at_us,
					track_id: track.id,
					...(asset.name !== undefined ? { text: asset.name } : {}),
					scripts: [],
				});
		}
	const byTime = (a: LanguageCheckItem, b: LanguageCheckItem) =>
		(a.at_us ?? 0) - (b.at_us ?? 0);
	return {
		language,
		ok: items.length === 0,
		items: [
			...items.filter((i) => i.kind === "line"),
			...items.filter((i) => i.kind === "text").sort(byTime),
			...pictures.sort(byTime),
		],
	};
}

export interface LanguageVersionOptions {
	readonly language: string;
	/** Name of the new document (default `<source name> (<language>)`). */
	readonly name?: string;
	/** New document id (default a fresh UUID). */
	readonly id?: string;
	/** Where the source lives and which revision it is, recorded in derived_from. */
	readonly source: { readonly path: string; readonly revision: number };
	/** The source's language when the document has none (its script style's). */
	readonly sourceLanguage?: string;
}

export interface LanguageVersionReport {
	readonly language: string;
	readonly source_language: string | null;
	/** Segment ids taken out, by what they were. */
	readonly removed: {
		readonly narration: readonly string[];
		readonly subtitles: readonly string[];
	};
	/** Asset ids no segment used any more (their files are not copied). */
	readonly dropped_assets: readonly string[];
	readonly dropped_notes: number;
	/** Word times taken out (the new narration measures them again). */
	readonly cleared_word_times: number;
	readonly lines: number;
	readonly check: LanguageCheck;
}

/** Follow placed compounds once, including shared inner timelines. Unplaced library assets keep their source contents. */
function placedTracks(doc: VideoDocument): Map<string, Track> {
	const tracks = new Map(doc.tracks.map((t) => [t.id, t]));
	const innerById = new Map(doc.assets.map((a) => [a.id, a.timeline]));
	for (const t of tracks.values())
		for (const s of t.segments)
			for (const inner of innerById.get(s.asset_id)?.tracks ?? [])
				tracks.set(inner.id, inner);
	return tracks;
}

/** Narration and subtitle segments of a document (see the file comment). */
export function spokenSegments(doc: VideoDocument) {
	return spokenOnTracks(doc, placedTracks(doc).values());
}

function spokenOnTracks(
	doc: VideoDocument,
	tracks: Iterable<Track>,
): {
	narration: string[];
	subtitles: string[];
} {
	const frame = frameOfDocument(doc);
	// a recorded frame that no longer exists (canvas-dark, #2178): the roles the document's own tracks carry
	const carried =
		frame || doc.frame === undefined ? undefined : frameTrackRoles(doc);
	const roleTracks = (role: string) =>
		new Set(
			frame
				? frame.tracks.filter((t) => t.role === role).map((t) => t.id)
				: [...(carried ?? [])].filter(([, r]) => r === role).map(([id]) => id),
		);
	const narrationTracks = roleTracks("narration");
	const subtitleTracks = roleTracks("subtitle");
	const narration: string[] = [];
	const subtitles: string[] = [];
	for (const track of tracks)
		for (const s of track.segments) {
			if (subtitleTracks.has(track.id)) subtitles.push(s.id);
			else if (narrationTracks.has(track.id) || isSpeech(doc, track, s))
				narration.push(s.id);
		}
	return { narration, subtitles };
}

/** Audio a speech provider made: its asset's provenance names a language. */
function isSpeech(doc: VideoDocument, track: Track, s: Segment): boolean {
	if (track.type !== "audio") return false;
	const params = findAsset(doc, s.asset_id)?.provenance?.params;
	return typeof params?.language === "string";
}

/** The language version of `doc` (see the file comment). Throws LanguageVersionError. */
export function deriveLanguageVersion(
	doc: VideoDocument,
	runner: CommandRunner,
	options: LanguageVersionOptions,
): { doc: VideoDocument; report: LanguageVersionReport } {
	const language = options.language;
	allowedLetters(language);
	const sourceLanguage = doc.language ?? options.sourceLanguage;
	if (sourceLanguage === language)
		throw new LanguageVersionError(
			"same_language",
			`the project is already in ${language}; pick another language`,
		);
	const placed = placedTracks(doc);
	const removed = spokenOnTracks(doc, placed.values());
	const spoken = new Set([...removed.narration, ...removed.subtitles]);
	const outerIds = doc.tracks.flatMap((t) =>
		t.segments.filter((s) => spoken.has(s.id)).map((s) => s.id),
	);
	let next = doc;
	if (outerIds.length > 0) {
		const r = runner.apply(
			doc,
			outerIds.map((segment_id) => ({
				type: "segment.delete",
				params: { segment_id },
			})),
			{ actor: "system" },
		);
		if (!r.ok)
			throw new LanguageVersionError(
				"derive_failed",
				`taking out narration and subtitles failed: ${r.errors.map((e) => e.message).join("; ")}`,
			);
		next = r.doc;
	}
	// only the assets of the segments taken out: references and other unplaced assets stay
	const removedAssets = allTracks(doc).flatMap((t) =>
		t.segments.filter((s) => spoken.has(s.id)).map((s) => s.asset_id),
	);
	// The derived document owns these edits; its source and the command layer's read-only inner timelines stay intact.
	const resetsTiming = (s: Segment) =>
		!!s.anchors && s.timing === "measured" && !s.edited?.timing;
	const versionTrack = (t: Track): Track => {
		if (!t.segments.some((s) => spoken.has(s.id) || resetsTiming(s))) return t;
		return {
			...t,
			segments: t.segments
				.filter((s) => !spoken.has(s.id))
				.map((s) => (resetsTiming(s) ? { ...s, timing: "estimated" } : s)),
		};
	};
	next = {
		...next,
		tracks: next.tracks.map(versionTrack),
		assets: next.assets.map((a) => {
			const inner = a.timeline;
			if (!inner) return a;
			const tracks = inner.tracks.map((t) =>
				placed.has(t.id) ? versionTrack(t) : t,
			);
			if (tracks.every((t, i) => t === inner.tracks[i])) return a;
			if (a.capcut)
				throw new LanguageVersionError(
					"derive_failed",
					`compound ${a.id} needs changes inside a read-only CapCut subdraft; update that compound in CapCut before making a language version`,
				);
			return { ...a, timeline: { ...inner, tracks } };
		}),
		slots: next.slots.flatMap((s) => {
			if (!s.targets.some((t) => spoken.has(t.segment_id))) return [s];
			const targets = s.targets.filter((t) => !spoken.has(t.segment_id));
			return targets.length ? [{ ...s, targets }] : [];
		}),
	};
	next = dropUnusedAssets(next, removedAssets, { keepFiles: false });
	const kept = new Set(next.assets.map((a) => a.id));
	const dropped = doc.assets.filter((a) => !kept.has(a.id)).map((a) => a.id);

	let cleared = 0;
	const lines = next.script.lines.map((l) => ({
		...l,
		words: l.words.map((w) => {
			if (w.start_us === undefined && w.end_us === undefined) return w;
			cleared++;
			return { id: w.id, text: w.text };
		}),
	}));
	// the draft links stay with the source: a CapCut draft was made from that project, not from its language version
	const {
		notes,
		language: _l,
		derived_from: _d,
		draft_links: _links,
		...rest
	} = next;
	const keptNotes = (notes ?? []).filter((n) => n.reference_id !== undefined);
	const derived: VideoDocument = {
		...rest,
		...(keptNotes.length > 0 ? { notes: keptNotes } : {}),
		version: DOCUMENT_VERSION,
		id: options.id ?? crypto.randomUUID(),
		name: options.name ?? `${doc.name} (${language})`,
		script: { lines },
		language,
		derived_from: {
			document_id: doc.id,
			path: options.source.path,
			revision: options.source.revision,
			document_hash: hashDocument(doc),
			...(sourceLanguage !== undefined ? { language: sourceLanguage } : {}),
		},
	};
	return {
		doc: derived,
		report: {
			language,
			source_language: sourceLanguage ?? null,
			removed,
			dropped_assets: dropped,
			dropped_notes: (notes?.length ?? 0) - keptNotes.length,
			cleared_word_times: cleared,
			lines: lines.length,
			check: languageCheck(derived, language),
		},
	};
}
