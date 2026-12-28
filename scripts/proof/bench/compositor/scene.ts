// The bench scene and text samples, shared by both candidates (browser and Skia) and the bench driver.
// The scene is a current document (packages/core/test/fixtures/four-split.ts) planned by the core planner; the
// candidates draw its frame plans with the core drawPlan. Text layout runs once in the driver (HarfBuzz) and
// reaches the candidates as a layout table, so the Electron page bundle does not load the WASM shaper.

import {
	Planner,
	type TextTable,
	tableLayouter,
} from "../../../../packages/core/planner/index.ts";
import {
	FOUR_SPLIT,
	type FourSplitOptions,
	fourSplitDocument,
} from "../../../../packages/core/test/fixtures/four-split.ts";

export const WIDTH = FOUR_SPLIT.width;
export const HEIGHT = FOUR_SPLIT.height;
export const FPS = FOUR_SPLIT.fps.num / FOUR_SPLIT.fps.den;
/** Output length in frames (2 s, the length of every fixture). */
export const FRAMES = FOUR_SPLIT.frames;
export const SOURCE_FRAMES = 60;

export const FONT_FAMILY = FOUR_SPLIT.font.family;
export const FONT_WEIGHT = FOUR_SPLIT.font.weight;
/** Relative to the repository root. */
export const FONT_PATH = "packages/core/library/fonts/Pretendard-SemiBold.otf";
export const FIXTURES = "scripts/proof/bench/compositor/fixtures";

export const CLIPS = FOUR_SPLIT.clips;
export const OVERLAY = FOUR_SPLIT.overlay;

export function font(size: number): string {
	return `${FONT_WEIGHT} ${size}px ${FONT_FAMILY}`;
}

/** The caption (default on) and the alpha clip (default on); the alpha check turns them off. */
export type SceneOptions = FourSplitOptions;

/**
 * 4-split layout: four 540x960 clips in the quadrants (each starting at a different source frame), an alpha
 * clip in the middle, and an animated Korean caption, as a planner over the bench document.
 */
export function benchPlanner(options: SceneOptions, text: TextTable): Planner {
	return new Planner(fourSplitDocument(options), {
		text: tableLayouter(text),
	});
}

/** Korean text samples for the layout check: line breaks (keep-all) and letter spacing against Chrome HTML. */
export interface TextSample {
	id: string;
	text: string;
	size: number;
	maxWidth: number;
	lineHeight: number;
	letterSpacing: number;
}

export const TEXT_SAMPLES: TextSample[] = [
	{
		id: "caption",
		text: FOUR_SPLIT.caption,
		size: 64,
		maxWidth: 900,
		lineHeight: 84,
		letterSpacing: -1,
	},
	{
		id: "spaced",
		text: "오늘은 합성기 시험판으로 네 칸 화면 위에 한글 자막을 올려 봅니다.",
		size: 64,
		maxWidth: 900,
		lineHeight: 84,
		letterSpacing: 4,
	},
	{
		id: "long-word",
		text: "띄어쓰기없이길게이어지는한국어문장도 keep-all 규칙으로 줄을 바꾼다, 123,456원!",
		size: 56,
		maxWidth: 800,
		lineHeight: 76,
		letterSpacing: 0,
	},
	{
		id: "mixed",
		text: "괄호(테스트)와 따옴표 '인용' 그리고 English words mixed 안에서도 자간이 맞아야 합니다.",
		size: 48,
		maxWidth: 700,
		lineHeight: 64,
		letterSpacing: -0.96,
	},
];

/** Fixed pseudo-random seek targets (output frames), the same for both candidates. */
export const SEEK_TARGETS = [
	41, 7, 55, 23, 0, 33, 59, 14, 48, 29, 3, 52, 18, 37, 11, 44, 26, 57, 9, 31,
];
