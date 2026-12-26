// VisualManim: draw a Manim diagram (docs/glossary.md "Manim 도식": a ManimGL scene folder, `scene.py` with class
// `Main`) into one clip on a clock. The request is plain data: the scene folder, the clock (frame rate, length, the
// named cue times and scene spans, all measured from the clip's first frame) and the picture size. The provider never
// sees the video document; the daemon (apps/server/src/manim-jobs.ts) reads the cue times off the script words and
// turns the clip into one asset and one segment.
import type { ModelEntry } from "../catalog.ts";
import type { RunContext } from "../provider.ts";

/** The clock a scene runs on (the reference `build/timeline.json` and `build/cues.json`, packages/core/providers/visual/manim/clock.py). */
export interface ManimClock {
	/** Whole frames per second. */
	readonly fps: number;
	/** Length of the clip; the clip has at least one frame, rounded to the nearest whole frame (ties up). */
	readonly duration_us: number;
	/** `self.cue(group, key)` in the scene: µs from the clip's first frame. */
	readonly cues: {
		readonly [group: string]: { readonly [key: string]: number };
	};
	/** `self.tl.start(id)`, `self.tl.end(id)`: spans in µs from the clip's first frame. */
	readonly scenes: readonly {
		readonly id: string;
		readonly start_us: number;
		readonly end_us: number;
	}[];
}

export interface ManimRequest {
	readonly model: ModelEntry;
	/** Absolute folder holding `scene.py` and the data files it reads (`data("numbers.json")`). Read only. */
	readonly dir: string;
	readonly clock: ManimClock;
	/** Picture size in px (the canvas). The scene places text in 1080x1920 page pixels whatever the size. */
	readonly w: number;
	readonly h: number;
	/** Absolute path of the H.264 MP4 to write. Its folder is created. */
	readonly out: string;
}

export interface ManimClip {
	/** Absolute path of the clip. */
	readonly file: string;
	readonly frames: number;
	readonly fps: number;
	readonly w: number;
	readonly h: number;
	readonly duration_us: number;
	readonly sha256: string;
	readonly bytes: number;
	/** Hash of what made the clip (scene files, clock, size, the Manim runner and its ManimGL pin). */
	readonly recipe: string;
	/** ManimGL's `WARN: cue ... late` lines: a play() ran past the next cue. Empty when every cue was on time. */
	readonly late: readonly string[];
}

export interface VisualManim {
	renderManim(req: ManimRequest, ctx: RunContext): Promise<ManimClip>;
}

/** The scene file every Manim diagram folder has, and the class the runner draws (prerender.py SCENE_CLASS). */
export const MANIM_SCENE_FILE = "scene.py";
export const MANIM_SCENE_CLASS = "Main";
