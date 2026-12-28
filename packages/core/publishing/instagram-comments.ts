// Instagram comment text (#1771): `GET /{ig-media-id}/comments`, which needs `instagram_manage_comments`. The Meta login
// configuration (a dashboard setting a person changes; this code cannot) must carry that permission before any login asks for
// it. It is NOT in `oauth.json`'s required `metaPermissions` (the relay refuses a login that lacks a required one), so a
// connection made without it gets `scope_missing` here and the rest of the sync is unaffected.
// Other people's words: the caller keeps them in the channel's insights file only (channel-detail.ts) and never logs them.
// The author's name is not asked for and not kept (comment authors are third parties).
// Request shape from https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media/comments
// and .../reference/ig-comment (2026-11); the tests run against the fake server.
import type { DetailComment } from "./channel-detail.ts";
import {
	type Endpoints,
	endpoints,
	type Fetcher,
	guardedFetch,
} from "./endpoints.ts";
import { factsText } from "./failure.ts";
import {
	listOf,
	readAnswer,
	sentValues,
	serviceFacts,
	totalOf,
	unanswered,
	withQuery,
} from "./http.ts";
import {
	BUSINESS_DISCOVERY_RATE,
	COMMENT_MAX_CHARS,
	INSTAGRAM_ID,
	type InstagramRequest,
	isPermissionCode,
} from "./instagram-graph.ts";
import type { InstagramCommentAction } from "./instagram-options.ts";
import oauth from "./oauth.json" with { type: "json" };
import { PublishError } from "./types.ts";
import type { ClientOptions } from "./youtube.ts";

/** The permission the comments edge needs; the second of `oauth.json`'s optional Meta permissions. */
export const INSTAGRAM_COMMENTS_PERMISSION = "instagram_manage_comments";
/** Every optional Meta permission the login configuration has to carry for its read to work (`oauth.json`); none is required to connect. */
export const INSTAGRAM_OPTIONAL_PERMISSIONS: readonly string[] =
	oauth.metaOptionalPermissions;
/**
 * Comments kept per post: the edge gives at most 50 per query, newest first, and its documentation lists no paging for it,
 * so a sync reads the first answer only.
 */
export const INSTAGRAM_COMMENTS_PAGE = 50;
/** The longest comment kept: Instagram's own limit is 2,200 characters. */
export { COMMENT_MAX_CHARS } from "./instagram-graph.ts";

const FIELDS = "id,text,timestamp,like_count,hidden";
/** What is asked again when Graph does not know one of the fields above (code 100). */
const FIELDS_PLAIN = "id,text,timestamp";

const objectId = (value: unknown) =>
	value && typeof value === "object" && "id" in value ? value.id : undefined;

const refused = (message: string) => new PublishError("refused", message);

/** An explicit channel selection must match the owner, even when the token grants access to several accounts. */
export async function verifyInstagramMediaOwner(
	request: InstagramRequest,
	owner: string,
	mediaId: string,
) {
	if (
		typeof mediaId !== "string" ||
		!INSTAGRAM_ID.test(mediaId) ||
		!INSTAGRAM_ID.test(owner)
	)
		throw new PublishError(
			"bad_params",
			"Instagram comments need a media ID and connected account",
		);
	const media = await request(mediaId, { fields: "id,owner" });
	if (media.id !== mediaId || objectId(media.owner) !== owner)
		throw refused(
			"This media could not be verified as belonging to the selected Instagram channel",
		);
}

/** A failed lookup can mean loss of permission. Verify removal by comparing complete,
 * successful comments-edge reads without following returned URLs. */
async function containsComment(
	request: InstagramRequest,
	mediaId: string,
	commentId: string,
) {
	const page = await request(`${mediaId}/comments`, {
		fields: "id",
		limit: String(INSTAGRAM_COMMENTS_PAGE),
	});
	const paging = page.paging;
	if (
		!Array.isArray(page.data) ||
		page.data.length >= INSTAGRAM_COMMENTS_PAGE ||
		(paging != null && (typeof paging !== "object" || "next" in paging)) ||
		page.data.some((c) => {
			const id = objectId(c);
			return typeof id !== "string" || !INSTAGRAM_ID.test(id);
		})
	)
		throw refused(
			"Instagram could not provide the complete comment list to verify removal",
		);
	return page.data.some((c) => objectId(c) === commentId);
}

/** `cause` is what stopped the confirmation; its numbers stay on the error. */
export const uncertainInstagramComment = (cause?: unknown) => {
	const failure = cause instanceof PublishError ? cause.failure : undefined;
	const numbers = factsText(failure?.service);
	return new PublishError(
		"comment_uncertain",
		`Instagram did not confirm the comment change${numbers ? ` (${numbers})` : ""}. Check the post before trying again.`,
		true,
		{
			...failure,
			why: failure?.why ?? "unconfirmed",
			step: "change",
			published: "unknown",
		},
	);
};

/** POST a reply, update visibility or DELETE one verified comment. Every write has at most
 * one attempt and a separate readback. A lost confirmation must never trigger a retry. */
export async function manageInstagramComment(
	request: InstagramRequest,
	owner: string,
	params: InstagramCommentAction,
) {
	const { media_id: mediaId, comment_id: commentId, action, message } = params;
	await verifyInstagramMediaOwner(request, owner, mediaId);
	const read = (id: string) =>
		request(id, { fields: "id,media,hidden,parent_id,text" });
	const before = await read(commentId);
	if (before.id !== commentId || objectId(before.media) !== mediaId)
		throw refused(
			"This comment could not be verified on the selected Instagram post",
		);

	if (
		action === "delete" &&
		!(await containsComment(request, mediaId, commentId))
	)
		throw refused(
			"This comment was absent from the Instagram post's comment list",
		);
	const hide = action === "hide";
	if ((action === "hide" || action === "unhide") && before.hidden === hide)
		return { id: commentId, action, verified: true as const };
	const response =
		action === "reply"
			? await request(
					`${commentId}/replies`,
					{ message: message ?? "" },
					"POST",
				)
			: action === "delete"
				? await request(commentId, {}, "DELETE")
				: await request(commentId, { hide: String(hide) }, "POST");

	const uncertain = uncertainInstagramComment();
	try {
		if (action === "reply") {
			const id = response.id;
			if (typeof id !== "string" || !INSTAGRAM_ID.test(id) || id === commentId)
				throw uncertain;
			const reply = await read(id);
			if (
				reply.id !== id ||
				reply.parent_id !== commentId ||
				reply.text !== message ||
				objectId(reply.media) !== mediaId
			)
				throw uncertain;
			return { id, action, verified: true as const };
		}
		if (response.success !== true) throw uncertain;
		if (action === "delete") {
			if (await containsComment(request, mediaId, commentId)) throw uncertain;
		} else {
			const after = await read(commentId);
			if (
				after.id !== commentId ||
				objectId(after.media) !== mediaId ||
				after.hidden !== hide
			)
				throw uncertain;
		}
		return { id: commentId, action, verified: true as const };
	} catch (error) {
		throw error === uncertain ? uncertain : uncertainInstagramComment(error);
	}
}

export class InstagramComments {
	readonly #fetch: Fetcher;
	readonly ep: Endpoints;
	/** Graph did not know a field once, and the plain request worked: the next posts start with it. */
	#plain = false;
	#sent = 0;
	constructor(options: ClientOptions = {}) {
		const env = options.env ?? process.env;
		this.#fetch = guardedFetch(options.fetch, env);
		this.ep = endpoints("instagram", env);
	}

	/** Requests this client has sent (a sync builds one client and counts them against its budget). */
	get requests(): number {
		return this.#sent;
	}

	/** One request: the Graph answer's JSON, or the Graph code of its refusal (`undefined` for silence). */
	async #page(
		pageToken: string,
		mediaId: string,
		fields: string,
	): Promise<
		| { body: Record<string, unknown> }
		| {
				code: number | undefined;
				status?: number;
				failure?: PublishError["failure"];
		  }
	> {
		const url = withQuery(`${this.ep.api}/${mediaId}/comments`, { fields });
		const init = { headers: { Authorization: `Bearer ${pageToken}` } };
		let response: Response;
		this.#sent++;
		try {
			response = await this.#fetch(url, init);
		} catch (error) {
			if (error instanceof PublishError) throw error;
			return {
				code: undefined,
				failure: unanswered("network", "", "Instagram", error).failure,
			};
		}
		const { body, unreadable } = await readAnswer(response);
		const said = body.error as
			| {
					code?: unknown;
					error_subcode?: unknown;
					fbtrace_id?: unknown;
					message?: unknown;
					error_user_msg?: unknown;
			  }
			| undefined;
		const service = serviceFacts(
			"Instagram",
			response,
			{
				code: said?.code,
				subcode: said?.error_subcode,
				traceId: said?.fbtrace_id,
				sentence: said?.error_user_msg || said?.message,
			},
			sentValues(url, init),
		);
		if (response.status === 401)
			return { code: 190, status: 401, failure: { why: "refused", service } };
		if (!response.ok || unreadable || "error" in body) {
			const code = said?.code;
			// 0: Graph named no code; the HTTP status is then all there is to tell a limit or a failure from a refusal
			return {
				code: typeof code === "number" ? code : 0,
				status: response.status,
				failure: {
					...(typeof code === "number"
						? {}
						: {
								why: response.status >= 500 ? "service_failed" : "unreadable",
							}),
					service,
				},
			};
		}
		return { body };
	}

	/**
	 * The newest comments of one post (one request, plus one more when Graph does not know a field). A refusal becomes one
	 * of our codes, never the service's words: `scope_missing` (the connection lacks `instagram_manage_comments`: Graph
	 * code 10 or 200 to 299), `rate_limited` (4, 17, 32, 341, 613, 80002, or HTTP 429 with no Graph code), `service_error`
	 * (Graph code 1 or 2, or HTTP 5xx with no Graph code: the service failed, which passes), `token_rejected` (190),
	 * `network`, `refused` (any other, with the number). A post whose comments Graph will not list (a live video) is
	 * `refused` too. `rate_limited` and `service_error` are the ones that end the asking and that the next sync tries again.
	 */
	async list(
		account: { pageToken: string },
		mediaId: string,
		/** `budget`: the most requests this client may send in all; the second try for a field Graph does not know needs room for it. */
		options: { budget?: number } = {},
	): Promise<DetailComment[]> {
		if (!INSTAGRAM_ID.test(mediaId))
			throw new PublishError(
				"bad_params",
				"Instagram comments: not a media id",
			);
		let answer = await this.#page(
			account.pageToken,
			mediaId,
			this.#plain ? FIELDS_PLAIN : FIELDS,
		);
		if (
			!this.#plain &&
			"code" in answer &&
			answer.code === 100 &&
			this.#sent < (options.budget ?? Number.POSITIVE_INFINITY)
		) {
			answer = await this.#page(account.pageToken, mediaId, FIELDS_PLAIN);
			if ("body" in answer) this.#plain = true;
		}
		if ("code" in answer) {
			const { code: g, status = 0, failure } = answer;
			const failed = (code: string, why: string) =>
				new PublishError(code, `Instagram comments: ${why}`, false, failure);
			if (g === undefined)
				throw failed(
					"network",
					`the service did not answer (${failure?.service?.network ?? "unknown"})`,
				);
			if (g === 190)
				throw failed(
					"token_rejected",
					"the service refused the connection; connect Instagram again",
				);
			if (isPermissionCode(g))
				throw failed(
					"scope_missing",
					`this connection lacks the ${INSTAGRAM_COMMENTS_PERMISSION} permission; add it to the sign-in configuration and connect Instagram again`,
				);
			if (BUSINESS_DISCOVERY_RATE.has(g) || (g === 0 && status === 429))
				throw failed("rate_limited", "Instagram asked to slow down; try later");
			if (g === 1 || g === 2 || (g === 0 && status >= 500))
				throw failed("service_error", "Instagram failed to answer; try later");
			throw failed(
				"refused",
				g === 0
					? `Instagram answered without an error number (HTTP ${status})`
					: `Instagram refused the request (Graph code ${g})`,
			);
		}
		const out: DetailComment[] = [];
		for (const raw of listOf(answer.body.data)) {
			const c = raw as Record<string, unknown>;
			const time = Date.parse(String(c.timestamp ?? ""));
			if (typeof c.id !== "string" || typeof c.text !== "string") continue;
			if (!Number.isFinite(time)) continue;
			out.push({
				id: c.id,
				text: c.text.slice(0, COMMENT_MAX_CHARS),
				timestamp: new Date(time).toISOString(),
				likeCount: totalOf(c.like_count) ?? 0,
				hidden: c.hidden === true,
			});
			if (out.length >= INSTAGRAM_COMMENTS_PAGE) break;
		}
		return out;
	}
}
