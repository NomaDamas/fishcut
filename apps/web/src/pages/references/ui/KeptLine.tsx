// What a pasted link just became: the reference, that it is kept, and the way into its analysis.
import type { DiscoveryCandidateView } from "@fishcut/core/discovery";
import { cardPicture } from "@/entities/reference";
import { Button, CloseIcon } from "@/shared/ui";
import s from "./references.module.css";
import { ServiceMark } from "./ServiceMark.tsx";

export interface Kept {
	candidate: DiscoveryCandidateView;
	/** It was in 보관함 before. */
	already: boolean;
}

export function KeptLine({
	kept: { candidate, already },
	onAnalyse,
	onClose,
}: {
	kept: Kept;
	onAnalyse(): void;
	onClose(): void;
}) {
	const picture = cardPicture(candidate);
	const title = candidate.title === candidate.url ? "" : candidate.title;
	return (
		<div className={s.kept} data-testid="references-kept">
			{picture?.kind === "image" ? (
				<img src={picture.src} alt="" referrerPolicy="no-referrer" />
			) : null}
			<div>
				<strong>
					<ServiceMark platform={candidate.platform} />{" "}
					{[candidate.creator, title].filter(Boolean).join(", ") ||
						candidate.url}
				</strong>
				<p role="status">
					{already ? "이미 보관함에 있습니다." : "보관함에 담았습니다."}
				</p>
			</div>
			<Button variant="primary" onClick={onAnalyse}>
				영상 분석에서 열기
			</Button>
			<Button
				variant="ghost"
				icon={<CloseIcon />}
				aria-label="닫기"
				onClick={onClose}
			/>
		</div>
	);
}
