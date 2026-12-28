// 날짜별 (#2657): a column a day of the period, its height the views of the videos posted that day, stacked by their tone.
// Pressing a day keeps only that day in the table.
import type { CSSProperties } from "react";
import { DAY_TONES, type Day, dayDate, dayMarks } from "../lib/days.ts";
import { dateLabel, shortCount } from "../lib/numbers.ts";
import { dayLabel, startsOn, type Tone } from "../lib/words.ts";
import s from "./DayGraph.module.css";

/** The tallest column, px. */
const TALLEST = 236;

export function DayGraph({
	days,
	byDay,
	tone,
	value,
	since,
	onPick,
}: {
	/** Every day of the period, oldest first. */
	days: readonly string[];
	byDay: ReadonlyMap<string, Day>;
	tone: Tone | undefined;
	value: string | undefined;
	/** When the period starts, in ms; its first day holds the videos from then on. */
	since: number | undefined;
	onPick(day: string | undefined): void;
}) {
	const marks = dayMarks(
		days.map((key) => ({ key, views: byDay.get(key)?.views })),
	);
	const most = Math.max(1, ...days.map((key) => byDay.get(key)?.views ?? 0));
	return (
		<fieldset
			className={s.graph}
			aria-label="게시일별 조회"
			data-testid="metrics-graph-day"
			style={{ "--days": days.length } as CSSProperties}
		>
			{days.map((key, i) => {
				const day = byDay.get(key);
				const mark = marks[i];
				const parts = DAY_TONES.filter((part) => (day?.byTone[part] ?? 0) > 0);
				return (
					<button
						key={key}
						type="button"
						disabled={!day}
						aria-pressed={value === key}
						aria-label={dayLabel(key, day, since)}
						title={
							day || startsOn(key, since)
								? dayLabel(key, day, since)
								: undefined
						}
						data-testid={`metrics-day-${key}`}
						data-faded={(value !== undefined && value !== key) || undefined}
						onClick={() => onPick(value === key ? undefined : key)}
					>
						{day?.views !== undefined && mark?.value ? (
							<span
								className={s.value}
								data-also={mark.value === "also" || undefined}
							>
								{shortCount(day.views)}
							</span>
						) : null}
						<span className={s.stack}>
							{parts.map((part) => (
								<span
									key={part}
									data-tone={part}
									data-faded={
										(tone !== undefined && part !== tone) || undefined
									}
									style={{
										height: Math.max(
											2,
											Math.round(((day?.byTone[part] ?? 0) / most) * TALLEST),
										),
									}}
								/>
							))}
						</span>
						<span className={s.date}>
							{mark?.date ? dateLabel(dayDate(key).getTime()) : ""}
						</span>
					</button>
				);
			})}
		</fieldset>
	);
}
