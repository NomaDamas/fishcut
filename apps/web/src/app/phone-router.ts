// Where a phone is (#2520): hash routes like the Mac's (router.ts), with the way the person came. Each step deeper is an entry
// of the browser's own history, so the phone's back gesture and the button in the head do the same.
//   #/                 the home: the prompt, and the videos to go on with
//   #/videos           모든 영상
//   #/references       레퍼런스 찾기 (read only on a phone the Mac has not allowed)
//   #/metrics          지표, read only
//   #/p/<id>           a video: its picture and its conversation (`#/assistant/<id>`, the Mac's address, is the same page)
//   #/new/<id>         a new video that is still this conversation
//   #/analysis/<id>    영상 분석 (#2542) is not on a phone yet: the address of an analysis opens its conversation as a video's
// The settings open over any of them with `?settings=<section>` (shared/lib/settings-nav.ts).
import { useSyncExternalStore } from "react";
import { pageHash } from "@/shared/lib";
import type { PhoneEnter } from "@/shared/ui";
import { parseRoute } from "./router.ts";

export type PhoneRoute =
	| { page: "home" }
	| { page: "videos" }
	| { page: "references" }
	| { page: "metrics" }
	| { page: "video"; projectId: string }
	| { page: "new"; conversationId: string };

export function parsePhoneHash(hash: string): PhoneRoute {
	try {
		const begun = /^#\/new\/([^/]+)$/.exec(pageHash(hash))?.[1];
		if (begun)
			return { page: "new", conversationId: decodeURIComponent(begun) };
		const route = parseRoute(hash);
		// 영상 분석 is not on a phone yet (#2542): the address of one analysis still opens its conversation
		if (route.page === "analysis")
			return route.projectId
				? { page: "video", projectId: route.projectId }
				: { page: "home" };
		return route.page === "editor" || route.page === "assistant"
			? { page: "video", projectId: route.projectId }
			: route;
	} catch {
		// an address cut short in the middle of a character names no video
		return { page: "home" };
	}
}

export function phoneHash(route: PhoneRoute): string {
	switch (route.page) {
		case "home":
			return "#/";
		case "video":
			return `#/p/${encodeURIComponent(route.projectId)}`;
		case "new":
			return `#/new/${encodeURIComponent(route.conversationId)}`;
		default:
			return `#/${route.page}`;
	}
}

export interface PhoneVisit {
	hash: string;
	/** How many steps from the page the person came in by; kept with the history entry. */
	depth: number;
	/** How this page came in; undefined when it did not move. */
	enter: PhoneEnter;
}

const depthNow = (): number => Number(history.state?.fishcutPhone) || 0;
const hashNow = () => pageHash(location.hash) || "#/";

let visit: PhoneVisit | undefined;
/** Reads the address again. `moved`: the browser has already drawn the change itself (a swipe back on an iPhone). */
function look(moved = false): PhoneVisit {
	// before there was a home, the Mac's QR code and the icon on the phone's home screen opened 모든 영상: they begin at the
	// home too. A wall the person went to from here has its depth, and stays when it is loaded again
	if (!visit && depthNow() === 0 && location.hash === "#/videos")
		history.replaceState(history.state, "", "#/");
	const hash = hashNow();
	const depth = depthNow();
	if (visit?.hash !== hash || visit.depth !== depth)
		visit = {
			hash,
			depth,
			enter:
				!visit || moved || visit.hash === hash || visit.depth === depth
					? undefined
					: depth > visit.depth
						? "forward"
						: "back",
		};
	return visit;
}

function subscribe(changed: () => void) {
	const back = (event: PopStateEvent) => {
		look(event.hasUAVisualTransition);
		changed();
	};
	const go = () => {
		look();
		changed();
	};
	window.addEventListener("popstate", back);
	window.addEventListener("hashchange", go);
	return () => {
		window.removeEventListener("popstate", back);
		window.removeEventListener("hashchange", go);
	};
}

/** The page's address without the settings over it, and how the page came in. */
export const usePhoneVisit = (): PhoneVisit =>
	useSyncExternalStore(subscribe, () => look());

/** Goes one step deeper, or, with `replace`, to a page that stands in this one's place. */
export function goPhone(route: PhoneRoute, { replace = false } = {}): void {
	const hash = phoneHash(route);
	if (hash === location.hash) return;
	const oldURL = location.href;
	if (replace) history.replaceState(history.state, "", hash);
	else history.pushState({ fishcutPhone: depthNow() + 1 }, "", hash);
	window.dispatchEvent(
		new HashChangeEvent("hashchange", { oldURL, newURL: location.href }),
	);
}

/**
 * Out to the page the person came in by, which is the home: what lay between is not there any more (a video that has left
 * the lists). From a page that was opened by its address the home takes that page's place.
 */
export function phoneHome(): void {
	const home = () => goPhone({ page: "home" }, { replace: true });
	const depth = depthNow();
	if (depth === 0) home();
	else {
		window.addEventListener("popstate", home, { once: true });
		history.go(-depth);
	}
}

/** Back to the page before, or to the home from a page that was opened by its address. */
export function phoneBack(): void {
	if (depthNow() > 0) history.back();
	else goPhone({ page: "home" }, { replace: true });
}
