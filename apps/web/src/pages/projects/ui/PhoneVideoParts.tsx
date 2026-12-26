// What the phone's lists of videos draw the same way (#2520): the small picture and the line about Pi.
import type { ProjectSummary } from "@/shared/api";
import type { VideoStatus } from "@/widgets/ai-dock";
import s from "./PhoneVideoParts.module.css";
import { ProjectPoster } from "./posters.tsx";

/** The 프로젝트 포스터 in a row or a chip, `size` says which. */
export function PhonePoster({
	project,
	size,
}: {
	project: ProjectSummary;
	size: "row" | "chip" | "card" | "cell" | "pick";
}) {
	return (
		<span className={s.poster} data-size={size}>
			<ProjectPoster project={project} />
		</span>
	);
}

export function PhoneVideoStatus({ status }: { status: VideoStatus }) {
	return (
		<span className={s.status} data-kind={status.kind}>
			{/* the gradient runs behind the words alone, not across the row */}
			<span className={status.kind === "work" ? s.live : undefined}>
				{status.text}
			</span>
		</span>
	);
}
