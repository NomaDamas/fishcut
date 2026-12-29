// The top of 지표 (#2657): the views of the period's videos as the one large number, the others small with the 평소 value
// under each. A missing number is 미확인, never 0, and one that rests on some of the posts or videos says so on hover.
import type {
	MetricsTop,
	PostTotal,
	WatchTop,
} from "@fishcut/core/publishing/metrics-report";
import { count, UNREAD } from "../lib/numbers.ts";
import { type Fact, partial, topFacts, watchFacts } from "../lib/top.ts";
import s from "./TopNumbers.module.css";

const Facts = ({ facts, wide }: { facts: readonly Fact[]; wide?: boolean }) => (
	<dl
		className={s.facts}
		data-wide={wide || undefined}
		aria-label="고른 채널과 기간의 숫자"
	>
		{facts.map((fact) => (
			<div
				key={fact.id}
				title={fact.hint}
				data-testid={`metrics-stat-${fact.id}`}
			>
				<dt>{fact.label}</dt>
				<dd className={s.value}>{fact.value}</dd>
				<dd>{fact.note}</dd>
			</div>
		))}
	</dl>
);

export function TopNumbers({
	top,
	watch,
	days,
	platform,
	phone = false,
}: {
	top: MetricsTop;
	/** The six numbers of the 시청 유지 shape, which stand alone, and how many videos it is about. */
	watch?: { top: WatchTop; videos: number } | undefined;
	days: number | undefined;
	/** The chosen channel's service; undefined for every channel. */
	platform: "youtube" | "instagram" | "tiktok" | undefined;
	/** A phone has nothing to hover: a sum of some of the posts says so under its number. */
	phone?: boolean;
}) {
	if (watch)
		return (
			<div className={s.top} data-testid="metrics-summary">
				<Facts facts={watchFacts(watch.top, days, watch.videos)} wide />
			</div>
		);
	const views = (total: PostTotal) =>
		total.value === undefined ? UNREAD : count(total.value);
	const written = phone ? partial(top.views) : undefined;
	const writtenBefore = phone && top.before ? partial(top.before) : undefined;
	return (
		<div className={s.top} data-testid="metrics-summary">
			<div className={s.hero}>
				<span>
					{days === undefined
						? "지금까지 올린 영상의 조회"
						: `지난 ${days}일에 올린 영상의 조회`}
				</span>
				<strong title={partial(top.views)} data-testid="metrics-views">
					{views(top.views)}
				</strong>
				{written ? (
					<span data-testid="metrics-views-partial">{written}</span>
				) : null}
				<span data-testid="metrics-counted">
					영상 {count(top.videos)}편, 게시물 {count(top.posts)}개.
					{top.before ? (
						<span title={partial(top.before)}>
							{" "}
							그 전 {days}일은 {views(top.before)}
						</span>
					) : null}
				</span>
				{writtenBefore ? (
					<span data-testid="metrics-before-partial">
						그 전 {days}일은 {writtenBefore}
					</span>
				) : null}
				{top.unknown > 0 ? (
					<span data-testid="metrics-unknown">
						공개 범위 모름 {count(top.unknown)}
					</span>
				) : null}
			</div>
			<Facts facts={topFacts(top, days, platform)} />
		</div>
	);
}
