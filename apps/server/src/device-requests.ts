// What a tailnet device the Mac allowed may ask of five general routes: in 레퍼런스 찾기 (#2717) one link as a candidate and
// the pictures of its cards (#2936), and for 가져가 분석 a new project by its name alone and the download of one public video;
// on its 지표 page (#2719) the sync of every channel. This Mac gives the same routes much more (a finder's records with their
// numbers and an agent's words; a wait for the pictures; the link of a 분석 프로젝트; every job, with its files, models and paid
// confirmations; one channel by its name), so a device's body is read here by what it may hold, and anything else in it
// refuses the whole request (remote-access.ts has the rows).
import { normalizeDiscoveryUrl } from "@fishcut/core/discovery";
import { badParams } from "./errors.ts";
import { remoteForbidden } from "./remote-access.ts";
import type { Body } from "./route-io.ts";

/** Is this an object that holds no other keys than these? */
function holdsOnly(value: unknown, keys: readonly string[]): value is Body {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		Object.keys(value).every((key) => keys.includes(key))
	);
}

/** `POST /api/discover/import` from a device: one link. What a candidate says of itself is read by this Mac, not given. */
export function deviceImport(body: unknown): void {
	if (!holdsOnly(body, ["url"]))
		throw remoteForbidden("adding a candidate with more than its link");
}

/**
 * `POST /api/discover/thumbnails` from a device: which cards. The answer is at once, and a card that is still queued is
 * asked about again: a phone that slept would not hear an answer the daemon held for minutes.
 */
export function deviceThumbnails(body: unknown): void {
	if (!holdsOnly(body, ["ids"]))
		throw remoteForbidden("asking for card pictures with more than their ids");
}

/**
 * `POST /api/projects` from a device: the name, or none for the daemon's own (the same rule as Pi's `project_create`), and
 * what the device calls this request (`createProject`).
 */
export function deviceProject(body: Body): {
	name: string | undefined;
	request: string | undefined;
} {
	if (!holdsOnly(body, ["name", "request_id"]))
		throw remoteForbidden("making a project with more than a name");
	const { name, request_id } = body;
	const text = typeof name === "string" ? name.trim() : "";
	if (name !== undefined && !/^[^/\\]{1,128}$/.test(text))
		throw badParams('"name" must be 1 to 128 characters without / or \\');
	const request = typeof request_id === "string" ? request_id : "";
	if (request_id !== undefined && !/^[\w-]{8,64}$/.test(request))
		throw badParams('"request_id" must be 8 to 64 letters, digits, _ or -');
	return { name: text || undefined, request: request || undefined };
}

/** The one job a device may start. */
export const DEVICE_JOB = "reference.download";

/**
 * `POST /api/projects/:id/jobs` from a device: the canonical link of the video to download. It is checked as the built-in
 * Pi's download is (a video page of YouTube, Instagram or TikTok, pi-production-cli.ts), not as this Mac's own window,
 * which may name any public page and the provider that downloads it.
 */
export function deviceDownloadLink(body: Body): string {
	if (
		!holdsOnly(body, ["type", "params"]) ||
		body.type !== DEVICE_JOB ||
		!holdsOnly(body.params, ["url"])
	)
		throw remoteForbidden("a job other than the download of a reference");
	try {
		return normalizeDiscoveryUrl(body.params.url).url;
	} catch (error) {
		throw badParams(`params.url: ${(error as Error).message}`);
	}
}

/** `POST /api/publishing/sync` from a device: every connected channel, as the one button of its page asks. */
export function deviceSync(body: Body): Body {
	if (!holdsOnly(body, [])) throw remoteForbidden("the sync of one channel");
	return body;
}
