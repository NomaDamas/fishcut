// Hash routes, so every path the daemon serves is index.html and a reload keeps the place:
//   #/            the start window's 홈 (templates and the continue row), with the AI dock beside it (#1956)
//   #/library     the same 홈 (the address the start window had before the dock; kept so old links and bookmarks work)
//   #/assistant/<id>  the start window's 홈 with the AI dock open on that project (the editor's AI button comes here)
//   #/videos      every project the daemon has open
//   #/references  the reference finder
//   #/analysis    영상 분석 (#2542): a video link starts an analysis; #/analysis/<id> is one analysis and its conversation
//   #/metrics     the 지표 page (publishing metrics and channel analysis)
//   #/p/<id>      editor of an open project; `?at=<seconds>` opens it at that second, once (shared/lib/editor-at.ts)
// The settings screen opens over any route with `?settings=<section>` after the page's hash (shared/lib/settings-nav.ts,
// #1126, #2110), so the work page keeps its place and its state under it.
import { useSyncExternalStore } from "react";
import { analysisHash } from "@/entities/project";
import { hashAt, pageHash } from "@/shared/lib";

export type Route =
	| { page: "home" }
	| { page: "assistant"; projectId: string }
	| { page: "videos" }
	| { page: "references" }
	| { page: "analysis"; projectId?: string | undefined }
	| { page: "metrics" }
	| { page: "editor"; projectId: string };

export function parseRoute(hash: string): Route {
	const page = pageHash(hash);
	const m = /^#\/p\/([^/]+)$/.exec(page);
	if (m?.[1]) return { page: "editor", projectId: decodeURIComponent(m[1]) };
	const assistant = /^#\/assistant\/([^/]+)$/.exec(page);
	if (assistant?.[1])
		return { page: "assistant", projectId: decodeURIComponent(assistant[1]) };
	const analysis = /^#\/analysis(?:\/([^/]+))?$/.exec(page);
	if (analysis)
		return {
			page: "analysis",
			...(analysis[1] ? { projectId: decodeURIComponent(analysis[1]) } : {}),
		};
	if (page === "#/library") return { page: "home" };
	if (page === "#/references") return { page: "references" };
	if (page === "#/videos") return { page: "videos" };
	if (page === "#/metrics") return { page: "metrics" };
	return { page: "home" };
}

export function routeHash(route: Route): string {
	if (route.page === "editor")
		return `#/p/${encodeURIComponent(route.projectId)}`;
	if (route.page === "assistant")
		return `#/assistant/${encodeURIComponent(route.projectId)}`;
	if (route.page === "analysis")
		return route.projectId ? analysisHash(route.projectId) : "#/analysis";
	return route.page === "references"
		? "#/references"
		: route.page === "videos"
			? "#/videos"
			: route.page === "metrics"
				? "#/metrics"
				: "#/";
}

const subscribe = (cb: () => void) => {
	window.addEventListener("hashchange", cb);
	return () => window.removeEventListener("hashchange", cb);
};

/** The page route; opening or closing the settings screen does not change it (the page does not re-render). */
export function useRoute(): Route {
	const page = useSyncExternalStore(subscribe, () => pageHash(location.hash));
	return parseRoute(page);
}

/**
 * Goes to a page. The settings screen is not part of the page's address, so going anywhere closes it (#2110).
 * `atSeconds` asks the editor gone to for that second (#2865).
 */
export function go(route: Route, atSeconds?: number): void {
	location.hash = hashAt(routeHash(route), atSeconds);
}
