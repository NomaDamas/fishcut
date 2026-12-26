import type { ChannelMetricVideo } from "@/shared/api";
import { METRIC_LABEL, type MetricName } from "@/shared/lib";
import styles from "./TikTokVideoMetrics.module.css";

const fields = [
	"completionPercent",
	"avgWatchSeconds",
	"watchTotalSeconds",
	"reach",
	"saves",
	"follows",
	"profileVisits",
] as const satisfies readonly MetricName[];

/** Only measurements returned for this video. An explicit zero is meaningful. */
export function TikTokVideoMetrics({
	video,
}: {
	video: Pick<
		ChannelMetricVideo,
		"platform" | "latestValues" | "title" | "videoId"
	>;
}) {
	if (video.platform !== "tiktok") return null;
	const pairs = fields.flatMap((field) => {
		const value = video.latestValues[field];
		return typeof value === "number" && Number.isFinite(value)
			? [{ field, value }]
			: [];
	});
	if (!pairs.length) return null;
	return (
		<details
			className={styles.detail}
			data-testid={`tiktok-metrics-${video.videoId}`}
		>
			<summary aria-label={`시청 분석 ${video.title || video.videoId}`}>
				시청 분석
			</summary>
			<dl>
				{pairs.map(({ field, value }) => (
					<div key={field}>
						<dt>{METRIC_LABEL[field]}</dt>
						<dd>{value.toLocaleString("ko-KR")}</dd>
					</div>
				))}
			</dl>
		</details>
	);
}
