// The hook the remake fills a 컷 through (goal reference-remake rows 7 and 8). `reference remake` asks the producer of
// the cut's method for a clip; a producer that returns one makes the 컷 a real 조각 (`filled: true` in the summary),
// none (or no producer yet) leaves a placeholder card tagged with the method and the shot id. Row 7 sets
// `CUT_CLIP_PRODUCERS.harness` (free harness clips: images, templates, HyperFrames, text, shapes), row 8 sets
// `CUT_CLIP_PRODUCERS.previz` (CozyClay previz from the shot's framing and camera). A producer runs before the one
// history entry is built, writes only into `workDir`, and makes no paid call.

import type { RecordCaption, RecordShot } from "@fishcut/core/providers";
import type { CutMethod, PlannedCut } from "@fishcut/core/remake";

export interface CutClipRequest {
	readonly cut: PlannedCut;
	/** The analysed shot (framing, camera, production). */
	readonly shot: RecordShot;
	/** The captions that sit in the cut (the remake places them itself as text 조각; a producer must not bake them). */
	readonly captions: readonly RecordCaption[];
	/** The reference's own video file and its picture. */
	readonly reference: {
		readonly file: string;
		readonly width: number | null;
		readonly height: number | null;
		readonly fps: number | null;
	};
	/** The remake's canvas. */
	readonly canvas: {
		readonly width: number;
		readonly height: number;
		readonly fps?: { readonly num: number; readonly den: number };
	};
	/** A folder of this cut only, inside the remake project. */
	readonly workDir: string;
	readonly signal?: AbortSignal;
	/** A line for the person running the remake (why a producer returned nothing). */
	readonly log?: (line: string) => void;
	/** The reference's id and the project that holds it (the previz job reads its 분석 기록 there). */
	readonly referenceId?: string;
	readonly sourceProjectDir?: string;
	/** Shot ids of every cut of the remake with the same method (a producer that draws a reference's cuts in one run asks for all). */
	readonly siblings?: readonly string[];
	/** Unique to one remake invocation, so a completed or failed daemon job cannot leak into a later invocation. */
	readonly runToken?: string;
	/** Runs a daemon job and waits for it (the remake's own runner); absent in unit tests that need none. */
	readonly runJob?: (
		type: string,
		params: { [k: string]: unknown },
	) => Promise<
		{ ok: true; result: { [k: string]: unknown } } | { ok: false; why: string }
	>;
}

export interface CutClip {
	/** Absolute path of the clip: an mp4/mov (`video`) or a png/jpg (`image`), the cut's length or longer. */
	readonly file: string;
	readonly kind: "video" | "image";
	/** Who made it (`cozyclay`, `hyperframes`, ...), recorded in the summary and the asset's provenance. */
	readonly producer: string;
	/** What the producer measured that a check reads back (previz: the track's motion, `track_motion`). */
	readonly facts?: { readonly [key: string]: unknown };
}

export type CutClipProducer = (req: CutClipRequest) => Promise<CutClip | null>;

/** One producer per method; rows 7 and 8 set theirs. Tests may set and reset entries. */
export const CUT_CLIP_PRODUCERS: { [method in CutMethod]?: CutClipProducer } =
	{};
