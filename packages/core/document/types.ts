// Stored shape of a Fishcut video document. Plain JSON only: no classes, no Dates, no undefined values.
// Treat every value as deeply immutable; edits produce a new document (commands own that, not this module).

import type { Json, Stage3dModuleKind } from "../kernel/index.ts";
import type { AudioMixSnapshot } from "../templates/audio-mix.ts";
import type { Frame, Style, TextStylePreset } from "../templates/catalog.ts";
import type { Guide, GuideGrid } from "./guides.ts";

export const DOCUMENT_SCHEMA = "fishcut.video-document";
export const DOCUMENT_VERSION = 18;

/**
 * Asset kind of a reference (glossary 레퍼런스): a video put into the project to be analysed, never placed on a
 * track, so it is never part of the exported video. Notes with `reference_id` sit on its own time.
 */
export const REFERENCE_KIND = "reference";

/** Shown before a 내려받기 (screen and CLI): what a reference is for, and whose rights the video stays under. */
export const REFERENCE_RIGHTS_NOTICE =
	"레퍼런스는 분석용입니다. 남의 영상은 그 영상의 권리자 것이라 내보내는 영상에 들어가지 않습니다. 내려받기 전에 사이트 약관과 영상의 사용 조건을 확인하세요.";

/**
 * The CapCut field (version 11, #1298): the imported CapCut object of this node minus its child nodes, under CapCut's
 * own names. The validator checks only that it is an object; commands never read or change it and carry it with the
 * node they keep; only the CapCut codec reads it (packages/core/document/README.md "CapCut 칸").
 */
export type CapcutFields = { readonly [key: string]: Json };

/**
 * Kind of a CapCut 조각 the core cannot draw (stickers, effects, filters, unmapped text, missing media): its time and
 * place are core fields, the rest stays in its `capcut` field. It draws nothing and makes no sound.
 */
export const CAPCUT_KIND = "capcut";

/**
 * Kind of a 복합 조각 (glossary): an asset that owns an inner timeline (`Asset.timeline`, version 12, #1368). Its
 * 조각 play that timeline like a video file: the source range is a range of the inner timeline, and the placement,
 * speed and volume of the outer 조각 apply to everything inside. CapCut's compound clip (docs/capcut/field-map.md "복합 조각").
 */
export const COMPOUND_KIND = "compound";

/** Integer microseconds. Every time in the document uses this unit. */
export type Us = number;

/** Visual tracks draw by `layer`; audio tracks mix and have no layer. */
export type TrackType = "visual" | "audio";
export const TRACK_TYPES: readonly TrackType[] = ["visual", "audio"];

/** Planned (from the script or a guess) vs aligned to real audio. */
export type Timing = "estimated" | "measured";
export const TIMINGS: readonly Timing[] = ["estimated", "measured"];

/** How the value moves from this keyframe to the next one. The planner computes the values. */
export type Interpolation = "linear" | "hold" | "bezier";
export const INTERPOLATIONS: readonly Interpolation[] = [
	"linear",
	"hold",
	"bezier",
];

export interface Keyframe {
	/** Relative to the segment start, 0..duration_us. */
	readonly at_us: Us;
	readonly value: number;
	readonly interp: Interpolation;
	/** Cubic bezier control points [x1, y1, x2, y2], x in 0..1. Only with interp "bezier". */
	readonly bezier?: readonly [number, number, number, number];
}

/** Per-kind fields. The kind class declares and validates them. */
export type Props = { readonly [field: string]: Json };

export interface WordAnchor {
	readonly word_id: string;
	readonly edge: "start" | "end";
	readonly offset_us: Us;
}

export interface SourceRange {
	readonly in_us: Us;
	readonly out_us: Us;
}

/** Original timeline-to-source mapping retained by a slice. Negative offsets extend the original start. */
export interface SourceClock {
	readonly source: SourceRange;
	readonly duration_us: Us;
	readonly offset_us: Us;
	readonly speed?: readonly Keyframe[];
}

export interface Segment {
	readonly id: string;
	readonly kind: string;
	readonly asset_id: string;
	/** Position on the timeline. */
	readonly at_us: Us;
	readonly duration_us: Us;
	/** Range of the asset that plays. Only for timed kinds (video, audio). Speed = (out - in) / duration. */
	readonly source?: SourceRange;
	readonly source_clock?: SourceClock;
	readonly timing: Timing;
	/** Optional binding of the segment edges to script words. */
	readonly anchors?: { readonly start?: WordAnchor; readonly end?: WordAnchor };
	readonly props: Props;
	/** One keyframe column per animatable prop. */
	readonly keyframes?: { readonly [prop: string]: readonly Keyframe[] };
	/** Fields a person changed by hand; regeneration must keep them. Keys: see EDITABLE_COMMON, "props.<f>", "keyframes.<f>". */
	readonly edited?: { readonly [field: string]: true };
	/**
	 * A 3D cut segment only (#837, version 8): the 3D kit modules and values a person picked for this cut, laid over the
	 * cut that made its asset (`provenance.params.cut`). Changing it renders nothing; 다시 만들기 (`visual3d.regenerate_cut`)
	 * renders the cut with it, and it stays on the segment afterwards (a person's choice survives later regenerations).
	 */
	readonly stage3d_cut?: Stage3dCutEdits;
	/**
	 * 조각 끄기 (glossary, #1168, version 10): the segment stays on its track but the planner leaves it out of the
	 * picture and the sound. Only `true` is stored; absent = on.
	 */
	readonly disabled?: true;
	/** CapCut's fields of this 조각 and its segment-owned CapCut entries (see CapcutFields). */
	readonly capcut?: CapcutFields;
}

/** A person's choices for one 3D cut: module ids, the seed, and module values by module kind (`segment.stage3d_cut`). */
export interface Stage3dCutEdits {
	readonly stage?: string;
	readonly camera?: string;
	readonly motion?: string;
	readonly look?: string;
	readonly prop?: string;
	readonly seed?: number;
	readonly params?: {
		readonly [kind in Stage3dModuleKind]?: { readonly [name: string]: Json };
	};
}

/**
 * The main track mark (glossary 메인 트랙, docs/editor-structure.md 3). At most one visual track has it. `magnet`
 * (glossary 자석) is the edit rule the commands follow on it, kept in the document so the same command gives the
 * person and the AI the same result.
 */
export interface MainTrack {
	readonly magnet: boolean;
}

export interface Track {
	readonly id: string;
	readonly type: TrackType;
	readonly name: string;
	/** Visual tracks only. Higher draws on top. Unique among visual tracks. */
	readonly layer?: number;
	readonly muted: boolean;
	readonly hidden: boolean;
	readonly locked: boolean;
	/** Present on the main track only (version 9). */
	readonly main?: MainTrack;
	readonly segments: readonly Segment[];
	/** CapCut's fields of this track (see CapcutFields). */
	readonly capcut?: CapcutFields;
}

/** Where the bytes are: a registered root plus a portable relative path, pinned by sha256. */
export interface Locator {
	readonly root: string;
	readonly path: string;
	readonly sha256: string;
	readonly bytes?: number;
}

/** Who made a generated asset and from what, so the provider can make it again into the same segment. */
export interface Provenance {
	readonly provider: string;
	/** sha256 of the canonical recipe (parameters). Same hash = same output expected. */
	readonly recipe_hash: string;
	readonly params?: { readonly [key: string]: Json };
	readonly job_id?: string;
}

export interface Asset {
	readonly id: string;
	readonly kind: string;
	readonly name?: string;
	readonly source?: Locator;
	readonly provenance?: Provenance;
	readonly props: Props;
	/**
	 * The inner timeline of a 복합 조각 asset (kind COMPOUND_KIND only, version 12): its own tracks, whose 조각 point at
	 * assets of the document's `assets` list like any other 조각. Time 0 is the start of the inner timeline.
	 */
	readonly timeline?: Timeline;
	/** CapCut's fields of this asset (see CapcutFields). */
	readonly capcut?: CapcutFields;
}

/**
 * A nested timeline (glossary 복합 조각): tracks under the same rules as the document's (one id namespace, layers
 * unique within the timeline, at most one main track). Commands do not edit inside it yet; the planner draws it.
 */
export interface Timeline {
	readonly tracks: readonly Track[];
}

/** A replaceable field of a segment, for templates and AI. field: "asset" or "props.<f>". */
export interface SlotTarget {
	readonly segment_id: string;
	readonly field: string;
}

export interface Slot {
	readonly id: string;
	readonly instruction: string;
	readonly required: boolean;
	readonly targets: readonly SlotTarget[];
}

export interface ScriptWord {
	readonly id: string;
	readonly text: string;
	readonly start_us?: Us;
	readonly end_us?: Us;
}

/**
 * One reading this project sets for a written word, phrase or number with its unit (glossary 이 영상의 읽기): how the
 * voice model is given it. It is the shape of a reading of the reading dictionary
 * (`providers/speech/readings.ts`, `ReadingOverride`) and of the user's dictionary file.
 */
export interface ScriptReading {
	readonly written: string;
	readonly spoken: string;
}

export interface ScriptLine {
	readonly id: string;
	readonly text: string;
	readonly words: readonly ScriptWord[];
	/** Who says the line (a speaker id like `clawd`); the narration job picks that speaker's voice. Absent = narrator. */
	readonly speaker?: string;
}

export interface Canvas {
	readonly width: number;
	readonly height: number;
	/** Frame rate as a fraction; frame snapping is the planner's rule, times stay in µs. */
	readonly fps: { readonly num: number; readonly den: number };
}

/** Open: still to do. Resolved: someone fixed it or decided it needs nothing (see resolution). */
export type NoteStatus = "open" | "resolved";
export const NOTE_STATUSES: readonly NoteStatus[] = ["open", "resolved"];

/** Who wrote a note or resolved it; the same three as a history entry's actor. */
export type NoteActor = "human" | "ai" | "system";
export const NOTE_ACTORS: readonly NoteActor[] = ["human", "ai", "system"];

/**
 * What a note follows. One of segment_id or line_id. `offset_us` is the note time minus the anchor start, so
 * when an edit moves the anchor the note moves with it (rule followNoteAnchors in commands).
 */
export interface NoteAnchor {
	readonly segment_id?: string;
	readonly line_id?: string;
	readonly offset_us: Us;
}

export interface NoteResolution {
	readonly by: NoteActor;
	/** What was done, in the resolver's words. */
	readonly text?: string;
	/** The history entry id that made the fix, when there was one. */
	readonly entry_id?: string;
}

/** A person's or an agent's text at a time of the project (glossary 노트). Not UI state: it is project data. */
export interface Note {
	readonly id: string;
	readonly text: string;
	/**
	 * Timeline time; with `reference_id`, the time on that reference instead (its own 0..length). With an anchor
	 * it follows the anchor.
	 */
	readonly at_us: Us;
	/**
	 * End of the span the note covers (glossary 구간 노트), on the same time as `at_us` and after it. Absent for a
	 * note at one time. An anchored note keeps its length when the anchor moves it.
	 */
	readonly end_us?: Us;
	readonly anchor?: NoteAnchor;
	/** The reference asset (kind REFERENCE_KIND) whose time `at_us` is. A reference note has no anchor. */
	readonly reference_id?: string;
	readonly author: NoteActor;
	readonly status: NoteStatus;
	/** Only with status "resolved". */
	readonly resolution?: NoteResolution;
}

/** A video language: a lowercase ISO 639 code (`ko`, `en`), optionally with a region (`en-us`). */
export const LANGUAGE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/;

/**
 * Where a language version (glossary 언어판, #682) came from: the source project's document id, its folder when the
 * version was made, the revision and the document hash it was made from, and the source language when it had one.
 */
export interface DerivedFrom {
	readonly document_id: string;
	readonly path: string;
	readonly revision: number;
	readonly document_hash: string;
	readonly language?: string;
}

/**
 * Where a sound of a CapCut draft came from (glossary 소리 기록): `reference` (the sound of a reference video, taken
 * out with CapCut's own extract), `library` (an entry of the library or of the local sound kit), `fetched` (a file
 * of 소리 검색, found by its 출처 기록), `file` (a file of the person's; nothing says where it came from).
 */
export const DRAFT_SOUND_ORIGINS = [
	"reference",
	"library",
	"fetched",
	"file",
] as const;
export type DraftSoundOrigin = (typeof DRAFT_SOUND_ORIGINS)[number];

/** What a library entry or a 출처 기록 says about a sound; every field is optional text the source gave. */
export interface DraftSoundSource {
	/** The entry's id in its library (`mix_2903`), or the search source's own id. */
	readonly id?: string;
	readonly title?: string;
	/** The page or file address the sound was taken from. */
	readonly url?: string;
	readonly author?: string;
	/** The license as its source names it (`Mixkit Sound Effects Free License`, `CC BY 4.0`). */
	readonly license?: string;
	readonly license_url?: string;
	/** An SPDX or `LicenseRef-` id of ALLOWED_LICENSES, only when the sound has a 출처 기록. */
	readonly license_id?: string;
}

/** One sound a CapCut draft uses (glossary 소리 기록, 초안 연결). Found by sha256, not by path. */
export interface DraftSound {
	/** The id of the draft's audio entry. Stable inside the draft, so a record is updated, not repeated. */
	readonly key: string;
	/** The entry's name in the draft. */
	readonly name: string;
	/** The file the draft points at (absolute). */
	readonly path: string;
	/** sha256 of that file; absent when the file could not be read when the record was made. */
	readonly sha256?: string;
	readonly origin: DraftSoundOrigin;
	/** With origin `reference`: the reference asset (kind REFERENCE_KIND) the sound was taken from. */
	readonly reference_id?: string;
	/** With origin `library` or `fetched`. */
	readonly source?: DraftSoundSource;
	/** ISO time the record was first made. */
	readonly recorded_at: string;
}

/**
 * A CapCut draft the project is linked to (glossary 초안 연결, version 14, #1533): the project is the record of what the
 * draft was made from, so it outlives the draft folder. Keyed by `path`. Records are only added or updated, never
 * pruned, because a sound the draft no longer uses is still part of what the video was made from.
 */
export interface DraftLink {
	/** The draft folder, canonical absolute path. */
	readonly path: string;
	/** The draft's name (its folder name). */
	readonly name: string;
	/** The draft's own id, for information only (not the identity: a copied draft keeps it). */
	readonly draft_id?: string;
	/** ISO time of the first link. */
	readonly linked_at: string;
	readonly sounds: readonly DraftSound[];
}

export interface VideoDocument {
	readonly schema: typeof DOCUMENT_SCHEMA;
	readonly version: number;
	/** Project UUID. */
	readonly id: string;
	readonly name: string;
	/**
	 * The frame (화면 틀) the document was started from (`frame.apply`), e.g. "canvas". Absent for a document
	 * started without a frame. The template commands, the style check and the editor read it (#947 row 13).
	 */
	readonly frame?: string;
	/**
	 * The script style (대본 스타일) the document was started with (`frame.apply` with `style`, the start screen's
	 * template card, #774), e.g. "dev-demo". Absent when unknown: a document started without one, or from before
	 * this field (nothing is inferred). The style check and the 만들기 steps read it first.
	 */
	readonly style?: string;
	/** Resolved data of an applied runtime template, independent of the installed skills. */
	readonly template_snapshot?: {
		readonly version: 1;
		readonly frame: Omit<Frame, "composition" | "manim">;
		readonly style?: Style;
		readonly textStyles: readonly TextStylePreset[];
		readonly mix: AudioMixSnapshot;
	};
	readonly canvas: Canvas;
	readonly tracks: readonly Track[];
	/** Stored once, referenced by segments through asset_id. */
	readonly assets: readonly Asset[];
	readonly slots: readonly Slot[];
	readonly script: {
		readonly lines: readonly ScriptLine[];
		/** The readings this video sets over the reading dictionary (glossary 이 영상의 읽기). Absent when there are none. */
		readonly readings?: readonly ScriptReading[];
	};
	/** Time-anchored notes (glossary 노트). Absent when there are none. */
	readonly notes?: readonly Note[];
	/** The lines a person put on the preview (glossary 안내선, #2595). Never drawn. Absent when there are none. */
	readonly guides?: readonly Guide[];
	/** The preview's grid (glossary 미리보기 격자, #2595). Never drawn. Absent when there is none. */
	readonly grid?: GuideGrid;
	/** The video's spoken and written language (`LANGUAGE`). Absent: the script style's language decides. */
	readonly language?: string;
	/** Set on a language version (glossary 언어판): the project it was made from. */
	readonly derived_from?: DerivedFrom;
	/** The CapCut drafts this project is linked to and the sounds they use (glossary 초안 연결). Absent when none. */
	readonly draft_links?: readonly DraftLink[];
	/** CapCut's fields of the draft, shared and unreferenced CapCut entries and their order (see CapcutFields). */
	readonly capcut?: CapcutFields;
}

/** Common segment fields a person can mark as edited (besides props.* and keyframes.*). */
export const EDITABLE_COMMON = [
	"at_us",
	"duration_us",
	"source",
	"asset_id",
	"timing",
	"anchors",
] as const;
