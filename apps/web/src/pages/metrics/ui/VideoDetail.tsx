// What a picked video shows under its line on a phone: the detail of each of its posts, which has the link to the
// original. A video of several posts names each one with its service, date and views first. A window shows the same
// video as a card in the AI 작업실 (PickedCard.tsx).
import type { ChannelMetricVideo } from "@fishcut/core/publishing/metrics-read";
import {
	postReading,
	type UnjudgedVideo,
} from "@fishcut/core/publishing/metrics-report";
import { Fragment, type ReactNode } from "react";
import type { ChannelMetricsRead } from "@/shared/api";
import { serviceName } from "@/shared/lib";
import { count, dateLabel, UNREAD } from "../lib/numbers.ts";
import { SERVICE_ICON } from "./service-icons.tsx";
import s from "./VideoDetail.module.css";

export function VideoDetail({
	video,
	channels,
	post,
}: {
	video: UnjudgedVideo;
	channels: readonly ChannelMetricsRead[];
	/** The detail of one post. */
	post(post: ChannelMetricVideo, channel: ChannelMetricsRead): ReactNode;
}) {
	return video.posts.map((each) => {
		const channel = channels.find((c) => c.id === each.channelId);
		if (!channel) return null;
		const views = postReading(each, "views");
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
}
