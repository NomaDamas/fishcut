// A candidate's picture on a phone's card and in its sheet: the one its list has, or, for a TikTok or Instagram post
// without one, what the phone learns by asking once it is on screen (`model/use-phone-pictures.ts`). A card says "미리보기 없음"
// only when that is known.
import type { DiscoveryCandidateView } from "@fishcut/core/discovery";
import { useRef } from "react";
import { SkeletonPoster } from "@/shared/ui";
import { wantsCandidatePicture } from "../lib/picture-requests.ts";
import type { usePhonePictures } from "../model/use-phone-pictures.ts";
import { CandidateThumb, useAskOnScreen } from "./CandidateThumb.tsx";

export function PhoneThumb({
	candidate: c,
	pictures,
	className,
}: {
	candidate: DiscoveryCandidateView;
	pictures: ReturnType<typeof usePhonePictures>;
	/** The 9:16 frame, which is there before the picture. */
	className: string | undefined;
}) {
	const frame = useRef<HTMLSpanElement>(null);
	const asks = wantsCandidatePicture(c);
	const picture = asks ? pictures.known.get(c.id) : "none";
	const here = typeof picture === "object" ? picture : undefined;
	useAskOnScreen(frame, asks && !here && pictures.ask, c.id);
	return (
		<span ref={frame} className={className}>
			{picture === "coming" ? (
				<SkeletonPoster />
			) : (
				picture && (
					<CandidateThumb
						candidate={
							here ? { ...c, preview: { kind: "image", url: here.url } } : c
						}
						onLost={here && (() => pictures.lost(c.id))}
					/>
				)
			)}
		</span>
	);
}
