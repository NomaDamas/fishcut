// The picture of a 레퍼런스 후보 card (glossary 후보 썸네일): one of the sources `cardPicture` picks, or the words
// "미리보기 없음". A picture that does not load (a file or a project that is gone) falls back to the words too. It asks
// for none: the read-only page of the remote address may not, and an allowed phone's card does it itself (`PhoneThumb.tsx`).
import type { DiscoveryCandidateView } from "@fishcut/core/discovery";
import { useState } from "react";
import { cardPicture } from "../lib/discovery-views.ts";

export function CandidateThumb({
	candidate,
	onLost,
}: {
	candidate: Pick<DiscoveryCandidateView, "thumbnail_url" | "preview">;
	/** The picture did not load from its address. */
	onLost?: (() => void) | undefined;
}) {
	const picture = cardPicture(candidate);
	// the address that failed, so a candidate that gets another picture later is tried again
	const [failed, setFailed] = useState<string | null>(null);
	if (!picture || failed === picture.src)
		return <div className="discovery-no-image">미리보기 없음</div>;
	if (picture.kind === "video")
		// the first frame of the downloaded reference: metadata only, shown paused (the media bin does the same)
		return (
			<video
				src={`${picture.src}#t=0.1`}
				data-testid="candidate-picture"
				data-picture="video"
				preload="metadata"
				muted
				playsInline
				tabIndex={-1}
				aria-hidden="true"
				onError={() => setFailed(picture.src)}
			/>
		);
	return (
		<img
			src={picture.src}
			alt=""
			data-testid="candidate-picture"
			data-picture="image"
			loading="lazy"
			referrerPolicy="no-referrer"
			onError={() => {
				setFailed(picture.src);
				onLost?.();
			}}
		/>
	);
}
