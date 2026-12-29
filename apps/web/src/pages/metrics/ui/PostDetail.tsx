// The detail of one post (#1216): its picture, its views over its observations as one line, the newest of each number
// with the reason a missing one has, and the original. A phone shows it under the video's line; a window shows it in the
// picked video's card (「숫자 더 보기」, #2658), which has the picture, the name and the original already.
import type {
	MetricsObservation,
	ChannelMetricVideo as Video,
} from "@/shared/api";
import { GAP_LABEL, METRIC_LABEL, type MetricName } from "@/shared/lib";
import { count, dateLabel } from "../lib/numbers.ts";
import { REMOVED_HINT } from "../lib/removed.ts";
import { PostPicture } from "./PostPicture.tsx";
import { TikTokVideoMetrics } from "./TikTokVideoMetrics.tsx";

/** The views of a video's observations, oldest first (one point per read time). */
const viewPoints = (video: Video) =>
	video.observations.flatMap((row) =>
		typeof row.values.views === "number"
			? [{ at: row.fetchedAt, value: row.values.views }]
			: [],
	);

/** A line of points in a box; the chart's own drawing (not an icon). */
function linePath(
	points: readonly { value: number }[],
	width: number,
	height: number,
) {
	const values = points.map((p) => p.value);
	const max = Math.max(...values);
	const min = Math.min(...values);
	const span = max - min || 1;
	return values
		.map((value, index) => {
			const x =
				values.length === 1 ? width / 2 : (index / (values.length - 1)) * width;
			const y = height - 2 - ((value - min) / span) * (height - 4);
			return `${x.toFixed(1)},${y.toFixed(1)}`;
		})
		.join(" ");
}

/** A number as a row writes it: seconds and percents with their unit, an unread one as a dash. */
function valueText(metric: MetricName, value: number | undefined): string {
	if (value === undefined) return "–";
	if (metric === "avgWatchSeconds") return `${value.toFixed(1)}초`;
	if (metric === "retentionPercent" || metric === "skipRate")
		return `${value.toFixed(1)}%`;
	return count(value);
}

/** Always in an opened video: a missing one says why. */
const DETAIL_METRICS: readonly MetricName[] = [
	"views",
	"likes",
	"comments",
	"retentionPercent",
];
/** In an opened video only when the service gave them: not every service has them. */
const EXTRA_METRICS: readonly MetricName[] = [
	"reach",
	"shares",
	"saves",
	"avgWatchSeconds",
	"skipRate",
];
const DETAIL_LABEL: Partial<Record<MetricName, string>> = {
	avgWatchSeconds: "평균 시청",
	retentionPercent: "시청 유지율",
};

/** The reason the newest observation that names it gives for a number it does not have. */
function gapFor(
	observations: readonly MetricsObservation[],
	metric: MetricName,
): string | null {
	const names = (gap: MetricsObservation["gaps"][number]) =>
		gap.metric === metric || gap.metric === "all";
	const gap = observations
		.findLast((row) => row.gaps.some(names))
		?.gaps.find(names);
	return gap ? GAP_LABEL[gap.reason] : null;
}

/** When a number was last read, if that was before the video's newest observation. */
function olderReading(video: Video, metric: MetricName): string | null {
	const at = video.observations.findLast(
		(row) => row.values[metric] !== undefined,
	)?.fetchedAt;
	return at && at !== video.observations.at(-1)?.fetchedAt ? at : null;
}

/** An opened post: its picture, the views over its observations as one line, and the newest of each number. */
export function PostDetail({
	video,
	inCard,
}: {
	video: Video;
	/** In the picked video's card: the name the card says, which is not said again. */
	inCard?: { name: string };
}) {
	const points = viewPoints(video);
	const metrics = [
		...DETAIL_METRICS,
		...EXTRA_METRICS.filter(
			// TikTok's own list below has these
			(metric) =>
				video.latestValues[metric] !== undefined &&
				!(video.platform === "tiktok" && metric !== "shares"),
		),
	];
	const first = points[0];
	const last = points.at(-1);
	return (
		<div
			className={
				inCard ? "metrics-observations is-card" : "metrics-observations"
			}
			data-testid={`metrics-observations-${video.videoId}`}
		>
			{inCard ? null : <PostPicture picture={video.picture} />}
			<div>
				{inCard?.name === (video.title || video.videoId) ? null : (
					<h3>{video.title || video.videoId}</h3>
				)}
				{video.removed ? (
					<p
						className="metrics-removed"
						data-testid={`metrics-removed-${video.videoId}`}
					>
						{REMOVED_HINT}
					</p>
				) : null}
				<div className="metrics-observations-line">
					{points.length >= 2 ? (
						<svg
							className="metrics-line"
							viewBox="0 0 240 40"
							preserveAspectRatio="none"
							role="img"
							aria-label={`관측마다 조회수: ${points
								.map((p) => `${dateLabel(p.at)} ${count(p.value)}`)
								.join(", ")}`}
						>
							<polyline points={linePath(points, 240, 40)} />
						</svg>
					) : null}
					<span>
						관측 {count(video.observations.length)}회
						{first && last && first !== last
							? `, 조회 ${count(first.value)}(${dateLabel(first.at)})에서 ${count(last.value)}(${dateLabel(last.at)})`
							: last
								? `, 조회 ${count(last.value)}(${dateLabel(last.at)})`
								: ""}
					</span>
					{video.url && !inCard ? (
						<a href={video.url} target="_blank" rel="noreferrer">
							원본 열기
						</a>
					) : null}
				</div>
				<dl>
					{metrics.map((metric) => {
						const value = video.latestValues[metric];
						const older = olderReading(video, metric);
						return (
							<div
								key={metric}
								data-testid={`metrics-value-${video.videoId}-${metric}`}
							>
								<dt>{DETAIL_LABEL[metric] ?? METRIC_LABEL[metric]}</dt>
								<dd>
									{value === undefined ? (
										<span>
											{gapFor(video.observations, metric) ?? "미확인"}
										</span>
									) : (
										valueText(metric, value)
									)}
									{value !== undefined && older ? (
										<small>{dateLabel(older)} 관측</small>
									) : null}
								</dd>
							</div>
						);
					})}
				</dl>
				<TikTokVideoMetrics video={video} />
			</div>
		</div>
	);
}
