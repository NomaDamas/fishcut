// What a picked video shows under its line on a phone: the second people left at (#2865), then the detail of each of its
// posts, which has the link to the original. A video of several posts names each one with its service, date and views
// first. A window shows the same video as a card in the AI 작업실 (PickedCard.tsx), which has the captions and the editor.
import type { ChannelMetricVideo } from "@fishcut/core/publishing/metrics-read";
import { Fragment, type ReactNode, useMemo } from "react";
import type { ChannelMetricsRead } from "@/shared/api";
import { serviceName } from "@/shared/lib";
import { cardWatch } from "../lib/curves.ts";
import { count, dateLabel, UNREAD } from "../lib/numbers.ts";
import {
	type MetricsReports,
	type PickedVideo,
	postLines,
} from "../lib/picked.ts";
import { SERVICE_ICON } from "./service-icons.tsx";
import s from "./VideoDetail.module.css";
import { type At, NoCurve, useSecond, WatchCurve } from "./WatchCurve.tsx";

/** Its second is its own, so choosing one draws nothing else of the detail. */
function Curve({ reports, channelId, video, channels, at }: CurveOf) {
	const watch = useMemo(
		() => cardWatch(reports, channelId, video),
		[reports, channelId, video],
	);
	const drawn = watch && !("none" in watch) ? watch : undefined;
	const [second, setSecond] = useSecond(drawn, at);
	if (drawn)
		return (
			<WatchCurve
				watch={drawn}
				channels={channels}
				second={second}
				onSecond={setSecond}
			/>
		);
	return watch && "none" in watch ? (
		<NoCurve none={watch.none} posts={video.posts} />
	) : null;
}

type CurveOf = {
	reports: MetricsReports;
	/** The chosen channel; undefined is every channel. */
	channelId: string | undefined;
	video: PickedVideo;
	channels: readonly ChannelMetricsRead[];
	/** The second pressed in the graph with the video. */
	at: At;
};

export function VideoDetail({
	post,
	...of
}: CurveOf & {
	/** The detail of one post. */
	post(post: ChannelMetricVideo, channel: ChannelMetricsRead): ReactNode;
}) {
	const { channels } = of;
	const { video } = of.video.row;
	// the card's order: a post whose views were not read does not come first
	const posts = postLines(video.posts).map(({ post: each, views }) => {
		const channel = channels.find((c) => c.id === each.channelId);
		if (!channel) return null;
		return (
			<Fragment key={each.id}>
				{video.posts.length > 1 ? (
					<p className={s.post} data-testid={`metrics-post-${each.videoId}`}>
						{SERVICE_ICON[channel.platform]}
						<strong>
							{serviceName(channel.platform)} {channel.name}
						</strong>
						<span>{dateLabel(each.publishedAt)}</span>
						<span>조회 {views === undefined ? UNREAD : count(views)}</span>
					</p>
				) : null}
				{post(each, channel)}
			</Fragment>
		);
	});
	return (
		<>
			<Curve {...of} />
			{posts}
		</>
	);
}
