// 레퍼런스 찾기 on a phone (#2520). A phone the Mac allowed has the page of its own that finds, saves, follows and brings a
// reference into a video (`PhoneDiscovery.tsx`, #2717). Any other sees the read-only page of every remote address.
import {
	BackIcon,
	PhoneBar,
	type PhoneEnter,
	PhoneIconButton,
	PhoneScreen,
} from "@/shared/ui";
import type { PhoneVideo } from "../lib/phone-videos.ts";
import { DiscoveryPage } from "./DiscoveryPage.tsx";
import { PhoneDiscovery } from "./PhoneDiscovery.tsx";
import s from "./PhoneReferences.module.css";

export function PhoneReferences({
	allowed,
	videos,
	enter,
	onBack,
}: {
	/** The daemon says the Mac allowed this phone; undefined while it has not said. */
	allowed: boolean | undefined;
	videos: readonly PhoneVideo[];
	enter: PhoneEnter;
	onBack(): void;
}) {
	return (
		<PhoneScreen enter={enter} data-testid="projects-page">
			<PhoneBar
				lead={
					<PhoneIconButton label="뒤로" onClick={onBack}>
						<BackIcon />
					</PhoneIconButton>
				}
				title="레퍼런스 찾기"
			/>
			{/* nothing until the daemon has said: an allowed phone would see the other page go by */}
			{allowed === undefined ? null : allowed ? (
				<PhoneDiscovery videos={videos} />
			) : (
				<div className={s.scroll}>
					<DiscoveryPage />
				</div>
			)}
		</PhoneScreen>
	);
}
