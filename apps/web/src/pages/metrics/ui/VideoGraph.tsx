// 영상별 (#2657): a bar a video from the 평소 line on a log scale, its picture under it when there are few and over the
// best five when there are many. A video under 24 hours old is an outline. The arrow keys move between bars.
import type { ReportVideo } from "@fishcut/core/publishing/metrics-report";
import { type CSSProperties, type KeyboardEvent, useState } from "react";
import { dayDate, dayKey } from "../lib/days.ts";
import {
	barBox,
	graphScale,
	gridLines,
	labelledDays,
	topPlaces,
	videoPlaces,
} from "../lib/graph.ts";
import { dateLabel, times, UNREAD } from "../lib/numbers.ts";
import type { Tone } from "../lib/words.ts";
import { videoLabel, videoName, viewWords } from "../lib/words.ts";
import { Thumb } from "./Thumb.tsx";
import s from "./VideoGraph.module.css";

/** Where the arrow keys, Home and End take the focus from bar `at`. */
function step(event: KeyboardEvent<HTMLButtonElement>, at: number) {
	const bars = [
		...(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
			"button[data-bar]",
		) ?? []),
	];
	const next = {
		ArrowLeft: at - 1,
		ArrowRight: at + 1,
		Home: 0,
		End: bars.length - 1,
	}[event.key];
	if (next === undefined) return;
	event.preventDefault();
	bars[next]?.focus();
}

export function VideoGraph({
	videos,
	tone,
	picked,
	serviceNames,
	onPick,
}: {
	/** The first published first. */
	videos: readonly ReportVideo[];
	tone: Tone | undefined;
	picked: string | undefined;
	/** The services a video went to, in words. */
	serviceNames(video: ReportVideo): string;
	onPick(key: string): void;
}) {
	const [over, setOver] = useState<string>();
	const [focused, setFocused] = useState<string>();
	const places = videoPlaces(videos.map((v) => dayKey(v.publishedAt)));
	const scale = graphScale(places.places);
	const labelled = labelledDays(places.days, places.places);
	// a narrow graph keeps fewer of them: a label is three times as much of its width
	const narrow = labelledDays(
		places.days.filter((day) => labelled.has(day.day)),
		places.places,
		0.14,
	);
	const at = (place: number) => `${(place / places.places) * 100}%`;
	/** Half of the empty places between bar `i` and bar `j`, counted in bars. */
	const room = (i: number, j: number) => {
		const [own, other] = [places.left[i], places.left[j]];
		return own === undefined || other === undefined
			? 0
			: (Math.abs(other - own) - 1) / 2;
	};
	const mid = (i: number) => (places.left[i] ?? 0) + 0.5;
	const faded = (video: ReportVideo) =>
		tone !== undefined && video.tone !== tone;
	const tops = scale.few
		? []
		: topPlaces(
				videos.map((v, i) => ({ multiple: v.multiple, mid: mid(i) })),
				places.places,
			);
	// one tab stop for the graph: the bar last focused, else the newest
	const stop = videos.some((v) => v.key === focused)
		? focused
		: videos.at(-1)?.key;
	const tipAt = videos.findIndex((v) => v.key === over);
	const tip = videos[tipAt];
	const where = tip ? mid(tipAt) / places.places : 0;

	return (
		<fieldset
			className={s.graph}
			aria-label="영상별 평소 대비"
			data-testid="metrics-graph-video"
			data-few={scale.few || undefined}
		>
			{gridLines(scale).map((line) => (
				<div
					key={line.y}
					aria-hidden="true"
					className={s.line}
					data-base={line.base || undefined}
					style={{ top: line.y }}
				>
					<span>{line.label}</span>
				</div>
			))}
			<div className={s.plot}>
				{places.days.map((day, i) => (
					<div key={day.day} aria-hidden="true">
						{i ? (
							<div className={s.rule} style={{ left: at(day.from) }} />
						) : null}
						{labelled.has(day.day) ? (
							<span
								className={s.day}
								data-wide={!narrow.has(day.day) || undefined}
								style={{ left: at(day.mid) }}
							>
								{dateLabel(dayDate(day.day).getTime())}
							</span>
						) : null}
					</div>
				))}
				{videos.map((video, i) => {
					const box =
						video.multiple === undefined
							? undefined
							: barBox(video.multiple, scale);
					const marked =
						scale.few &&
						(video.tone === "low" ||
							video.tone === "high" ||
							video.tone === "unread");
					return (
						<button
							key={video.key}
							type="button"
							data-bar
							data-testid={`metrics-bar-${video.posts[0]?.videoId}`}
							data-tone={video.tone}
							data-faded={faded(video) || undefined}
							tabIndex={video.key === stop ? 0 : -1}
							aria-label={videoLabel(video)}
							aria-pressed={picked === video.key}
							className={s.bar}
							style={
								{
									left: at(places.left[i] ?? 0),
									width: at(1),
									"--before": room(i, i - 1),
									"--after": room(i, i + 1),
								} as CSSProperties
							}
							onClick={() => onPick(video.key)}
							onKeyDown={(event) => step(event, i)}
							onMouseEnter={() => setOver(video.key)}
							onMouseLeave={() => setOver(undefined)}
							onFocus={() => {
								setFocused(video.key);
								setOver(video.key);
							}}
							onBlur={() => setOver(undefined)}
						>
							{box || video.tone === "new" ? (
								<span
									className={s.fill}
									data-under={box?.under || undefined}
									style={{
										top: box?.top ?? scale.zero - 10,
										height: box?.height ?? 10,
									}}
								/>
							) : null}
							{marked ? (
								<span
									className={s.mark}
									style={{
										top: box
											? box.under
												? box.top + box.height + 1
												: box.top - 18
											: scale.zero + 1,
									}}
								>
									{video.multiple === undefined
										? UNREAD
										: times(video.multiple)}
								</span>
							) : null}
							{scale.few ? (
								<Thumb className={s.under} picture={video.picture} />
							) : null}
						</button>
					);
				})}
				{tops.map((i) => {
					const video = videos[i];
					if (!video || video.multiple === undefined) return null;
					const box = barBox(video.multiple, scale);
					return (
						<div
							key={video.key}
							aria-hidden="true"
							className={s.best}
							data-faded={faded(video) || undefined}
							style={{
								left: `clamp(20px, ${at(mid(i))}, calc(100% - 20px))`,
								top: Math.max(0, box.top - 75),
							}}
						>
							<Thumb className={s.bestPicture} picture={video.picture} />
							<span>{times(video.multiple)}</span>
						</div>
					);
				})}
				{tip ? (
					<div
						aria-hidden="true"
						className={s.tip}
						style={{
							left: at(mid(tipAt)),
							transform: `translateX(${where < 0.25 ? "-10%" : where > 0.75 ? "-90%" : "-50%"})`,
						}}
					>
						<Thumb className={s.tipPicture} picture={tip.picture} />
						<div>
							<strong>{viewWords(tip.values.views?.value)}</strong>
							{tip.multiple === undefined ? null : (
								<div>평소의 {times(tip.multiple)}</div>
							)}
							<div className={s.tipName}>{videoName(tip)}</div>
							<small>
								{[dateLabel(tip.publishedAt), serviceNames(tip)].join(", ")}
							</small>
						</div>
					</div>
				) : null}
			</div>
		</fieldset>
	);
}
