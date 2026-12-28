// The picture of a 레퍼런스 후보 card (glossary 후보 썸네일): one of the sources `cardPicture` picks, or the words
// "미리보기 없음". A picture that does not load (a file or a project that is gone) falls back to the words too.
// A TikTok or Instagram card with none, once it is on screen, asks the daemon to fetch its picture (#2229) through the
// request function of the page (`PictureRequestContext`); the file shows up with the next read of the lists.
import type { DiscoveryCandidateView } from "@fishcut/core/discovery";
import {
	createContext,
	type RefObject,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { cardPicture } from "../lib/discovery-views.ts";
import { wantsCandidatePicture } from "../lib/picture-requests.ts";

/** How a card asks for its picture; null where it does not (the read-only page, and a phone's card: `PhoneThumb.tsx`). */
export const PictureRequestContext = createContext<
	((id: string) => void) | null
>(null);

/**
 * Asks once for a card's picture when the card comes on screen. `ask` is null for a card that wants none. Where nothing
 * tells what is on screen it asks for nothing rather than for every card of a long list.
 */
export function useAskOnScreen(
	card: RefObject<HTMLElement | null>,
	ask: ((id: string) => void) | null | undefined | false,
	id: string | undefined,
): void {
	useEffect(() => {
		const el = card.current;
		if (!ask || !id || !el) return;
		if (typeof IntersectionObserver === "undefined") return;
		const watch = new IntersectionObserver((entries) => {
			if (entries.some((e) => e.isIntersecting)) {
				ask(id);
				watch.disconnect();
			}
		});
		watch.observe(el);
		return () => watch.disconnect();
	}, [card, ask, id]);
}

export function CandidateThumb({
	candidate,
	onLost,
}: {
	candidate: Pick<DiscoveryCandidateView, "thumbnail_url" | "preview"> &
		Partial<Pick<DiscoveryCandidateView, "id" | "platform" | "url">>;
	/** The picture did not load from its address. */
	onLost?: (() => void) | undefined;
}) {
	const picture = cardPicture(candidate);
	const ask = useContext(PictureRequestContext);
	const frame = useRef<HTMLDivElement>(null);
	const wants =
		!!candidate.platform &&
		wantsCandidatePicture({
			platform: candidate.platform,
			url: candidate.url ?? "",
			thumbnail_url: candidate.thumbnail_url,
			preview: candidate.preview,
		});
	useAskOnScreen(frame, wants && ask, candidate.id);
	// the address that failed, so a candidate that gets another picture later is tried again
	const [failed, setFailed] = useState<string | null>(null);
	if (!picture || failed === picture.src)
		return (
			<div className="discovery-no-image" ref={frame}>
				미리보기 없음
			</div>
		);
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
