// What the remote address may ask (Tailscale 원격 모드, #1637, #2093). A request whose Host is the configured public
// Origin's host passes without the token or a window session (guard.ts), so it is checked against this one list
// instead: what the phone's web page needs to watch and make the core edits (docs/decisions.md 2026-11-24, 2026-12-08).
// Anything not listed is 403 `remote_route_forbidden`, so a route added later stays closed to the remote address until
// someone adds it here. A row is a method and a path of exact segments, `:name` standing for one segment; the web app's
// own files are the one row that is not an /api path.
//
// Rows that also look at the request body or query are checked where the route is handled (routes.ts, `remote`):
//   - `POST /api/projects/open` opens only a project already in the daemon's list (its exact `path`), never `create` and
//     never by `post` (#2793).
//   - `GET /api/capcut-luts/file` reads only a colour lookup an open document names.
//   - `GET /api/providers` answers without the local model folders (`config.model_paths`).
//   - `apply`, `undo`, `redo` already refuse the `capcut` draft-write options from anything but the socket.
//   - `POST /api/projects/:id/import` (a tailnet row) takes only the phone's guarded byte upload (edit-routes.ts).
//   - `GET /api/discover/*` is the 레퍼런스 찾기 screen read-only (#2150): `saved` starts no refresh of API data there
//     (discover-routes.ts), and a candidate's `preview` is only a downloaded reference's own media, never a file the
//     daemon keeps for it. The writes (search, import, save, follow, refresh) are tailnet rows (#2717), without a
//     `thumbnail` path. The kept pictures are tailnet rows too (#2936): `thumbnails` takes the ids of cards and nothing
//     else, and its answer tells where each file is read.
//     No `/api/discover/datasets` route is on either list, reads included (#2215): a reference dataset is a local file
//     collection that only this Mac's screen and CLI browse (discover-routes.ts refuses them again by the address, as a
//     second lock). Neither are `link` (it reads a project folder by its path) and the refresh of every account at once.
//     `GET /api/discover/shelf` (#2827) stays off too: it tells this person's numbers and reads project folders. So do
//     `/api/discover/browse` and `/api/discover/words` (#2837): they tell what the person searched and kept. Their files
//     (reference-shelf.ts, reference-browse.ts) refuse them again.
//   - `POST /api/projects` (a tailnet row, #2717) takes a name alone: the daemon picks the folder, and the 분석 프로젝트 of
//     a link stays the Mac's to make.
//   - `POST /api/projects/:id/jobs` (a tailnet row, #2717) starts `reference.download` of one public video link and no
//     other job.
//   - `POST /api/publishing/sync` (a tailnet row, #2719) reads every connected channel and takes no channel's name.
//
// A request from the same tailnet may ask for more: the AI 작업실 (#2135), a new video started there, where Pi works now,
// the 지표 screen (#2520) and its sync (#2719), and a video's place in the lists (#2714). The rest of the app is opened one
// feature at a time (#2614). The proof is the identity header Tailscale Serve adds when it proxies a request
// from a tailnet user, `Tailscale-User-Login` (tailnetRequest below). Serve removes any copy a client sends and does not
// add it for Funnel (the public internet) or for a tagged device, so a request without it stays on the list above. Those
// requests also take TAILNET_ROUTES, and nothing else: no job but the download of a reference, no publishing, no path,
// key, provider setting, phone management or shutdown.
//
// The header is not enough for those rows (#2155): the daemon also asks Tailscale who the request's device is, takes only
// the login that owns this Mac's node, and not a device the person turned off in Fishcut on the Mac (tailnet-devices.ts).
// So a TAILNET_ROUTES row answers only with a grant from that check, and routes.ts refuses one that arrives without it.
// The page learns whether its device has the grant from `GET /api/tailnet/device`, a row of the plain list.
import { type ApiError, apiError } from "./errors.ts";

export interface RemoteRoute {
	readonly method: "GET" | "POST" | "PUT";
	/** `/api/...` with `:name` for one segment, or `APP_FILES` for the web app's files. */
	readonly path: string;
	/** Why the phone needs it. */
	readonly why: string;
}

/** The web app's own files: any GET whose first segment is not `api`, `health` or `launch` (files.ts webResponse). */
export const APP_FILES = "/<web app>";

export const REMOTE_ROUTES: readonly RemoteRoute[] = [
	{ method: "GET", path: APP_FILES, why: "the page itself" },
	{
		method: "GET",
		path: "/health",
		why: "the page reads the public address and the build",
	},
	{
		method: "GET",
		path: "/api/presence",
		why: "the window stream (old-build banner)",
	},
	{ method: "GET", path: "/api/projects", why: "the project list" },
	{
		method: "GET",
		path: "/api/tailnet/device",
		why: "the page asks whether this device may use the AI 작업실 (answers without any lookup when the request has no tailnet proof)",
	},
	{
		method: "GET",
		path: "/api/readings",
		why: "the 대본 step marks the words 내 읽기 사전 changes (a read; the write, POST, stays on the Mac)",
	},
	// read-only catalogs the editor loads on open (no key values, no cost; the provider list's local model folders
	// are emptied for the remote address, routes.ts)
	{ method: "GET", path: "/api/models", why: "the editor's model lists" },
	{ method: "GET", path: "/api/providers", why: "the editor's provider list" },
	{
		method: "GET",
		path: "/api/image-styles",
		why: "the editor's image style list",
	},
	// the 레퍼런스 찾기 screen, read-only (#2150). `GET /api/discover/candidates/:id`, `.../accounts/:id`, `/api/discover/datasets/*`
	// and every POST are not here: a page without the proof of TAILNET_ROUTES hides those controls (every page on the remote
	// address the 데이터셋 tab), and the 분석 작업면 reads a candidate's 내 메모 on this Mac only (#2198)
	{
		method: "GET",
		path: "/api/discover/providers",
		why: "the reference screen's provider line (no search runs)",
	},
	{
		method: "GET",
		path: "/api/discover/searches",
		why: "the reference screen's latest search",
	},
	{
		method: "GET",
		path: "/api/discover/searches/:id",
		why: "one search of the reference screen",
	},
	{
		method: "GET",
		path: "/api/discover/results",
		why: "the reference screen's temporary candidates",
	},
	{
		method: "GET",
		path: "/api/discover/saved",
		why: "the reference screen's saved candidates (no refresh of API data)",
	},
	{
		method: "GET",
		path: "/api/discover/accounts",
		why: "the reference screen's followed accounts",
	},
	{
		method: "GET",
		path: "/api/discover/accounts/:id/candidates",
		why: "the candidates of one followed account",
	},
	{
		method: "POST",
		path: "/api/projects/open",
		why: "a card tap marks a listed project opened",
	},
	{ method: "GET", path: "/api/projects/:id", why: "the document" },
	{
		method: "GET",
		path: "/api/projects/:id/events",
		why: "changes from the Mac and Claude Code",
	},
	{
		method: "GET",
		path: "/api/projects/:id/text-layout",
		why: "the preview draws text",
	},
	{
		method: "GET",
		path: "/api/projects/:id/fonts/:family/:weight",
		why: "the preview's fonts",
	},
	{ method: "GET", path: "/api/projects/:id/poster", why: "the video cards" },
	{
		method: "GET",
		path: "/api/projects/:id/media/:asset",
		why: "the preview plays the project's media",
	},
	{
		method: "GET",
		path: "/api/projects/:id/media/:asset/peaks",
		why: "the timeline's waveforms",
	},
	{
		method: "GET",
		path: "/api/capcut-luts/file",
		why: "the preview's colour filters",
	},
	{
		method: "POST",
		path: "/api/projects/:id/apply",
		why: "split, trim, delete",
	},
	{
		method: "POST",
		path: "/api/projects/:id/draft/judge",
		why: "a draft project dims an edit CapCut would refuse",
	},
	{ method: "POST", path: "/api/projects/:id/undo", why: "undo" },
	{ method: "POST", path: "/api/projects/:id/redo", why: "redo" },
	{
		method: "POST",
		path: "/api/projects/:id/gesture/begin",
		why: "a timeline drag",
	},
	{
		method: "POST",
		path: "/api/projects/:id/gesture/update",
		why: "a timeline drag",
	},
	{
		method: "POST",
		path: "/api/projects/:id/gesture/commit",
		why: "a timeline drag",
	},
	{
		method: "POST",
		path: "/api/projects/:id/gesture/cancel",
		why: "a timeline drag",
	},
];

/**
 * What a request from the same tailnet may ask beyond REMOTE_ROUTES (#2135, #2520): the AI 작업실 and the photo or video
 * it attaches, the conversation that starts a new video, where Pi works now, the 지표 screen's reads, 완료로 옮기기 and
 * 목록에서 빼기 of a listed video (#2714; its files stay, and putting it back takes a folder path, so that is the Mac's),
 * the writes of the 레퍼런스 찾기 screen up to a reference in a video (#2717) and the pictures of its cards (#2936). Pi runs
 * its own tools inside the daemon (pi-agent.ts, `noTools: "builtin"`; pi-tools.ts reaches the CLI over the socket), so the
 * job row is for that download alone. The daemon picks a new video's folder (agent-routes.ts), so no row takes a client
 * path. The 지표 rows answer from the files a sync stored and ask no service, but for the sync itself (#2719), which reads
 * this Mac's own channels with the tokens it has and publishes nothing; as on this Mac, reading drops the numbers past
 * their 30 days.
 * The two defaults a device may set choose among the models that are connected here: no provider, key or address.
 * Left out on purpose: `GET /api/agent/workspace/conversations` (it would give a device the ids of conversations it did
 * not start), both `agent/steer` routes (a turn this Mac started holds its shell and files, so no word of a device may
 * turn it), every other publishing route, `giphy/*` and keys.
 */
export const TAILNET_ROUTES: readonly RemoteRoute[] = [
	{
		method: "GET",
		path: "/api/agent/conversations",
		why: "the AI 작업실's history over all videos",
	},
	{
		method: "GET",
		path: "/api/agent/activity",
		why: "which videos Pi works on now, and which wait for an approval and how much (a read from memory)",
	},
	{
		method: "POST",
		path: "/api/agent/workspace/conversations",
		why: "a conversation that starts a new video",
	},
	{
		method: "GET",
		path: "/api/agent/workspace",
		why: "that conversation's messages and state",
	},
	{
		method: "POST",
		path: "/api/agent/workspace/attachments",
		why: "a photo or video for the video that conversation will make (bytes only, the phone's checks, prompt-files.ts)",
	},
	{
		method: "POST",
		path: "/api/agent/workspace/prompt",
		why: "a message there; Pi makes the new project in the daemon's own folder",
	},
	{
		method: "POST",
		path: "/api/agent/workspace/cancel",
		why: "stop the answer there",
	},
	{
		method: "GET",
		path: "/api/publishing/metrics",
		why: "the 지표 screen's numbers (stored files; no service is asked)",
	},
	{
		method: "GET",
		path: "/api/publishing/pictures/:file",
		why: "the pictures of the posts on the 지표 screen",
	},
	{
		method: "GET",
		path: "/api/publishing/sync",
		why: "when those numbers were last read, and which channels are being read now",
	},
	{
		method: "POST",
		path: "/api/publishing/sync",
		why: "the 지표 screen's 동기화: every connected channel read again (#2719)",
	},
	{
		method: "GET",
		path: "/api/agent/models",
		why: "the settings' Pi model list (the dock reads its models from the conversation state)",
	},
	{
		method: "PUT",
		path: "/api/agent/models/default",
		why: "the settings' 기본 모델: one of the models Pi has here, for the Mac's AI 작업실 too (#2715)",
	},
	{
		method: "PUT",
		path: "/api/agent/thinking/default",
		why: "the settings' 기본 추론 강도, for the Mac's AI 작업실 too (#2715)",
	},
	{
		method: "GET",
		path: "/api/projects/:id/agent/conversations",
		why: "the conversations of one video",
	},
	{
		method: "POST",
		path: "/api/projects/:id/agent/conversations",
		why: "a new conversation",
	},
	{
		method: "GET",
		path: "/api/projects/:id/agent",
		why: "a conversation's messages and state",
	},
	{
		method: "POST",
		path: "/api/projects/:id/agent/prompt",
		why: "a message to Pi",
	},
	{
		method: "POST",
		path: "/api/projects/:id/agent/approval",
		why: "the one-time approval of a paid generation",
	},
	{
		method: "POST",
		path: "/api/projects/:id/agent/cancel",
		why: "stop the answer",
	},
	{
		method: "POST",
		path: "/api/projects/:id/import",
		why: "a photo or video attached to the conversation (bytes only, the phone's checks)",
	},
	{
		method: "POST",
		path: "/api/projects/:id/done",
		why: "완료로 옮기기 and back, from the video's page",
	},
	{
		method: "POST",
		path: "/api/projects/:id/close",
		why: "목록에서 빼기, from the video's page: its files stay, and it is refused while Pi works there",
	},
	// 레퍼런스 찾기, its writes (#2717): the services are asked with this Mac's own keys, limits and queues, as from its window.
	// Not a candidate's script styles (`tag`, `untag`), which only the CLI sets
	{
		method: "POST",
		path: "/api/discover/search",
		why: "a search of the reference screen",
	},
	{
		method: "POST",
		path: "/api/discover/searches/:id/cancel",
		why: "stop that search",
	},
	{
		method: "POST",
		path: "/api/discover/import",
		why: "a candidate from a video's link (no picture file of this Mac and no look-up at TikTok, discover-routes.ts)",
	},
	{
		method: "POST",
		path: "/api/discover/thumbnails",
		why: "the pictures of the TikTok and Instagram cards on screen: where each is read, or the daemon fetches it (#2936)",
	},
	{
		method: "GET",
		path: "/api/discover/candidates/:id/thumbnail",
		why: "one of those pictures, from the file the daemon keeps",
	},
	{
		method: "POST",
		path: "/api/discover/candidates/:id/save",
		why: "keep a candidate, with the memo",
	},
	{
		method: "POST",
		path: "/api/discover/candidates/:id/unsave",
		why: "let it go",
	},
	{
		method: "POST",
		path: "/api/discover/candidates/:id/attach",
		why: "가져가 분석: where the reference came from, as a note of the video",
	},
	{
		method: "POST",
		path: "/api/discover/accounts",
		why: "follow a creator's public account",
	},
	{
		method: "POST",
		path: "/api/discover/accounts/:id/refresh",
		why: "read one followed account again",
	},
	{
		method: "POST",
		path: "/api/discover/accounts/:id/unfollow",
		why: "stop following it",
	},
	{
		method: "POST",
		path: "/api/projects",
		why: "가져가 분석 into a new video: a name alone, in the daemon's own folder (routes.ts)",
	},
	{
		method: "POST",
		path: "/api/projects/:id/jobs",
		why: "가져가 분석: the download of that one public video, no other job (routes.ts)",
	},
];

function segments(path: string): string[] {
	return path.split("/").filter(Boolean);
}

const rowsOf = (list: readonly RemoteRoute[]) =>
	list.map((r) => ({
		...r,
		parts: r.path === APP_FILES ? undefined : segments(r.path),
	}));
const ROWS = rowsOf(REMOTE_ROUTES);
const TAILNET_ROWS = rowsOf(TAILNET_ROUTES);

/** Where the daemon's own port sees Tailscale Serve: it proxies to `127.0.0.1`, so its requests come from loopback. */
const LOOPBACK_PEERS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * Whether a request on the remote address comes from a user of the same tailnet (#2135). Serve puts the user's login in
 * `Tailscale-User-Login` and removes any copy the client sent; it adds nothing for a Funnel request (it sets
 * `Tailscale-Funnel-Request` instead) or a tagged device. Only a connection from this computer counts: a daemon bound
 * to another address (`--host`) could be reached by a client that sends the header itself. A process on this computer can
 * still send it (docs/decisions.md 2026-12-09, 남는 한계 "위조"): the same user already has the token, another user already had
 * the plain list since #1637 and now also gets the AI 작업실.
 */
export function tailnetRequest(
	req: Request,
	peer: string | undefined,
): boolean {
	if (peer === undefined || !LOOPBACK_PEERS.has(peer)) return false;
	if (req.headers.has("tailscale-funnel-request")) return false;
	return (req.headers.get("tailscale-user-login") ?? "").trim() !== "";
}

/**
 * Whether a method and path are a row that only a tailnet device with a grant may ask (a TAILNET_ROUTES row the plain
 * list does not have). routes.ts refuses such a request that comes without the grant (#2155).
 */
export function tailnetOnly(method: string, pathname: string): boolean {
	return (
		remoteRoute(method, pathname, false) === undefined &&
		remoteRoute(method, pathname, true) !== undefined
	);
}

/** The row a request matches, or undefined. `tailnet`: the request passed tailnetRequest. */
export function remoteRoute(
	method: string,
	pathname: string,
	tailnet = false,
): RemoteRoute | undefined {
	const parts = segments(pathname);
	const match = (row: (typeof ROWS)[number]) => {
		if (row.method !== method) return false;
		if (!row.parts)
			return (
				parts[0] === undefined ||
				!["api", "health", "launch"].includes(parts[0])
			);
		return (
			row.parts.length === parts.length &&
			row.parts.every((p, i) => p.startsWith(":") || p === parts[i])
		);
	};
	return ROWS.find(match) ?? (tailnet ? TAILNET_ROWS.find(match) : undefined);
}

/** 403 `remote_route_forbidden` unless the request is on the list (and, for a tailnet request, its extra rows). */
export function remoteRefusal(
	req: Request,
	tailnet = false,
): ApiError | undefined {
	const { pathname } = new URL(req.url);
	if (remoteRoute(req.method, pathname, tailnet)) return undefined;
	return remoteForbidden(`${req.method} ${pathname}`);
}

export function remoteForbidden(what: string): ApiError {
	return apiError(
		403,
		"remote_route_forbidden",
		`${what} is not available on the remote address; do it in Fishcut on the Mac or with the CLI`,
	);
}
