import type { ReactNode } from "react";
import type { ChannelMetricsRead } from "@/shared/api";
import { InstagramIcon, TiktokIcon, YoutubeIcon } from "@/shared/ui";

export const SERVICE_ICON: Record<ChannelMetricsRead["platform"], ReactNode> = {
	youtube: <YoutubeIcon size={14} />,
	instagram: <InstagramIcon size={14} />,
	tiktok: <TiktokIcon size={14} />,
};
