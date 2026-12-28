// Checks on a browser's request to the daemon port (host, origin and fetch-metadata), as a plain function:
//   - Host must name this port on 127.0.0.1 or localhost, or an explicitly configured public Origin
//     (DNS rebinding: a foreign name resolving to us).
//   - Origin, when present, must be this port on 127.0.0.1 or localhost (other sites' pages).
//   - Sec-Fetch-Site same-site or cross-site is refused unless it is a top-level GET navigation, so a link
//     may open the app but another localhost port or site may not fetch, submit to, or embed it.
// The Unix socket skips these checks: its 0600 mode lets only this user in.
import { timingSafeEqual } from "node:crypto";
import { type ApiError, apiError } from "./errors.ts";

export function checkBrowserRequest(
	req: Request,
	port: number,
	options: BrowserRequestOptions = {},
): ApiError | undefined {
	const host = req.headers.get("host") ?? "";
	const allowedHosts = new Set([
		`127.0.0.1:${port}`,
		`localhost:${port}`,
		...(options.allowedHosts ?? []),
	]);
	if (!allowedHosts.has(host))
		return apiError(403, "forbidden_host", `host "${host}" is not allowed`);
	const origin = req.headers.get("origin");
	const allowedOrigins = new Set([
		`http://127.0.0.1:${port}`,
		`http://localhost:${port}`,
		...(options.allowedOrigins ?? []),
	]);
	if (origin && !allowedOrigins.has(origin))
		return apiError(
			403,
			"forbidden_origin",
			`origin "${origin}" is not allowed`,
		);
	const site = req.headers.get("sec-fetch-site");
	const navigation =
		req.method === "GET" &&
		req.headers.get("sec-fetch-mode") === "navigate" &&
		req.headers.get("sec-fetch-dest") === "document";
	if ((site === "same-site" || site === "cross-site") && !navigation)
		return apiError(
			403,
			"forbidden_fetch_site",
			`a ${site} ${req.method} request is not allowed`,
		);
	return undefined;
}

/**
 * Whether a request on the port comes from a window on this computer and from nowhere else: Host is this port on
 * 127.0.0.1 or localhost (not the public Origin's host), the peer is 127.0.0.1, no proxy header says it was forwarded
 * (`Forwarded`, `X-Forwarded-*`, Tailscale's) and an Origin, when there is one, is the page's own. Phone management and
 * 초안 삭제 (#2084) take only these; a phone, a tailnet client and a request that names the public Host are refused.
 */
export function isThisComputer(
	req: Request,
	port: number,
	peer: string | undefined,
	publicHost?: string,
): boolean {
	const host = req.headers.get("host");
	const localHost =
		host === `127.0.0.1:${port}` || host === `localhost:${port}`;
	const forwarded = Array.from(req.headers.keys()).some(
		(k) =>
			k === "forwarded" ||
			k.startsWith("x-forwarded-") ||
			k.startsWith("tailscale-"),
	);
	const origin = req.headers.get("origin");
	return (
		localHost &&
		peer === "127.0.0.1" &&
		!forwarded &&
		(!origin || origin === `http://${host}`) &&
		host !== publicHost
	);
}

/**
 * Whether a page a person looks at sent this request (#2656): a window on this computer (its session cookie) or the page
 * on the remote address. The CLI, the terminal chat and Pi's production tools come on the Unix socket, and a program on
 * the port sends the daemon token. It tells a person's open from the rest and grants nothing.
 */
export function fromPage(req: Request, local: boolean): boolean {
	return !local && !req.headers.get("authorization")?.startsWith("Bearer ");
}

export interface BrowserRequestOptions {
	readonly allowedHosts?: readonly string[];
	readonly allowedOrigins?: readonly string[];
}

// ---------- per-start token and window sessions ----------
//
// Any local process can reach 127.0.0.1, so the header checks above are not enough on their own: local HTTP
// requests must also carry a credential. A deliberately configured public Origin is the remote boundary. It is
// already restricted by the exact Host and Origin checks above, so that private tailnet URL can open without a
// per-window launch key or cookie; what it may ask is the remote list (remote-access.ts, #2093), checked by the daemon
// before any route, so a request with that Host reaches nothing outside that list. A request that Tailscale Serve
// vouches for as a user of the same tailnet (its `Tailscale-User-Login` header, from this computer's loopback only)
// may also use the tailnet rows of that file (#2135, #2520): a tailnet user can send Pi messages, start a new video,
// spend model calls, approve a paid generation and read the 지표, which the list without that header cannot. Those rows
// also need the device behind the request to have the Mac's own tailnet login and the Mac's AI switch on
// (tailnet-devices.ts, #2155).
//   - Token: drawn at every start, written only to `<data>/daemon.json` (mode 0600 in a 0700 folder), so only
//     this user can read it. Accepted only as `Authorization: Bearer <token>`, never as a cookie.
//   - Window session: a local browser window opens the launch URL `/launch?key=<launch key>`. The launch key is drawn at
//     every start (32 random bytes, apart from the token), kept only in daemon memory and handed out only on the
//     socket (`GET /api/launch-url`, CLI `web-url`). It stays valid while the daemon runs, so the same address
//     opens any number of windows, refreshes and bookmarks (#1611); it dies with the daemon and the next start
//     draws another. The token never appears in a URL, so browser history and logs never hold it. A valid launch
//     mints a fresh random session id, kept only in daemon memory, sets it as the cookie `fishcut_session_<port>`
//     (HttpOnly, SameSite=Strict, Path=/) and redirects to `/`. The session id is accepted only as that cookie,
//     never as Bearer. Cookies are not port-scoped, so another service on 127.0.0.1 may see the cookie; it never
//     sees the token, and the session id is useless as a Bearer token. Every launch makes another session; all of
//     them die with the daemon. Accepted risk: whoever gets the launch address on this machine (browser history, a
//     log, a process that read it) can open a window until the daemon stops. Remote mode uses the configured public
//     Origin directly and does not mint a browser session; its requests take only the remote list.
//   - What a replayed cookie must not do: whoever holds the cookie can send any request a window could, from any
//     client, with this port's Host and Origin, so the checks above do not tell it from the window. Actions that bind
//     or remove credentials therefore need more than the cookie (publishing.ts, #947 row 58): a publishing connection
//     completes only with the sign-in's state, which the daemon hands to the default browser and never to the port,
//     and disconnecting a channel, setting app clients, saving or removing an API key (key-routes.ts) and the other
//     keychain or file routes answer on the socket only (`socket_only`).
//     Pi providers follow the same rule (#2464, which replaced the window exception of #2378): registering or removing one
//     (`POST`, `DELETE /api/agent/providers`) answers on the socket only (`socket_only`), since re-pointing a provider's
//     `base_url` makes Pi send a stored key, a `headers` secret or an environment key to the new address. The settings
//     screen of the app asks main, which runs the bundled CLI; `GET /api/agent/providers` (no credentials) answers the
//     socket and this computer's window (`isThisComputer`) and nothing else (`remote_route_forbidden`). Connecting this
//     computer's Claude Code (#2826) is one of those registrations: from then on a conversation may start that program.
//     `GET /api/agent/claude-code`, which says how ready it is and names its plan, has the callers of the list.
//     An account sign-in for a model (`/api/agent/sign-in`, #2590) takes the same two callers and the publishing rule: a
//     window may start and cancel one, and the address with its state, or the code a service gives instead (#2794), goes
//     to the default browser, never to the port.

export function newToken(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Buffer.from(bytes).toString("hex");
}

function same(given: string, expected: string): boolean {
	const a = Buffer.from(given);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

function readCookie(req: Request, name: string): string | undefined {
	const header = req.headers.get("cookie");
	if (!header) return undefined;
	for (const part of header.split(";")) {
		const [key, ...rest] = part.trim().split("=");
		if (key === name) return rest.join("=");
	}
	return undefined;
}

export class PortAuth {
	readonly #sessions = new Set<string>();
	/** This start's launch key, the same for every window (hand it out only on the socket). */
	readonly launchKey = newToken();

	constructor(
		readonly token: string,
		private readonly port: () => number,
		private readonly publicOrigin?: string,
	) {}

	get cookieName(): string {
		return `fishcut_session_${this.port()}`;
	}

	/** Number of window sessions minted since start. */
	get sessions(): number {
		return this.#sessions.size;
	}

	check(req: Request): ApiError | undefined {
		if (this.publicRequest(req)) return undefined;
		const auth = req.headers.get("authorization");
		const bearer = auth?.startsWith("Bearer ")
			? auth.slice(7).trim()
			: undefined;
		if (bearer !== undefined) {
			if (same(bearer, this.token)) return undefined;
			return this.#denied("token_invalid");
		}
		const session = readCookie(req, this.cookieName);
		if (session !== undefined) {
			for (const known of this.#sessions)
				if (same(session, known)) return undefined;
			return this.#denied("session_invalid");
		}
		return this.#denied("token_required");
	}

	private publicRequest(req: Request): boolean {
		if (!this.publicOrigin) return false;
		const publicUrl = new URL(this.publicOrigin);
		if (req.headers.get("host") !== publicUrl.host) return false;
		const origin = req.headers.get("origin");
		return origin === null || origin === publicUrl.origin;
	}

	/**
	 * `GET /launch?key=...`: the right launch key gets a new window session as a cookie and a redirect to the app,
	 * as often as it is opened. Any other request to /launch is 401 `launch_invalid`. undefined = not a /launch
	 * request.
	 */
	launch(req: Request): Response | undefined {
		const url = new URL(req.url);
		if (url.pathname !== "/launch") return undefined;
		const given = url.searchParams.get("key") ?? "";
		if (req.method !== "GET" || !same(given, this.launchKey))
			return Response.json(
				{
					ok: false,
					error: apiError(
						401,
						"launch_invalid",
						"this launch address is not this daemon's (the daemon restarted? get the current one with web-url)",
						{ next: ["web-url"] },
					).body,
				},
				{ status: 401, headers: { "cache-control": "no-store" } },
			);
		const session = newToken();
		this.#sessions.add(session);
		return new Response(null, {
			status: 303,
			headers: {
				location: "/",
				"set-cookie": `${this.cookieName}=${session}; HttpOnly; SameSite=Strict; Path=/`,
				"cache-control": "no-store",
				"referrer-policy": "no-referrer",
			},
		});
	}

	#denied(
		code: "token_required" | "token_invalid" | "session_invalid",
	): ApiError {
		const message = {
			token_required:
				"this port needs the daemon token (Authorization: Bearer) or a window session (open the launch URL)",
			token_invalid:
				"the daemon token does not match (the daemon restarted? read daemon.json again)",
			session_invalid:
				"this window session is unknown (the daemon restarted? open the launch URL again)",
		}[code];
		return apiError(401, code, message, { next: ["web-url"] });
	}
}
