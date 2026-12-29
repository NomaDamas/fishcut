// What 시청 유지 says (#2865): a second and what was left at it, the names of its lines, the sentence under the graph and the
// one in its place. Pure.
import type { ChannelMetricVideo } from "@fishcut/core/publishing/metrics-read";
import type { ReportVideo } from "@fishcut/core/publishing/metrics-report";
import {
	EARLY_LEFT_SECOND,
	leftAt,
	leftAtEnd,
	type NoCurveReason,
	type WatchCurve,
	type WatchDrop,
} from "@fishcut/core/publishing/watch-curve";
import type { Theme } from "@/shared/lib";
import { count, dateLabel, wholePercent } from "./numbers.ts";
import type { Platform, TableRow } from "./table.ts";
import { toneName, toneWords, videoName, viewWords } from "./words.ts";

/** `12초`, `7.5초`. */
export const secondWord = (second: number): string =>
	`${Number.isInteger(second) ? second : second.toFixed(1)}초`;

/** `25초에 117% 남음, 평소 59%`; 평소 only where it has a value. */
export const leftWords = (
	second: number,
	left: number,
	usual: number | undefined,
): string =>
	[
		`${secondWord(second)}에 ${wholePercent(left)} 남음`,
		usual === undefined ? undefined : `평소 ${wholePercent(usual)}`,
	]
		.filter(Boolean)
		.join(", ");

const earlyAndEnd = (curve: WatchCurve): string[] => {
	const early = leftAt(curve, EARLY_LEFT_SECOND);
	const end = leftAtEnd(curve);
	return [
		early === undefined
			? undefined
			: `${secondWord(EARLY_LEFT_SECOND)}에 ${wholePercent(early)}`,
		end === undefined ? undefined : `끝에 ${wholePercent(end)}`,
	].filter((word) => word !== undefined);
};

/** The table's small curve for a screen reader: `처음에 124%, 10초에 83%, 끝에 30% 남음`. */
export const curveWords = (curve: WatchCurve): string => {
	const start = leftAt(curve, 0);
	return `${[
		...(start === undefined ? [] : [`처음에 ${wholePercent(start)}`]),
		...earlyAndEnd(curve),
	].join(", ")} 남음`;
};

/** A line of the graph. The tone says that it is the views', as the buttons of this shape do. */
export const lineLabel = (video: ReportVideo, curve: WatchCurve): string => {
	const { tone } = video;
	const left = earlyAndEnd(curve);
	return [
		videoName(video),
		dateLabel(video.publishedAt),
		viewWords(video.values.views?.value),
		left.length ? `${left.join(", ")} 남음` : undefined,
		tone === "low" || tone === "middle" || tone === "high"
			? toneName(tone, true)
			: toneWords(tone),
	]
		.filter(Boolean)
		.join(", ");
};

/** What the 평소 line is called: it is drawn in the text's own ink. */
export const USUAL_LINE: Record<Theme, string> = {
	dark: "흰 선",
	light: "검은 선",
};

/** While there is no 평소 yet; the other graphs say it too. */
export const NO_USUAL =
	"올린 지 하루가 지난 영상이 4편 이상 쌓이면 평소와 견줍니다.";

const NOT_EVERY_SECOND =
	"Instagram과 TikTok은 초마다 남은 비율을 주지 않습니다";

/** Under the graph: what the 평소 line is made of, and which videos have no line. */
export function watchNote({
	theme,
	channel,
	channels,
	usual,
	without,
	others,
}: {
	theme: Theme;
	/** The channel whose videos 평소 is made of, when it is one. */
	channel: string | undefined;
	/** How many YouTube channels it is made of. */
	channels: number;
	/** The videos it is made of; undefined when they are too few for a 평소. */
	usual: number | undefined;
	/** The listed videos without a line. */
	without: number;
	/** Channels of the other services are listed too. */
	others: boolean;
}): string {
	return [
		usual === undefined
			? NO_USUAL
			: `${USUAL_LINE[theme]}이 ${channel ?? `YouTube 채널 ${count(channels)}개의`} 영상 ${count(usual)}편의 평소입니다.`,
		"처음이 100%를 넘는 것은 다시 본 것까지 세기 때문입니다.",
		without
			? `조회가 100회가 안 되는 영상처럼 선이 없는 ${count(without)}편은 표에만 있습니다.`
			: undefined,
		others ? `${NOT_EVERY_SECOND}.` : undefined,
	]
		.filter(Boolean)
		.join(" ");
}

/** TikTok gives these with its Business connection only, so one of them says that the channel has it. */
const hasBusiness = (posts: readonly ChannelMetricVideo[]) =>
	posts.some(
		({ platform, latestValues }) =>
			platform === "tiktok" &&
			(latestValues.avgWatchSeconds !== undefined ||
				latestValues.completionPercent !== undefined),
	);

const TIKTOK_AFTER_BUSINESS =
	"TikTok Business 연결을 승인받으면 평균 시청, 완주율, 초마다 남은 비율이 들어옵니다.";

type Words = { head: string; body?: string };
/** Why a video on YouTube has no curve, the same on its card and in the graph's place. */
const NO_CURVE: Record<Exclude<NoCurveReason, "no_youtube_post">, Words> = {
	not_read: {
		head: "곡선을 아직 읽지 않았습니다",
		body: "다음 동기화 때 읽습니다.",
	},
	too_few_views: {
		head: "곡선이 아직 없습니다",
		body: "조회가 100회를 넘으면 그립니다.",
	},
	too_long: { head: "긴 영상이라 여기서는 그리지 않았습니다" },
};

/** What stands in the graph's place when no video on screen has a line. */
export function noLineWords({
	platforms,
	rows,
	reason,
	everything,
}: {
	platforms: ReadonlySet<Platform>;
	rows: readonly TableRow[];
	/** Of the videos on YouTube (`noLineReason`). */
	reason: NoCurveReason;
	/** The period is 전체. */
	everything: boolean;
}): Words {
	if (platforms.has("youtube")) {
		if (reason !== "no_youtube_post") return NO_CURVE[reason];
		return {
			// a private post is on YouTube too, and in the table under this
			head: `${everything ? "" : "이 기간에 "}YouTube에 공개로 올린 영상이 없습니다`,
			...(platforms.size > 1 ? { body: `${NOT_EVERY_SECOND}.` } : {}),
		};
	}
	if (platforms.size > 1)
		return {
			head: NOT_EVERY_SECOND,
			body: "두 서비스가 주는 시청 숫자는 아래 표에 있습니다.",
		};
	if (platforms.has("instagram"))
		return {
			head: "Instagram은 몇 초에 나갔는지를 주지 않습니다",
			body: "처음 3초 건너뜀과 평균 시청만 줍니다. 두 숫자는 아래 표에 있습니다.",
		};
	return rows.some(({ video }) => hasBusiness(video.posts))
		? {
				head: "TikTok의 초마다 남은 비율은 아직 읽지 않습니다",
				body: "평균 시청과 완주율은 아래 표에 있습니다.",
			}
		: {
				head: "TikTok은 시청 숫자를 주지 않습니다",
				body: TIKTOK_AFTER_BUSINESS,
			};
}

/** The card's lines on a place that lost more than usual: `7~9초` and `-17%p`. */
export const dropWords = ({
	from,
	to,
	lost,
}: WatchDrop): { when: string; lost: string } => ({
	when: `${from}~${secondWord(Math.round(to))}`,
	lost: `-${Math.round(lost)}%p`,
});

/** Why the card draws no curve, a sentence a line. */
export function noCurveWords(
	none: NoCurveReason,
	posts: readonly ChannelMetricVideo[],
): string[] {
	if (none !== "no_youtube_post") {
		const { head, body } = NO_CURVE[none];
		return [body === undefined ? `${head}.` : `${head}. ${body}`];
	}
	const on = (platform: Platform) =>
		posts.some((post) => post.platform === platform);
	if (on("instagram"))
		return [
			`${on("tiktok") ? "Instagram과 TikTok은" : "Instagram은"} 몇 초에 나갔는지를 주지 않습니다.`,
			"같은 영상을 YouTube에도 올리면 그쪽 곡선이 여기에 나옵니다.",
		];
	return hasBusiness(posts)
		? ["TikTok의 초마다 남은 비율은 아직 읽지 않습니다."]
		: ["TikTok은 시청 숫자를 주지 않습니다.", TIKTOK_AFTER_BUSINESS];
}
