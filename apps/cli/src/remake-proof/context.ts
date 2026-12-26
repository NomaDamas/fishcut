import type { ShotEvidence } from "@fishcut/core/remake";
import type { Runner } from "../capcut-proof/types.ts";
import type { LoadedAnalysis } from "./analysis.ts";
import type { TrackMotionFacts } from "./previz-clip.ts";
import type { ManifestRef } from "./refs.ts";
import type { Thresholds } from "./thresholds.ts";

// What every remake check shares. One object per run so tests can inject the runner, the references and the analysis.

export interface RemakeSummary {
	readonly schema: "fishcut.remake-summary";
	/** `stub` (the harness built it from the analysis) or `command` (the remake command did). */
	readonly remake: "stub" | "command";
	readonly reference: string;
	readonly bgm: readonly {
		readonly file: string;
		readonly at_us: number;
		readonly source: string;
		readonly license: string;
		readonly score: number | null;
		/** `confirmed`, `candidate` or `unconfirmed` (reference bgm); a cover stays unconfirmed. Absent = confirmed. */
		readonly status?: string;
		/** sha256 of the placed original-song audio. */
		readonly sha256?: string;
	}[];
	readonly sfx: readonly {
		readonly file: string;
		readonly at_us: number;
		readonly type: string;
		readonly source: string;
		readonly license: string;
		readonly score: number | null;
	}[];
	readonly cuts: readonly {
		readonly index: number;
		readonly start_us: number;
		readonly end_us: number;
		/** `harness` or `previz`; anything else (`stub`, `placeholder`) is a placeholder clip. */
		readonly method: string;
		/** False: the cut still shows a 자리 클립 (its method's clip is not made yet), counted as a placeholder. */
		readonly filled?: boolean;
		/** Who chose the method (`method-file`, `review` for a 판독-decided kind, `evidence`, `default`) and why. */
		readonly decided_by?: string;
		readonly reason?: string;
		/** The detector reading `decideMethod` used for this cut (null when it read none). */
		readonly evidence?: ShotEvidence | null;
		/** The cut's clip in the remake project (absolute; null for a placeholder). */
		readonly clip?: string | null;
		/** What the clip's producer measured (previz: `track_motion`, `wrist_travel`). */
		readonly facts?: {
			readonly track_motion?: TrackMotionFacts | null;
			readonly wrist_travel?: { track: number; drawn: number } | null;
		} | null;
	}[];
	/** Text 조각: each with the OCR readings (analysis caption ids) it holds (#1488). */
	readonly texts?: readonly {
		readonly caption_id: string;
		readonly caption_ids?: readonly string[];
	}[];
	/** Items not placed, with the reason; `what: "text"` names an OCR reading dropped as noise or footage print. */
	readonly skipped?: readonly {
		readonly what: string;
		readonly id: string;
		readonly reason: string;
	}[];
}

export interface BuiltRemake {
	readonly ref: ManifestRef;
	readonly media: string;
	readonly analysis: LoadedAnalysis;
	readonly draft: string;
	readonly summary: RemakeSummary;
	readonly dir: string;
}

export interface RemakeSettings {
	readonly root: string;
	readonly runDir: string;
	readonly run: Runner;
	/** Daemon variables (throwaway data and projects folders) and the pinned ffmpeg. */
	readonly env: Readonly<Record<string, string>>;
	readonly refsDir: string;
	readonly refs: readonly ManifestRef[];
	readonly stub: boolean;
	readonly calibrate: boolean;
	readonly skipProof: boolean;
	/** Writes `thresholds.json` here when calibrating; the checks read the committed file otherwise. */
	readonly thresholds?: Thresholds;
	readonly thresholdsFile: string;
	/** Prefix that serialises heavy jobs (render), empty for none. */
	readonly heavy: readonly string[];
	readonly build?: (
		ref: ManifestRef,
	) => Promise<BuiltRemake | { problem: string }>;
}
