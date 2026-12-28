// Google Drive (#1591): where a render goes so Instagram can fetch it from a public address (`video_url`) and so the
// published file is kept as a backup. Drive is a storage connection, not a publishing channel: it has no `Platform`, no
// channel and no record of its own; it is one connection per machine (vault.ts DRIVE_ACCOUNT, state.json `drive`).
// Sign-in is Google's Desktop OAuth with the same app client YouTube uses (apps.ts) and the narrow scope `drive.file`
// (only files Fishcut made); see google-oauth.ts. Request shapes from https://developers.google.com/drive/api/guides/manage-uploads
// and .../manage-sharing (2026-11); the tests run against the fake server; a real upload waits for the person's request.
import {
	type DriveEndpoints,
	driveEndpoints,
	type Fetcher,
	guardedFetch,
} from "./endpoints.ts";
import { factsText } from "./failure.ts";
import { googleFacts, googleMeaning, refusalReasons } from "./google-errors.ts";
import { type GoogleApp, GoogleOAuth } from "./google-oauth.ts";
import {
	answered,
	listOf,
	readJson,
	refusal,
	statusError,
	unanswered,
	wordOf,
} from "./http.ts";
import { type Payload, PublishError } from "./types.ts";
import type { ClientOptions } from "./youtube.ts";

/** Only files Fishcut made: a non-sensitive scope, and the reason the 게시 폴더 is found again by name and by hash. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** The folder a render is put in; made when it is not there. */
export const DRIVE_FOLDER_NAME = "Fishcut 게시";
const FOLDER_MIME = "application/vnd.google-apps.folder";
/** A multiple of 256 KiB, as Drive's resumable upload asks. */
const CHUNK = 8 * 1024 * 1024;
const NOT_SENT = "; nothing was sent to the channel";
const FILE_ID = /^[A-Za-z0-9_-]{10,128}$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** What Drive did wrong, before anything went to the channel. */
const failed = (
	doing: string,
	why: string,
	failure?: PublishError["failure"],
) =>
	new PublishError(
		"drive_failed",
		`${doing}: ${why}${NOT_SENT}`,
		false,
		failure,
	);
const bearer = (accessToken: string) => ({
	Authorization: `Bearer ${accessToken}`,
});

export class Drive {
	readonly #fetch: Fetcher;
	readonly ep: DriveEndpoints;
	readonly oauth: GoogleOAuth;
	constructor(app: GoogleApp, options: ClientOptions = {}) {
		const env = options.env ?? process.env;
		this.#fetch = guardedFetch(options.fetch, env);
		this.ep = driveEndpoints(env);
		this.oauth = new GoogleOAuth(
			app,
			this.ep,
			this.#fetch,
			options.now ?? Date.now,
			"Google Drive",
			DRIVE_SCOPE,
		);
	}

	/**
	 * The code's answer, after checking that `drive.file` was granted: Google's consent screen lets the person untick a
	 * scope, and a token without it would only fail later, at upload.
	 */
	async exchangeCode(options: {
		code: string;
		verifier: string;
		redirectUri: string;
	}) {
		const t = await this.oauth.exchangeCode(options);
		if (t.scopes && !t.scopes.includes(DRIVE_SCOPE))
			throw new PublishError(
				"scope_missing",
				"Google Drive sign-in: access to Drive files was not granted; connect again and leave it ticked",
			);
		return t;
	}

	/** A Drive call's JSON; a failure is a PublishError with fixed words (never the service's, never a token). */
	async #call(
		url: string,
		init: RequestInit,
		doing: string,
	): Promise<Record<string, unknown>> {
		return readJson(await this.#send(url, init, doing));
	}

	/** An answer that is no refusal. */
	async #send(url: string, init: RequestInit, doing: string) {
		const response = await answered(
			() => this.#fetch(url, init),
			(error) =>
				unanswered("drive_failed", doing, "Google Drive", error, NOT_SENT),
		);
		if (response.ok) return response;
		throw await this.#failure(response, doing, url, init);
	}

	async #failure(
		response: Response,
		doing: string,
		url: string,
		init: RequestInit,
	): Promise<PublishError> {
		const json = await readJson(response);
		const body = JSON.stringify(json);
		const service = googleFacts("Google Drive", response, json, url, init);
		const meaning = googleMeaning(service.reason);
		if (response.status === 403 || response.status === 429) {
			if (/accessNotConfigured|has not been used|SERVICE_DISABLED/i.test(body))
				return new PublishError(
					"drive_api_disabled",
					`${doing}: the Google Drive API is switched off in the app client's Google Cloud project; turn it on there`,
					false,
					{ service },
				);
			if (/storageQuotaExceeded/i.test(body))
				return refusal("drive_full", doing, service, meaning, NOT_SENT);
			if (/rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(body))
				return new PublishError(
					"rate_limited",
					`${doing}: Google Drive asked to wait (${factsText(service)}); try later`,
					false,
					{ service },
				);
			// a refusal Google explains is not a broken connection: connecting again would not change it
			if (meaning && !refusalReasons(json).includes("insufficientPermissions"))
				return refusal("refused", doing, service, meaning, NOT_SENT);
		}
		const e = statusError(response.status, doing, service);
		return e.code === "token_rejected"
			? new PublishError(
					"token_rejected",
					`${doing}: Google Drive refused the connection (${factsText(service)}); connect Drive again (\`publish connect drive\`)`,
					false,
					e.failure,
				)
			: e;
	}

	/** The Google account the token belongs to, to show which Drive this is. */
	async identity(
		accessToken: string,
	): Promise<{ email: string; name: string }> {
		const answer = await this.#call(
			`${this.ep.api}/about?fields=user(emailAddress,displayName)`,
			{ headers: bearer(accessToken) },
			"Google Drive account lookup",
		);
		const user = answer.user as
			| { emailAddress?: unknown; displayName?: unknown }
			| undefined;
		return {
			email: String(user?.emailAddress ?? ""),
			name: String(user?.displayName ?? ""),
		};
	}

	/** The 게시 폴더's id: the oldest folder of that name Fishcut made, or a new one. */
	async ensureFolder(
		accessToken: string,
		name: string = DRIVE_FOLDER_NAME,
	): Promise<string> {
		const auth = bearer(accessToken);
		const q = `mimeType='${FOLDER_MIME}' and name='${name.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}' and trashed=false`;
		const found = await this.#call(
			`${this.ep.api}/files?${new URLSearchParams({ q, fields: "files(id)", orderBy: "createdTime", pageSize: "10" })}`,
			{ headers: auth },
			"Google Drive folder lookup",
		);
		const first = wordOf(listOf(found.files)[0]?.id, FILE_ID);
		if (first) return first;
		const doing = "Google Drive folder creation";
		const made = await this.#call(
			`${this.ep.api}/files?fields=id`,
			{
				method: "POST",
				headers: { ...auth, "Content-Type": "application/json" },
				body: JSON.stringify({ name, mimeType: FOLDER_MIME }),
			},
			doing,
		);
		const id = wordOf(made.id, FILE_ID);
		if (!id) throw failed(doing, "no folder came back");
		return id;
	}

	/** The Fishcut property finds candidates. Drive's current content checksum and size identify a reusable copy. */
	async findBySha256(
		accessToken: string,
		folderId: string,
		sha256: string,
		bytes: number,
	): Promise<string | undefined> {
		if (!SHA256.test(sha256) || !FILE_ID.test(folderId)) return undefined;
		const q = `appProperties has { key='sha256' and value='${sha256}' } and '${folderId}' in parents and trashed=false`;
		const query = new URLSearchParams({
			q,
			fields: "nextPageToken,files(id,size,sha256Checksum)",
			pageSize: "10",
		});
		const doing = "Google Drive file lookup";
		const seen = new Set<string>();
		for (;;) {
			const found = await this.#call(
				`${this.ep.api}/files?${query}`,
				{ headers: bearer(accessToken) },
				doing,
			);
			for (const f of listOf(found.files))
				if (
					typeof f?.id === "string" &&
					FILE_ID.test(f.id) &&
					Number(f.size) === bytes &&
					typeof f.sha256Checksum === "string" &&
					f.sha256Checksum.toLowerCase() === sha256
				)
					return f.id;
			const token = found.nextPageToken;
			if (token === undefined || token === null || token === "")
				return undefined;
			if (typeof token !== "string" || seen.has(token))
				throw failed(doing, "invalid or repeated page token");
			seen.add(token);
			query.set("pageToken", token);
		}
	}

	/**
	 * Puts the file in the folder (resumable, in chunks). Every failure here is `drive_failed` and means nothing reached
	 * the channel: a half-sent Drive upload leaves no file (Drive keeps the file only when the last chunk lands).
	 */
	async upload(
		accessToken: string,
		options: { folderId: string; name: string; sha256: string },
		data: Payload,
		onProgress: (bytes: number) => void,
	): Promise<string> {
		const auth = bearer(accessToken);
		const doing = "Google Drive upload";
		const address = `${this.ep.upload}?uploadType=resumable&fields=id`;
		const opening = {
			method: "POST",
			headers: {
				...auth,
				"Content-Type": "application/json; charset=UTF-8",
				"X-Upload-Content-Type": "video/mp4",
				"X-Upload-Content-Length": String(data.size),
			},
			body: JSON.stringify({
				name: options.name,
				parents: [options.folderId],
				mimeType: "video/mp4",
				appProperties: { sha256: options.sha256 },
			}),
		};
		const start = await this.#send(address, opening, doing);
		let session: URL;
		try {
			session = new URL(start.headers.get("location") ?? "");
		} catch {
			// the address itself is not shown: it names the upload session
			throw failed(doing, "no upload address came back");
		}
		if (
			(session.protocol !== "https:" && !this.ep.fake) ||
			!this.ep.uploadHost(session.host)
		)
			throw failed(doing, "the upload address was not Google's");
		// the last break's own cause, for the case that asking where Drive is does not help
		const broke = (error: unknown) =>
			error instanceof PublishError
				? error
				: unanswered(
						"drive_failed",
						doing,
						"Google Drive",
						error,
						`${NOT_SENT} (try again)`,
					);
		const stuck = (what: string) =>
			new PublishError(
				"drive_failed",
				`${doing}: Google Drive ${what}${NOT_SENT} (try again)`,
				false,
				{
					why: "unreadable",
					retry: "now",
					service: { name: "Google Drive", httpStatus: 308 },
				},
			);
		let offset = 0;
		let strikes = 0;
		while (offset < data.size) {
			const end = Math.min(offset + CHUNK, data.size);
			let result: Response;
			try {
				result = await this.#fetch(session.href, {
					method: "PUT",
					headers: {
						...auth,
						"Content-Type": "video/mp4",
						"Content-Range": `bytes ${offset}-${end - 1}/${data.size}`,
					},
					body: new Uint8Array(await data.read(offset, end - offset)),
				});
			} catch (error) {
				// the chunk may or may not have arrived: ask where Drive is, twice at most
				if (++strikes > 2) throw broke(error);
				try {
					result = await this.#fetch(session.href, {
						method: "PUT",
						headers: { ...auth, "Content-Range": `bytes */${data.size}` },
					});
				} catch (again) {
					throw broke(again);
				}
			}
			if (result.status === 308) {
				const range = /^bytes=0-(\d+)$/.exec(result.headers.get("range") ?? "");
				const next = range ? Number(range[1]) + 1 : 0;
				if (!Number.isSafeInteger(next) || next > end || next < offset)
					throw stuck("named a position that cannot be");
				if (next === offset && ++strikes > 2)
					throw stuck("stopped taking the file");
				if (next > offset) strikes = 0;
				offset = next;
				onProgress(offset);
				continue;
			}
			if (result.ok) {
				const id = wordOf((await readJson(result)).id, FILE_ID);
				if (!id) throw failed(doing, "Google Drive did not name the file");
				onProgress(data.size);
				return id;
			}
			throw await this.#failure(result, doing, session.href, { headers: auth });
		}
		throw stuck("took the whole file without naming it");
	}

	/**
	 * Makes the file readable by "anyone with the link" (reader, not discoverable). Instagram's servers fetch the
	 * `video_url` without a Google sign-in, so this must be in place before the container is made; it is set again for a
	 * file found by its hash, because the person may have turned the sharing off since.
	 */
	async shareAnyone(accessToken: string, fileId: string): Promise<void> {
		if (!FILE_ID.test(fileId))
			throw new PublishError("drive_failed", "bad Google Drive file id");
		await this.#call(
			`${this.ep.api}/files/${fileId}/permissions?fields=id`,
			{
				method: "POST",
				headers: {
					...bearer(accessToken),
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					role: "reader",
					type: "anyone",
					allowFileDiscovery: false,
				}),
			},
			"Google Drive sharing",
		);
	}

	/** The direct download address of a shared file (see `DriveEndpoints.download`). */
	directUrl(fileId: string): string {
		return `${this.ep.download}?${new URLSearchParams({ id: fileId, export: "download", confirm: "t" })}`;
	}
}
