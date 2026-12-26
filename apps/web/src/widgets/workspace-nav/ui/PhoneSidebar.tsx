// The start window's sidebar on a phone (#2520): the views, the last conversations and the settings, over the page.
import { useId } from "react";
import { openSettings } from "@/shared/lib";
import { PhoneDrawer, PhoneRow, SettingsIcon } from "@/shared/ui";
import { VIEW_LABELS, type WorkspaceView } from "../model/views.ts";
import s from "./PhoneSidebar.module.css";
import { VIEW_ICONS } from "./view-icons.ts";

/** The views a phone has: 영상 분석 is on the Mac alone (#2542). */
type PhoneView = Exclude<WorkspaceView, "analysis">;

export interface PhoneSidebarProps {
	view: PhoneView;
	/** The views this device can open. */
	views: readonly PhoneView[];
	onView(view: PhoneView): void;
	/** The videos in progress, as 모든 영상 counts them; null until the list is read. */
	videos: number | null;
	/** The last conversations, over all videos. */
	talks: readonly { id: string; project_id: string; title: string }[];
	onTalk(projectId: string, conversationId: string): void;
	onClose(): void;
}

export function PhoneSidebar({
	view,
	views,
	onView,
	videos,
	talks,
	onTalk,
	onClose,
}: PhoneSidebarProps) {
	const heading = useId();
	return (
		<PhoneDrawer title="사이드바" onClose={onClose}>
			<nav aria-label="보기 목록">
				{views.map((id) => {
					const Icon = VIEW_ICONS[id];
					return (
						<PhoneRow
							key={id}
							icon={<Icon />}
							end={id === "videos" ? videos : undefined}
							aria-current={id === view ? "page" : undefined}
							data-testid={`nav-${id}`}
							onClick={() => {
								onClose();
								if (id !== view) onView(id);
							}}
						>
							{VIEW_LABELS[id]}
						</PhoneRow>
					);
				})}
			</nav>
			{talks.length > 0 && (
				<section aria-labelledby={heading} className={s.talks}>
					<h3 id={heading}>최근 대화</h3>
					{talks.map((talk) => (
						<PhoneRow
							key={`${talk.project_id}:${talk.id}`}
							data-conversation-id={talk.id}
							onClick={() => {
								onClose();
								onTalk(talk.project_id, talk.id);
							}}
						>
							<span>{talk.title || "새 대화"}</span>
						</PhoneRow>
					))}
				</section>
			)}
			<PhoneRow
				className={s.settings ?? ""}
				icon={<SettingsIcon />}
				data-testid="app-settings"
				onClick={() => {
					onClose();
					openSettings();
				}}
			>
				설정
			</PhoneRow>
		</PhoneDrawer>
	);
}
