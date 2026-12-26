// 캘린더 (#2657): the weeks of the period in rows, each day with the pictures of the videos posted on it, its views and
// the week's total. Pressing a day keeps only that day in the table; pressing a picture opens that video.
import type { Day } from "../lib/days.ts";
import { dayDate } from "../lib/days.ts";
import { count, dateLabel, shortCount } from "../lib/numbers.ts";
import { dayLabel, startsOn, type Tone, tileLabel } from "../lib/words.ts";
import s from "./CalendarGraph.module.css";
import { Thumb } from "./Thumb.tsx";

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

export function CalendarGraph({
	weeks,
	byDay,
	first,
	today,
	tone,
	value,
	since,
	picked,
	onPickDay,
	onPick,
}: {
	weeks: readonly string[][];
	byDay: ReadonlyMap<string, Day>;
	/** The first day of the period; days before it and after today are faint. */
	first: string;
	today: string;
	tone: Tone | undefined;
	value: string | undefined;
	/** When the period starts, in ms. */
	since: number | undefined;
	picked: string | undefined;
	onPickDay(day: string | undefined): void;
	onPick(key: string): void;
}) {
	const span = weeks.length * 7;
	const size = span <= 14 ? "large" : span <= 42 ? "medium" : "dots";
	return (
		<div
			className={s.calendar}
			data-size={size}
			data-testid="metrics-graph-calendar"
		>
			<div className={s.head} aria-hidden="true">
				{WEEKDAYS.map((name) => (
					<span key={name}>{name}</span>
				))}
				<span className={s.sum}>한 주</span>
			</div>
			{weeks.map((week) => {
				const held = week.flatMap((key) => byDay.get(key) ?? []);
				const videos = new Set(
					held.flatMap((day) => day.videos.map((v) => v.video.key)),
				).size;
				const read = held.flatMap((day) => day.views ?? []);
				return (
					<div key={week[0]} className={s.week}>
						{week.map((key) => {
							const day = byDay.get(key);
							const date = dayDate(key);
							return (
								<div
									key={key}
									className={s.day}
									data-outside={key < first || key > today || undefined}
									data-today={key === today || undefined}
									data-pressed={value === key || undefined}
								>
									<button
										type="button"
										className={s.date}
										disabled={!day}
										aria-pressed={value === key}
										aria-label={dayLabel(key, day, since)}
										title={
											startsOn(key, since)
												? dayLabel(key, day, since)
												: undefined
										}
										data-testid={`metrics-day-${key}`}
										onClick={() => onPickDay(value === key ? undefined : key)}
									>
										<span>
											{date.getDate() === 1 || key === weeks[0]?.[0]
												? dateLabel(date.getTime())
												: date.getDate()}
										</span>
										{day?.views === undefined ? null : (
											<strong>{shortCount(day.views)}</strong>
										)}
									</button>
									<div className={s.tiles}>
										{day?.videos.map(({ video, views }) => (
											<button
												key={video.key}
												type="button"
												className={s.tile}
												data-tone={video.tone}
												data-faded={
													(tone !== undefined && video.tone !== tone) ||
													undefined
												}
												aria-pressed={picked === video.key}
												aria-label={tileLabel(video, key, views)}
												title={tileLabel(video, key, views)}
												data-testid={`metrics-tile-${video.posts[0]?.videoId}`}
												onClick={() => onPick(video.key)}
											>
												<Thumb className={s.picture} picture={video.picture} />
											</button>
										))}
									</div>
								</div>
							);
						})}
						<div className={s.sum}>
							{read.length ? (
								<strong>
									{shortCount(read.reduce((total, views) => total + views, 0))}
								</strong>
							) : null}
							{videos ? <span>{count(videos)}편</span> : null}
						</div>
					</div>
				);
			})}
		</div>
	);
}
