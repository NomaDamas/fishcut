// The picture of a 프로젝트 포스터 for a card that shows a project: asked for when the card comes near the view.
import { useCallback, useEffect, useState } from "react";
import { knownPoster, requestPoster } from "./poster-cache.ts";

/** How far outside the view a card starts asking for its poster, so a scroll finds it drawn. */
const POSTER_VIEW_MARGIN = "200px";
/** The nearest ancestor that scrolls (the page's content card): the view a card's margin is measured in. */
function scrollRoot(el: Element): Element | null {
	for (let p = el.parentElement; p; p = p.parentElement) {
		if (["auto", "scroll", "overlay"].includes(getComputedStyle(p).overflowY))
			return p;
	}
	return null;
}

interface PosterObserverGroup {
	readonly observer: IntersectionObserver;
	readonly targets: Map<Element, () => void>;
}

/** One observer per scrolling card area, instead of one observer for every project card. */
const posterObservers = new Map<Element | null, PosterObserverGroup>();

function observePoster(el: Element, onVisible: () => void): () => void {
	const root = scrollRoot(el);
	let group = posterObservers.get(root);
	if (!group) {
		const targets = new Map<Element, () => void>();
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (!entry.isIntersecting) continue;
					const callback = targets.get(entry.target);
					if (!callback) continue;
					targets.delete(entry.target);
					observer.unobserve(entry.target);
					callback();
				}
				if (targets.size === 0) {
					observer.disconnect();
					if (posterObservers.get(root)?.observer === observer)
						posterObservers.delete(root);
				}
			},
			{ root, rootMargin: POSTER_VIEW_MARGIN },
		);
		group = { observer, targets };
		posterObservers.set(root, group);
	}
	group.targets.set(el, onVisible);
	group.observer.observe(el);
	return () => {
		group?.targets.delete(el);
		group?.observer.unobserve(el);
		if (group?.targets.size === 0) {
			group.observer.disconnect();
			if (posterObservers.get(root) === group) posterObservers.delete(root);
		}
	};
}

/**
 * The picture of the project's 프로젝트 포스터 as an object URL, or null while there is none (not asked yet, being drawn,
 * nothing to show, an older daemon). It is asked for once the element `ref` points at comes within POSTER_VIEW_MARGIN of
 * its scrolling container's view, and asked again after every edit (`url` changes); the picture shown stays until a newer
 * one replaces it, or the daemon says the document has nothing to show. `waiting`: there is none yet and one can still
 * come, so a card holds its place.
 */
export function useRenderedPoster(url: string | undefined): {
	ref: (el: HTMLElement | null) => (() => void) | undefined;
	src: string | null;
	waiting: boolean;
} {
	const [seen, setSeen] = useState(false);
	const [src, setSrc] = useState<string | null>(null);
	/** The address nothing came for: the daemon has no picture of it, or could not be asked. */
	const [nothing, setNothing] = useState<string | null>(null);
	// React 19 calls the returned cleanup when the element goes. Cards in one
	// scrolling area share a single IntersectionObserver.
	const ref = useCallback(
		(el: HTMLElement | null) => {
			if (!el || seen || !url) return undefined;
			if (typeof IntersectionObserver === "undefined") {
				setSeen(true);
				return undefined;
			}
			return observePoster(el, () => setSeen(true));
		},
		[seen, url],
	);
	useEffect(() => {
		if (!url || !seen) return;
		const abort = new AbortController();
		const request = requestPoster(url);
		void request.promise.then(
			(answer) => {
				if (abort.signal.aborted) return;
				if (answer.state === "ready") return setSrc(answer.src);
				if (answer.state === "none") setSrc(null);
				setNothing(url);
			},
			() => {
				// the daemon is gone or refused, or the card left: the card keeps the poster it shows
				if (!abort.signal.aborted) setNothing(url);
			},
		);
		return () => {
			abort.abort();
			request.release();
		};
	}, [url, seen]);
	// from the first render of a card that comes back, or it holds a place and takes it away again each time
	const known = url ? knownPoster(url) : undefined;
	const shown =
		known?.state === "ready" ? known.src : known?.state === "none" ? null : src;
	const waiting = !!url && !shown && known?.state !== "none" && nothing !== url;
	return { ref, src: shown, waiting };
}
