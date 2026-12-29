// 지표 drawn from `metricsReport` (#2657): the channel row, the top numbers, the tone buttons, the graph in its four
// shapes and the videos under it. What is chosen (channel, tone, day, order, video) lives here; every number and
// judgement comes from the report.
import type { ChannelMetricVideo } from "@fishcut/core/publishing/metrics-read";
import { watchTop } from "@fishcut/core/publishing/metrics-report";
import { inWatchView } from "@fishcut/core/publishing/watch-curve";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ChannelMetricsRead, MetricsAnswer } from "@/shared/api";
import { latestFollowers, themeStore, useStoreValue } from "@/shared/lib";
import { CloseIcon, Tabs } from "@/shared/ui";
import { noLineReason, usualWatch, watchView } from "../lib/curves.ts";
import { dayKey, daysFrom, postDays, weeksOf } from "../lib/days.ts";
import { count, dateLabel } from "../lib/numbers.ts";
import { type MetricsReports, pickedIn, shownRows } from "../lib/picked.ts";
import {
	FIRST_SORT,
	passes,
	type Sort,
	shownColumns,
	WATCH_COLUMNS,
} from "../lib/table.ts";
import { NO_USUAL, noLineWords, watchNote } from "../lib/watch-words.ts";
import { type Tone, toneName } from "../lib/words.ts";
import { CalendarGraph } from "./CalendarGraph.tsx";
import { ChannelButtons } from "./ChannelButtons.tsx";
import { DayGraph } from "./DayGraph.tsx";
import s from "./MetricsView.module.css";
import { ToneButtons } from "./ToneButtons.tsx";
import { TopNumbers } from "./TopNumbers.tsx";
import { VideoDetail } from "./VideoDetail.tsx";
import { VideoGraph } from "./VideoGraph.tsx";
import { VideoLines } from "./VideoLines.tsx";
import { type Picked, places, VideoTable } from "./VideoTable.tsx";
import { WatchGraph } from "./WatchGraph.tsx";

type Shape = "video" | "day" | "calendar" | "watch";
const SHAPES: readonly [Shape, string][] = [
	["video", "영상별"],
	["day", "날짜별"],
	["calendar", "캘린더"],
	["watch", "시청 유지"],
];
const DAY_MS = 24 * 60 * 60 * 1000;

/** The picked video's state, where someone outside the view holds it (the window's card, #2658). */
export interface Pick {
	value: Picked | undefined;
	set(next: Picked | undefined): void;
}

export function MetricsView({
	answer,
	reports,
	pick,
	days,
	phone = false,
	channelId,
	onChannel,
	onConnect,
	notes,
	post,
}: {
	answer: MetricsAnswer;
	/** The report of `answer` over the period. */
	reports: MetricsReports;
	/** Absent on a phone, where a picked video opens under its line and the view keeps the pick. */
	pick?: Pick | undefined;
	/** The period; undefined is 전체. */
	days: number | undefined;
	phone?: boolean;
	/** The chosen channel; undefined is every channel. */
	channelId: string | undefined;
	onChannel(id: string | undefined): void;
	onConnect?: () => void;
	/** What is said about a channel's sync, above its numbers and under its videos. */
	notes?(channel: ChannelMetricsRead | undefined): {
		above: ReactNode;
		below: ReactNode;
	};
	/** The detail of one post of a picked video. */
	post(post: ChannelMetricVideo, channel: ChannelMetricsRead): ReactNode;
}) {
	const [tone, setTone] = useState<Tone>();
	const [day, setDay] = useState<string>();
	const [shape, setShape] = useState<Shape>("video");
	const [sort, setSort] = useState<Sort>(FIRST_SORT);
	const [ownPick, setOwnPick] = useState<Picked>();
	const picked = pick ? pick.value : ownPick;
	const setPicked = pick ? pick.set : setOwnPick;
	const [all, setAll] = useState(false);
	const picks = useRef(0);

	const channels = answer.channels;
	const analysis = answer.channel_analysis?.channels ?? [];
	const {
		selected,
		report,
		rows: every,
	} = shownRows(answer, reports, channelId);
	// only YouTube says what was left at each second: 시청 유지 is about the videos that went there. Where none of them has
	// a line it says why, and the numbers and the rows are those of the other shapes
	const watch = shape === "watch" ? watchView(report) : undefined;
	const usualLine = watch && usualWatch(report);
	const theme = useStoreValue(themeStore, (state) => state.theme);
	const rows = watch ? every.filter((row) => inWatchView(row.video)) : every;
	// the row of the picked video, which a read of new numbers or another period may have given another first post
	const found = picked && pickedIn(answer, every, picked.key);
	const pickedKey = found?.row.key;
	// no card stands for a video that this channel and period do not show
	useEffect(() => {
		if (pick && picked && pickedKey === undefined) setPicked(undefined);
	});
	const marked =
		picked && pickedKey !== undefined
			? { key: pickedKey, reveal: picked.reveal }
			: undefined;
	const byDay = postDays(report.videos);
	const today = dayKey(reports.now);
	// the moment the period starts: its first day holds the videos from then on (the graphs say so)
	const since = days === undefined ? undefined : reports.now - days * DAY_MS;
	const first =
		since === undefined
			? ([...byDay.keys()].sort()[0] ?? today)
			: dayKey(since);
	// a day of another period or channel chooses nothing
	const chosenDay = day !== undefined && byDay.has(day) ? day : undefined;

	const columns = watch ? WATCH_COLUMNS : shownColumns(rows);
	const order =
		sort.column === "title" || columns.some((c) => c.id === sort.column)
			? sort
			: FIRST_SORT;
	const uncounted = rows.filter((row) => !row.judged).length;
	const listed = rows.filter((row) => passes(row, tone, chosenDay));

	// In a window the card stands in the dock, so a pick in the graph or the calendar leaves the screen where it was
	// pressed, and a second press lets the video go, as in the table. A phone opens the video under its line, so there
	// the pick brings the line into view, past any filter that hides it
	const pickOutside = (key: string, second?: number) => {
		// a second pressed on the picked video's own line moves the second and does not let go
		const at = second === undefined ? undefined : { second };
		if (!phone) {
			setPicked(key === pickedKey && !at ? undefined : { key, reveal: 0, at });
			return;
		}
		const row = rows.find((r) => r.key === key);
		if (row && !passes(row, tone, chosenDay)) {
			setTone(undefined);
			setDay(undefined);
		}
		picks.current += 1;
		setPicked({ key, reveal: picks.current, at });
	};
	const pickRow = (key: string | undefined) =>
		setPicked(key === undefined ? undefined : { key, reveal: 0 });
	const detail = found && (
		<VideoDetail
			reports={reports}
			channelId={selected?.id}
			video={found}
			channels={channels}
			at={picked?.at}
			post={post}
		/>
	);
	const chooseChannel = (id: string | undefined) => {
		onChannel(id);
		setDay(undefined);
		setPicked(undefined);
		setAll(false);
	};
	const sync = notes?.(selected);
	const usual = report.usual.views;
	const noLines =
		shape === "watch" && !watch
			? noLineWords({
					platforms: new Set(
						selected
							? [selected.platform]
							: channels.map((channel) => channel.platform),
					),
					rows,
					reason: noLineReason(report),
					everything: days === undefined,
				})
			: undefined;
	const [usualChannel, ...moreChannels] = usualLine?.channels ?? [];
	const caption = {
		watch: watch
			? watchNote({
					theme,
					channel: moreChannels.length
						? undefined
						: channels.find((c) => c.id === (selected?.id ?? usualChannel))
								?.name,
					channels: 1 + moreChannels.length,
					usual: usualLine?.line.length ? usualLine.pool.length : undefined,
					without: watch.videos.length - watch.drawn.length,
					others: !selected && channels.some((c) => c.platform !== "youtube"),
				})
			: undefined,
		video: usual
			? `평소는 ${selected ? selected.name : "모든 채널"} 영상 ${count(usual.videos)}편의 조회 중간값 ${count(usual.median)}회입니다. 낮음은 그 절반 이하, 높음은 두 배 이상입니다.`
			: NO_USUAL,
		day: "그날 올린 영상의 조회를 더한 값입니다. 막대를 누르면 아래 표가 그날 것만 보입니다.",
		calendar:
			"날짜를 누르면 아래 표가 그날 것만 보이고, 그 안의 영상을 누르면 그 영상이 열립니다.",
	}[shape];

	return (
		<div
			className={s.view}
			data-phone={phone || undefined}
			data-testid="channel-analysis"
		>
			<ChannelButtons
				choices={channels.map((channel) => {
					const read = analysis.find((c) => c.channelId === channel.id);
					return {
						channel,
						videos: reports.of.get(channel.id)?.top.videos ?? 0,
						// a post is at most one video
						most: read?.videos.length ?? 0,
						followers: latestFollowers(read?.stats ?? []),
					};
				})}
				total={reports.every.top.videos}
				most={analysis.reduce((sum, c) => sum + c.videos.length, 0)}
				value={selected?.id}
				onPick={chooseChannel}
				onConnect={onConnect}
				phone={phone}
			/>
			<div className={s.notes}>{sync?.above}</div>
			{selected?.withheld ? (
				<p className={s.empty} data-testid={`metrics-withheld-${selected.id}`}>
					지표 숨김: 연결 안 됨
				</p>
			) : (
				<>
					<div className={s.section}>
						<TopNumbers
							top={report.top}
							watch={
								watch && {
									top: watchTop(report, reports.now),
									videos: watch.videos.length,
								}
							}
							days={days}
							platform={selected?.platform}
							phone={phone}
						/>
						{every.length ? (
							<>
								<div className={s.controls}>
									<ToneButtons
										tones={watch?.tones ?? report.tones}
										ofViews={!!watch}
										value={tone}
										onPick={setTone}
									/>
									<Tabs<Shape>
										look="segmented"
										ariaLabel="그래프 모양"
										testId="metrics-view"
										value={shape}
										onValueChange={setShape}
										items={SHAPES.map(([id, label]) => ({
											id,
											label,
											testId: `metrics-view-${id}`,
										}))}
									/>
								</div>
								{shape === "video" ? (
									<VideoGraph
										videos={report.videos}
										tone={tone}
										picked={pickedKey}
										serviceNames={(video) =>
											places(video, channels)
												.map((place) => place.say)
												.join(", ")
										}
										onPick={pickOutside}
									/>
								) : shape === "day" ? (
									<DayGraph
										days={daysFrom(first, today)}
										byDay={byDay}
										tone={tone}
										value={chosenDay}
										since={since}
										onPick={setDay}
									/>
								) : shape === "watch" ? (
									watch && usualLine ? (
										<WatchGraph
											view={watch}
											usual={usualLine}
											tone={tone}
											day={chosenDay}
											picked={pickedKey}
											onPick={pickOutside}
										/>
									) : (
										<div className={s.noLines} data-testid="metrics-no-lines">
											<p>{noLines?.head}</p>
											{noLines?.body ? <p>{noLines.body}</p> : null}
										</div>
									)
								) : (
									<CalendarGraph
										weeks={weeksOf(first, today)}
										byDay={byDay}
										first={first}
										today={today}
										tone={tone}
										value={chosenDay}
										since={since}
										picked={pickedKey}
										onPickDay={setDay}
										onPick={pickOutside}
									/>
								)}
								{caption ? (
									<p className={s.caption} data-testid="metrics-baseline">
										{caption}
									</p>
								) : null}
							</>
						) : null}
					</div>
					{rows.length ? (
						<section className={s.list} aria-labelledby="metrics-videos-title">
							<header className={s.head}>
								<h2 id="metrics-videos-title" data-testid="metrics-shown">
									영상 {count(listed.filter((row) => row.judged).length)}편
								</h2>
								{uncounted ? (
									<span className={s.note} data-testid="metrics-uncounted">
										비공개와 일부 공개 {count(uncounted)}개 제외
									</span>
								) : null}
								<span className={s.filters}>
									{tone ? (
										<button
											type="button"
											data-testid="metrics-filter-clear-tone"
											aria-label={`${toneName(tone, !!watch)} 거르기 풀기`}
											onClick={() => setTone(undefined)}
										>
											{toneName(tone, !!watch)}
											<CloseIcon size={12} />
										</button>
									) : null}
									{chosenDay ? (
										<button
											type="button"
											data-testid="metrics-filter-clear-day"
											aria-label={`${dateLabel(`${chosenDay}T12:00:00`)}만 보기 풀기`}
											onClick={() => setDay(undefined)}
										>
											{dateLabel(`${chosenDay}T12:00:00`)}
											<CloseIcon size={12} />
										</button>
									) : null}
								</span>
								<span className={s.legend}>
									<i aria-hidden="true" />
									{selected ? "이 채널" : "전체"}에서 아래쪽 4분의 1
								</span>
							</header>
							{phone ? (
								<VideoLines
									rows={listed}
									every={rows}
									channels={channels}
									// its orders are not the shape's columns, and it leaves out the ones without a number
									sort={sort}
									onSort={setSort}
									all={all}
									onAll={setAll}
									picked={marked}
									onPick={pickRow}
									detail={detail}
								/>
							) : (
								<VideoTable
									rows={listed}
									columns={columns}
									watch={
										watch &&
										usualLine && {
											curves: watch.curves,
											usual: usualLine.line,
										}
									}
									channels={channels}
									everywhere={!selected}
									sort={order}
									onSort={setSort}
									all={all}
									onAll={setAll}
									picked={marked}
									onPick={pickRow}
								/>
							)}
							{listed.length ? null : (
								<p className={s.noMatch} data-testid="metrics-no-match">
									해당하는 영상이 없습니다.
								</p>
							)}
						</section>
					) : (
						<p className={s.empty} data-testid="metrics-none">
							{report.top.cadence.lastDaysAgo === undefined
								? "아직 가져온 영상이나 확인된 게시 지표가 없습니다."
								: "이 기간에 올린 영상이 없습니다."}
						</p>
					)}
				</>
			)}
			<div className={s.foot}>{sync?.below}</div>
		</div>
	);
}
