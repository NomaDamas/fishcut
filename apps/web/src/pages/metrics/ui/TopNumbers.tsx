// The top of 지표 (#2657): the views of the period's videos as the one large number, the others small with the 평소 value
// under each. A missing number is 미확인, never 0, and one that rests on some of the posts or videos says so on hover.
import type {
	MetricsTop,
	PostTotal,
} from "@fishcut/core/publishing/metrics-report";
import { count, UNREAD } from "../lib/numbers.ts";
import { partial, topFacts } from "../lib/top.ts";
import s from "./TopNumbers.module.css";

export function TopNumbers({
	top,
	days,
	platform,
	phone = false,
}: {
	top: MetricsTop;
	days: number | undefined;
	/** The chosen channel's service; undefined for every channel. */
	platform: "youtube" | "instagram" | "tiktok" | undefined;
	/** A phone has nothing to hover: a sum of some of the posts says so under its number. */
	phone?: boolean;
}) {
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
			<dl className={s.facts} aria-label="고른 채널과 기간의 숫자">
				{topFacts(top, days, platform).map((fact) => (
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
		</div>
	);
}
