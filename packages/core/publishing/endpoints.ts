// Where each service's calls go, and the one guarded way to send them. A test points a platform at a fake server on
// this machine with `FISHCUT_API_BASE_<PLATFORM>` (YOUTUBE, INSTAGRAM, TIKTOK; the same name rule as the API providers),
// and `FISHCUT_API_FAKE_ONLY=1` makes every call to any other address fail before it is sent.

import { apiBaseEnv, FAKE_ONLY_ENV, isLocalAddress } from "../providers/api.ts";
import oauth from "./oauth.json" with { type: "json" };
import { type Platform, PublishError } from "./types.ts";

export const GRAPH_VERSION = oauth.metaGraphVersion;

export interface Endpoints {
	/** Where the person goes to say yes (opened in a browser; never called by Fishcut). */
	readonly authorize: string;
	/** OAuth token exchange and refresh (YouTube, TikTok). */
	readonly token: string;
	readonly revoke: string;
	/** The service's API root. */
	readonly api: string;
	/** Where a file is sent (YouTube's upload root, Instagram's rupload). */
	readonly upload: string;
	/** YouTube Analytics API root (retention); empty for the other services. */
	readonly analytics: string;
	/** YouTube Reporting API root (impressions and click-through rate, #1771); empty for the other services. */
	readonly reporting: string;
	/** Hosts a Reporting report's download address may point at (the bearer token goes there). */
	readonly reportingHost: (host: string) => boolean;
	/** True when these are the fake server's addresses: a returned upload address may be on the same origin. */
	readonly fake: boolean;
	/** Hosts an address the service returns (an upload session) may point at. */
	readonly uploadHost: (host: string) => boolean;
}

/** The parts only YouTube has. */
const NO_REPORTS = {
	analytics: "",
	reporting: "",
	reportingHost: () => false,
};
const GOOGLE_SIGN_IN = {
	authorize: "https://accounts.google.com/o/oauth2/v2/auth",
	token: "https://oauth2.googleapis.com/token",
	revoke: "https://oauth2.googleapis.com/revoke",
};
const isHost =
	(...hosts: string[]) =>
	(host: string) =>
		hosts.includes(host);

/** The fake server a test gave for this service (`FISHCUT_API_BASE_<PLATFORM>`). */
function fakeServer(name: Platform | "drive", env: NodeJS.ProcessEnv) {
	const base = env[apiBaseEnv(name)]?.replace(/\/+$/, "");
	if (!base) return undefined;
	return { base, isSame: isHost(new URL(base).host) };
}

export function endpoints(
	platform: Platform,
	env: NodeJS.ProcessEnv = process.env,
): Endpoints {
	const server = fakeServer(platform, env);
	if (server) {
		const { base, isSame } = server;
		const fake = { fake: true, uploadHost: isSame };
		if (platform === "youtube")
			return {
				authorize: `${base}/auth`,
				token: `${base}/token`,
				revoke: `${base}/revoke`,
				api: `${base}/youtube/v3`,
				upload: `${base}/upload/youtube/v3/videos`,
				analytics: `${base}/analytics/v2`,
				reporting: `${base}/reporting/v1`,
				reportingHost: isSame,
				...fake,
			};
		if (platform === "instagram")
			return {
				authorize: `${base}/dialog/oauth`,
				token: `${base}/graph/oauth/access_token`,
				revoke: "",
				api: `${base}/graph`,
				upload: `${base}/rupload`,
				...NO_REPORTS,
				...fake,
			};
		return {
			authorize: `${base}/authorize/`,
			token: `${base}/v2/oauth/token/`,
			revoke: `${base}/v2/oauth/revoke/`,
			api: `${base}/v2`,
			upload: "",
			...NO_REPORTS,
			...fake,
		};
	}
	if (platform === "youtube")
		return {
			...GOOGLE_SIGN_IN,
			api: "https://www.googleapis.com/youtube/v3",
			upload: "https://www.googleapis.com/upload/youtube/v3/videos",
			analytics: "https://youtubeanalytics.googleapis.com/v2",
			reporting: "https://youtubereporting.googleapis.com/v1",
			reportingHost: isHost("youtubereporting.googleapis.com"),
			fake: false,
			uploadHost: isHost("www.googleapis.com", "upload.youtube.com"),
		};
	if (platform === "instagram")
		return {
			authorize: `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`,
			token: `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`,
			revoke: "",
			api: `https://graph.facebook.com/${GRAPH_VERSION}`,
			upload: `https://rupload.facebook.com/ig-api-upload/${GRAPH_VERSION}`,
			...NO_REPORTS,
			fake: false,
			uploadHost: (h) => h.endsWith(".facebook.com"),
		};
	return {
		authorize: "https://www.tiktok.com/v2/auth/authorize/",
		token: "https://open.tiktokapis.com/v2/oauth/token/",
		revoke: "https://open.tiktokapis.com/v2/oauth/revoke/",
		api: "https://open.tiktokapis.com/v2",
		upload: "",
		...NO_REPORTS,
		fake: false,
		uploadHost: (h) => h.endsWith(".tiktokapis.com"),
	};
}

/**
 * Google Drive's addresses (#1591). Drive is a storage connection, not a publishing platform (`Platform`), so it has its own
 * function. A test points it at the fake server with `FISHCUT_API_BASE_DRIVE`.
 */
export interface DriveEndpoints {
	readonly authorize: string;
	readonly token: string;
	readonly revoke: string;
	readonly api: string;
	/** Drive's resumable file upload. */
	readonly upload: string;
	/**
	 * The direct download address Instagram reads a `video_url` from. Measured 2026-11-20 (#1591): with an "anyone with
	 * the link" reader permission this one answers `video/mp4` for a 117 MB file; `drive.google.com/uc?export=download`
	 * answers a virus-scan HTML page for it, so it is not used.
	 */
	readonly download: string;
	readonly fake: boolean;
	readonly uploadHost: (host: string) => boolean;
}

export function driveEndpoints(
	env: NodeJS.ProcessEnv = process.env,
): DriveEndpoints {
	const server = fakeServer("drive", env);
	if (server) {
		const { base, isSame } = server;
		return {
			authorize: `${base}/drive-auth`,
			token: `${base}/drive-token`,
			revoke: `${base}/drive-revoke`,
			api: `${base}/drive/v3`,
			upload: `${base}/upload/drive/v3/files`,
			download: `${base}/drive-download`,
			fake: true,
			uploadHost: isSame,
		};
	}
	return {
		...GOOGLE_SIGN_IN,
		api: "https://www.googleapis.com/drive/v3",
		upload: "https://www.googleapis.com/upload/drive/v3/files",
		download: "https://drive.usercontent.google.com/download",
		fake: false,
		uploadHost: isHost("www.googleapis.com"),
	};
}

export type Fetcher = typeof fetch;

export const PUBLISH_REQUEST_TIMEOUT_MS = 120_000;

/** `fetch` with a timeout, and the fake-only guard: under `FISHCUT_API_FAKE_ONLY=1` only this machine can be called. */
export function guardedFetch(
	request: Fetcher = fetch,
	env: NodeJS.ProcessEnv = process.env,
	timeoutMs = PUBLISH_REQUEST_TIMEOUT_MS,
): Fetcher {
	return ((input: string | URL | Request, init: RequestInit = {}) => {
		const url =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url;
		if (env[FAKE_ONLY_ENV] === "1" && !isLocalAddress(url))
			throw new PublishError(
				"real_call_blocked",
				"a real service address was refused: tests may call this machine only",
			);
		return request(input, {
			...init,
			signal: init.signal ?? AbortSignal.timeout(timeoutMs),
		});
	}) as Fetcher;
}
