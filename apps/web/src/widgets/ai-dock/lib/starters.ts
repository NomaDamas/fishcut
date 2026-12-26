// Prompts a person can begin with. A starter fills the prompt and waits for the person's own words (the dock, the home); a
// suggestion under a video on a phone is a whole request and goes as it is (#2520).
import type { VideoDocument } from "@fishcut/core/document";
import { LANGUAGE_LABEL } from "@/features/language-version";

export interface Starter {
	label: string;
	prompt: string;
}

/** For a video that does not exist or is still empty. */
export const PLAN_STARTERS: readonly Starter[] = [
	{
		label: "첫 장면 구상",
		prompt: "첫 장면을 어떻게 시작하면 좋을지 두 가지 아이디어를 제안해 줘.",
	},
	{
		label: "쇼츠 구성 잡기",
		prompt:
			"이 쇼츠의 구성을 함께 잡아 줘. 먼저 주제와 시청자에 대해 물어봐 줘.",
	},
];
export const EDIT_STARTERS: readonly Starter[] = [
	{
		label: "타임라인 요약",
		prompt: "현재 타임라인을 읽고 장면 순서와 길이를 요약해 줘.",
	},
	{
		label: "편집할 구간 찾기",
		prompt: "현재 타임라인에서 흐름을 다듬을 구간과 그 이유를 제안해 줘.",
	},
];

/** A phone's home, for a new video. */
export const HOME_STARTERS: readonly Starter[] = [
	{
		label: "제품 소개 20초로",
		prompt:
			"제품 소개 쇼츠를 20초로 만들어 줘. 먼저 어떤 제품이고 누가 볼지 물어봐 줘.",
	},
	...PLAN_STARTERS,
];

/** Whole requests about a reference that was just brought into the video (#2717). */
export const referenceSuggestions = (footage: boolean): string[] => [
	"구성과 컷 길이를 분석해 줘",
	// a video without footage has no captions to change
	...(footage ? ["이 자막 모양으로 바꿔 줘"] : []),
];

/** Whether the video has anything on its timeline yet. */
export const hasFootage = (
	doc: Pick<VideoDocument, "tracks"> | undefined,
): boolean => !!doc?.tracks.some((track) => track.segments.length > 0);

/** What a phone's conversation about a video can begin with, where no whole request (`videoSuggestions`) says it better. */
export function videoStarters(
	doc: Pick<VideoDocument, "tracks" | "language" | "derived_from">,
): readonly Starter[] {
	const { language, derived_from } = doc;
	// a language version begins with the words of its source
	if (derived_from && language && language !== derived_from.language) {
		const name = Object.hasOwn(LANGUAGE_LABEL, language)
			? LANGUAGE_LABEL[language]
			: undefined;
		if (name)
			return [
				{
					label: `대본을 ${name}로`,
					prompt: `대본과 화면 글자를 ${name}로 옮겨 줘. 줄의 수와 순서는 그대로 둬.`,
				},
			];
	}
	return hasFootage(doc) ? [] : PLAN_STARTERS;
}

/** A video this long is offered a shorter cut. */
const LONG_US = 40_000_000;

/** Whole requests for a video that has footage, as a person would say them. */
export const videoSuggestions = ({
	duration_us,
	edited,
}: {
	duration_us: number;
	/** The last edit of the video is Pi's. */
	edited: boolean;
}): string[] => [
	...(edited ? ["조금 더 과감하게"] : []),
	"첫 3초를 더 세게",
	...(duration_us > LONG_US ? ["10초 줄여 줘"] : []),
	"나레이션을 차분하게",
];
