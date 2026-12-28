// The pictures of the TikTok and Instagram cards on an allowed phone (glossary 후보 썸네일, #2936). Every page on the remote
// address reads the same lists, and they do not say where a stored picture is. So such a card asks when it comes on screen
// (`POST /api/discover/thumbnails`, for an allowed device alone): the answer has the address of a picture that is there,
// and the Mac fetches the others as it does for its own page.
import { useEffect, useMemo, useRef, useState } from "react";
import { DiscoverError, unreachable } from "../lib/discover.ts";
import {
	createRequester,
	type PictureAnswer,
	pauseLine,
	type ThumbnailsState,
} from "../lib/picture-requests.ts";
import { request } from "./use-discovery.ts";

/** What the phone knows of a card's picture. Of one that has not been on screen it knows nothing. */
export type PhonePicture = "coming" | "none" | { url: string };

/** How many times a card's file is read before the card says it has no picture. */
const READS = 3;

/** The Mac did not answer, or could not tell just then who asks: this says nothing of the pictures. */
const passing = (error: unknown): boolean =>
	unreachable(error) ||
	(error instanceof DiscoverError &&
		(error.status >= 500 || error.cause === "tailnet_unverified"));

/** `againMs`: how long it waits to ask again, about a card the Mac queued or after a request that came to nothing. */
export function usePhonePictures(againMs = 3000) {
	const [known, setKnown] = useState<ReadonlyMap<string, PhonePicture>>(
		new Map(),
	);
	const [queue, setQueue] = useState<ThumbnailsState | null>(null);
	/** Each round is a new requester, which every card on screen without a picture asks. */
	const [round, setRound] = useState(0);
	/** The rounds in which the file of a card did not come from its address. */
	const unread = useRef(new Map<string, Set<number>>());
	const requester = useMemo(() => {
		/** It was replaced: what it asked about has been asked again, and a late failure of its own says nothing. */
		let over = false;
		const learn = (write: (next: Map<string, PhonePicture>) => void) =>
			setKnown((now) => {
				const next = new Map(now);
				write(next);
				return next;
			});
		const renew = () => {
			if (!over) setRound(round + 1);
		};
		const again = () => setTimeout(renew, againMs);
		const asking = createRequester({
			// long enough for the cards of one screen to go together
			delayMs: 100,
			pollMs: againMs,
			send(ids) {
				learn((next) => {
					for (const id of ids) if (!next.has(id)) next.set(id, "coming");
				});
				return request<PictureAnswer>("thumbnails", { ids }).catch((error) => {
					if (!over) {
						const lost = passing(error);
						learn((next) => {
							for (const id of ids)
								if (lost) next.delete(id);
								else next.set(id, "none");
						});
						if (lost) again();
					}
					throw error;
				});
			},
			onAnswer({ items, thumbnails }) {
				learn((next) => {
					for (const { id, state, picture } of items)
						next.set(
							id,
							picture
								? { url: picture }
								: state === "queued"
									? "coming"
									: "none",
						);
				});
				if (thumbnails) setQueue(thumbnails);
			},
		});
		return {
			ask: asking.ask,
			renew,
			/** A card's file did not come from its address: the phone was away, or the Mac has it no more. */
			lost(id: string) {
				const rounds = unread.current.get(id) ?? new Set();
				unread.current.set(id, rounds.add(round));
				const more = rounds.size < READS;
				learn((next) => next.set(id, more ? "coming" : "none"));
				if (more) again();
			},
			stop() {
				over = true;
				asking.stop();
			},
		};
	}, [round, againMs]);
	useEffect(() => requester.stop, [requester]);
	// a service is left alone until a time: then its cards on screen ask again. Never at once, as the two clocks may differ
	useEffect(() => {
		if (!queue?.paused.length) return;
		const left =
			Math.min(...queue.paused.map((p) => Date.parse(p.until))) - Date.now();
		const timer = setTimeout(
			() => {
				setQueue(null);
				requester.renew();
			},
			Math.max(left || 0, 20 * againMs),
		);
		return () => clearTimeout(timer);
	}, [queue, requester, againMs]);
	return {
		known,
		/** Asks for the picture of a card on screen; it changes when every such card is to ask again. */
		ask: requester.ask,
		lost: requester.lost,
		/** The line about a service that refuses for now, or null. */
		rests: pauseLine(queue),
	};
}
