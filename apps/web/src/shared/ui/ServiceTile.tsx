import type { ReactNode } from "react";
import { serviceName } from "../lib/services.ts";
import { InstagramIcon, TiktokIcon, YoutubeIcon } from "./icons.tsx";

const LOGO: { readonly [platform: string]: (size: number) => ReactNode } = {
	youtube: (size) => <YoutubeIcon size={size} />,
	instagram: (size) => <InstagramIcon size={size} />,
	tiktok: (size) => <TiktokIcon size={size} />,
};

/** The service's logo (Simple Icons via react-icons) in white on the service's colour; identification only. */
export function ServiceTile({
	platform,
	small = false,
	named = false,
}: {
	platform: string;
	/** In a line of text (a channel in a list) instead of beside a settings row. */
	small?: boolean;
	/** Nothing beside it says the service, so the tile does. */
	named?: boolean;
}) {
	return (
		<span
			className="platform-tile"
			data-platform={platform}
			data-small={small || undefined}
			{...(named
				? { role: "img", "aria-label": serviceName(platform) }
				: { "aria-hidden": true })}
		>
			{LOGO[platform]?.(small ? 12 : 16)}
		</span>
	);
}
