// A service's logo, with its name for a screen reader and as the hint.
import type { ShelfPlatform } from "@fishcut/core/discovery/shelf";
import {
	ExternalLinkIcon,
	FacebookIcon,
	InstagramIcon,
	LinkedInIcon,
	RedditIcon,
	TiktokIcon,
	XIcon,
	YoutubeIcon,
} from "@/shared/ui";
import { serviceTitle } from "../lib/services.ts";

const MARKS = {
	youtube: YoutubeIcon,
	instagram: InstagramIcon,
	tiktok: TiktokIcon,
	x: XIcon,
	reddit: RedditIcon,
	linkedin: LinkedInIcon,
	facebook: FacebookIcon,
} as const;

export function ServiceIcon({ platform }: { platform: ShelfPlatform | null }) {
	const Mark = platform ? MARKS[platform] : ExternalLinkIcon;
	return <Mark size={13} />;
}

export function ServiceMark({ platform }: { platform: ShelfPlatform | null }) {
	const name = serviceTitle(platform);
	return (
		<span role="img" aria-label={name} title={name}>
			<ServiceIcon platform={platform} />
		</span>
	);
}
