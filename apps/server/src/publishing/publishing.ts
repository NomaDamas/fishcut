// Publishing in the daemon (glossary 게시, #947): the routes for the connection flows and the state, and the two job types
// `publish.review` and `publish.upload`. The daemon holds one Publisher (packages/core/publishing) for the state; the jobs run
// in a worker (publishing-work.ts) which builds its own, reads the token from the keychain there and sends the file. No token
// is in a route answer, a job param, a job result, a job note or the data folder: the state files hold channels, saved words
// and records, and apps.json holds ids. Secrets are the keychain's (the API keys' store).
//
//   GET  /api/publishing                         channels, apps (names and presence), records
//   POST /api/publishing/apps/:platform          {settings}  the own app's ids (never a secret)
//   DELETE /api/publishing/apps/:platform        forgets the own app's ids: new connections take the built-in app client
//   POST /api/publishing/apps/youtube/import     {path}      a Google client JSON: id to apps.json, secret to the keychain
//   POST /api/publishing/connect                 {platform, name?, direct_post?, revenue?}  -> a connection (socket: with the address
//                                                to open; port: the daemon opens the address in the browser itself).
//                                                platform "drive" connects Google Drive (a storage connection, not a channel, #1591)
//   GET  /api/publishing/connections/:id         status: waiting | choose | connected | failed
//   POST /api/publishing/connections/:id/complete {pasted?, ig_user_id?}  Instagram: your own app's pasted sign-in address,
//                                                or the pick of an account (the built-in app's sign-in came back by itself)
//   POST /api/publishing/channels/:ref/disconnect   the answer's `preserved` says what is kept and until when (glossary 보존, #1769)
//   POST /api/publishing/channels/:ref/profile     asks the service again for the channel's own description (socket only)
//   POST /api/publishing/channels/:ref/restore    {file, from, dry_run?, other_account?}  merges one channel's rows of a 지표 사본
//                                                (a saved GET /api/publishing/metrics answer) into the channel; socket only
//   POST /api/publishing/drive/disconnect         forgets the Google Drive connection (#1591): the token is deleted, Google is not asked to revoke
//   /api/publishing/tiktok-business               separate Accounts and Discovery grants (tiktok-business.ts)
//   GET|POST /api/projects/:id/publishing/copy   the saved words of the project (`pinned_template` names a pinned comment template)
//   GET|POST /api/projects/:id/publishing/channel   the channel the video goes to (glossary 올릴 채널, #2290) and the ones to pick from;
//                                                POST {channel: id or name, or null for none}. Reads the state file, never the keychain
//   POST /api/publishing/videos                  {action: join | apart | regroup, posts}  which posts the 지표 page counts
//                                                as one video (#2686); a post is its id or its address
//   GET|POST /api/publishing/pinned-templates    the saved pinned comment templates (glossary 고정 댓글 템플릿, #1867); POST {name, variants}
//                                                creates or replaces one; DELETE .../pinned-templates/:name removes it
//   GET|POST /api/publishing/channels/:ref/defaults   the channel's settings (glossary 채널 기본값): description, tags, category_id,
//                                                privacy_status, pinned_variant, pinned_overrides, voice_preset (its 기본 목소리, #2290); POST is a
//                                                merge-style patch (null clears)
//   POST /api/publishing/channels/:ref/exposure-check   keeps that the person went through the service's exposure settings now
//                                                (glossary 노출 점검, #2203); asks the service nothing
//
// Who may bind or remove a connection token (#947 row 58). A window session cookie is not port-scoped (guard.ts): another
// service on 127.0.0.1 may see it and replay it from any client, so on the port the cookie alone must not be enough.
//   - Socket: everything (only this user can open it).
//   - Port, connect: the daemon opens the sign-in address in the default browser (FISHCUT_BROWSER, else `open` or
//     `xdg-open`) and answers WITHOUT the address. The address holds the sign-in's state; whoever lacks the state cannot
//     finish: YouTube and TikTok come back to the one-time server only with that state, and Instagram's paste must
//     carry it. A replayed cookie can start a sign-in on the person's screen, never bind its own account.
//   - Port, GET connections/:id: the same connection without the address.
//   - Port, complete: only the whole pasted address with this connection's state (`sameSignIn`), never a bare token.
//   - Port, disconnect (a channel or Drive): refused (`socket_only`); nothing on the port proves a person asked for it. The page shows the
//     exact command instead.
//   - Port, restore: refused too (it reads a local file and writes the stored data).
// The other mutating routes that read local files or touch the keychain answer on the Unix socket only. The pinned comment
// templates and a channel's settings read no file and hold no token (they only change words the person reviews before an
// upload, as the saved words of a project do), so the port takes them too: the screen uses them. So does `videos`: it
// only changes how posts are counted, and no service is told.
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { cliAdvice, programCliName } from "@fishcut/core/addons";
import { isPortablePath, type Json } from "@fishcut/core/kernel";
import { DOCUMENT_FILE } from "@fishcut/core/project";
import {
	existingOutputDirectory,
	flatProjectOutputDirectory,
	isFinishedResultName,
	latestProjectExport,
	projectOutputFolder,
} from "@fishcut/core/protocol/output-folder";
import {
	APP_SPEC,
	answerPosts,
	buildPublishingMetricsRead,
	type Channel,
	type ChannelMetricVideo,
	COPY_FIELDS,
	type Connection,
	type ConnectTarget,
	type CopyField,
	CURVES_NEWEST,
	channelMetricsRead,
	clearAppSettings,
	copyStepLabel,
	creditsOf,
	detachPost,
	type FailureStep,
	failureOf,
	findPost,
	INSTAGRAM_REEL_KEYS,
	isCounted,
	isPlatform,
	joinPosts,
	type MetricsProject,
	networkWord,
	PLATFORMS,
	type Platform,
	PRIVACY,
	type PublishCopy,
	type PublishError,
	type Publisher,
	type PublishingMetricsRead,
	type PublishingStore,
	parseGoogleClientJson,
	parseInstagramOptions,
	parseTikTokOptions,
	regroupPost,
	saveAppSettings,
	TIKTOK_DIRECT_PARAMS,
	templateName,
	videoOfPost,
	withNewestCurves,
} from "@fishcut/core/publishing";
import { languageOfDocument, scriptLanguageOf } from "@fishcut/core/templates";
import { ApiError, apiError, badParams } from "../errors.ts";
import type { JobType } from "../jobs.ts";
import { openInBrowser } from "../open-in-browser.ts";
import type { Project } from "../project.ts";
import { publishingDir } from "./publishing-work.ts";
import { tikTokBusinessRoute } from "./tiktok-business.ts";

export { publishingDir };

/** A metrics answer is a few MB (hundreds of observations a channel); a file this large is not one. */
const RESTORE_COPY_MAX_BYTES = 64 * 1024 * 1024;

type Body = { readonly [key: string]: Json };
const str = (b: Body, k: string): string | undefined =>
	typeof b[k] === "string" ? (b[k] as string) : undefined;

function platformOf(value: unknown): Platform {
	if (!isPlatform(value))
		throw badParams("platform must be youtube, instagram or tiktok");
	return value;
}

/** The state of publishing as the screen and CLI show it: names and presence, never a token or a secret. */
export function publishingView(publisher: Publisher): Json {
	publisher.expireStoredData();
	return {
		channels: publisher.channels() as unknown as Json,
		apps: publisher.apps() as unknown as Json,
		records: publisher.store.records() as unknown as Json,
		// Google Drive (#1591): who it is and whether a connection can start; never a token
		drive: publisher.driveView() as unknown as Json,
		schedules: publisher.schedules.list() as unknown as Json,
		// the saved pinned comment templates (#1867): the screen's picker and a channel's settings read them here
		pinned_templates: publisher.pinnedTemplates() as unknown as Json,
		metrics: publisher.store.allSnapshots() as unknown as Json,
		keychain_service: process.env.FISHCUT_KEYCHAIN_SERVICE || "fishcut",
	};
}

/** The text of a saved metrics answer; the path is the person's own (socket only), the size a sanity limit. */
function readMetricsCopyFile(path: string): string {
	try {
		const info = statSync(path);
		if (!info.isFile()) throw badParams("file is not a regular file");
		if (info.size > RESTORE_COPY_MAX_BYTES)
			throw badParams("the file is too large to be a metrics copy");
		return readFileSync(path, "utf8");
	} catch (error) {
		if (error instanceof ApiError) throw error;
		throw badParams(`the file could not be read (${networkWord(error)})`);
	}
}

/** Whether `folder` holds a Fishcut document: without one there is no project to open or to copy. */
export const hasDocument = (folder: string) =>
	existsSync(join(folder, DOCUMENT_FILE));

/** `missing` for the folders of one answer, each looked at once however many posts name it. */
function folderGone(): (folder: string) => boolean {
	const seen = new Map<string, boolean>();
	return (folder) => {
		const gone = seen.get(folder) ?? !hasDocument(folder);
		seen.set(folder, gone);
		return gone;
	};
}

/**
 * The metrics' `project.key` of a folder, which tells nothing of the path. A 새 판 takes the key of the first folder of
 * its line (`editions`, #2686), so its posts are posts of that video.
 */
export function projectKey(
	folder: string,
	editions: Readonly<Record<string, string>>,
): string {
	const first = editions[folder] ?? folder;
	return createHash("sha256").update(first).digest("hex").slice(0, 16);
}

/** A record's project for the metrics answer: its key, and the id while it is open. Never the path. */
function metricsProject(
	folder: string,
	openProjects: readonly Pick<Project, "dir" | "id">[],
	editions: Readonly<Record<string, string>>,
	gone?: (folder: string) => boolean,
): MetricsProject {
	const id = openProjects.find((project) => project.dir === folder)?.id;
	return {
		key: projectKey(folder, editions),
		...(id === undefined ? {} : { id }),
		...(gone?.(folder) ? { missing: true as const } : {}),
	};
}

/** The metrics answer (core metrics-read.ts) of what is stored now. */
export function metricsModel(
	publisher: Publisher,
	openProjects: readonly Pick<Project, "dir" | "id">[],
	gone?: (folder: string) => boolean,
): PublishingMetricsRead {
	const { editions = {}, videoGroups } = publisher.store.state();
	return buildPublishingMetricsRead(
		publisher.channels(),
		publisher.store.records(),
		publisher.store.allSnapshots(),
		publisher.store.channelAnalysis(),
		(folder) => metricsProject(folder, openProjects, editions, gone),
		videoGroups,
	);
}

/**
 * Whether `folder` is a 새 판 that was not posted yet (#2778): the conversation then changes it instead of making
 * another. `derived_from` does not tell: an imported project can hold one, and so does a posted 새 판. A publish
 * record that cannot be read answers false, so that a posted video is never said to be open to change.
 */
export function unpostedEdition(
	store: PublishingStore,
	folder: string,
): boolean {
	try {
		return (
			store.state().editions?.[folder] !== undefined &&
			!store.publishedFrom(folder)
		);
	} catch {
		return false;
	}
}

const noPost = (reference: string) =>
	apiError(
		404,
		"no_post",
		`no post "${reference}" in the metrics; give its address or its id (platform:videoId)`,
	);

/** The post of the metrics that `reference` names: its address or its id. */
export function postNamed(
	publisher: Publisher,
	openProjects: readonly Pick<Project, "dir" | "id">[],
	reference: string,
) {
	const post = findPost(
		answerPosts(metricsModel(publisher, openProjects)),
		reference,
	);
	if (!post) throw noPost(reference);
	return post;
}

/** Ids that may stand in words the model reads: a copy restored from a file may hold any text as one. */
const PLAIN_ID = /^[\w.~-]{1,128}$/;
const postId = (post: ChannelMetricVideo) =>
	PLAIN_ID.test(post.videoId) ? `${post.platform}:${post.videoId}` : undefined;

/**
 * The id (`platform:videoId`) of the post `reference` names, to tell a conversation about it (#2793): undefined for one
 * that is not a plain id.
 */
export function plainPostId(
	publisher: Publisher,
	openProjects: readonly Pick<Project, "dir" | "id">[],
	reference: string,
): string | undefined {
	return postId(postNamed(publisher, openProjects, reference));
}

/** A post the person picked on the 지표 screen, and the channel and period the screen shows it with. */
export type PickedPost = { post: string; channel?: string; days?: number };

/**
 * The pick as the daemon may tell it (#2793): the found post's id and its channel's own, never the request's text. With
 * a channel the post has to be one of that channel's. A channel whose id is not plain leaves the whole range out: a
 * command without the channel would not answer with the screen's numbers.
 */
export function pickedOnScreen(
	publisher: Publisher,
	openProjects: readonly Pick<Project, "dir" | "id">[],
	{ post: reference, channel, days }: PickedPost,
): PickedPost {
	const answer = metricsModel(publisher, openProjects);
	// the channel's own posts first, as the screen lists them
	const found = findPost(answerPosts(answer, channel), reference);
	if (!found) {
		if (channel !== undefined && findPost(answerPosts(answer), reference))
			throw badParams('"post" is not a post of the channel in "channel"');
		throw noPost(reference);
	}
	const post = postId(found);
	if (post === undefined) throw noPost(reference);
	if (channel !== undefined && !PLAIN_ID.test(found.channelId)) return { post };
	return {
		post,
		...(channel === undefined ? {} : { channel: found.channelId }),
		...(days === undefined ? {} : { days }),
	};
}

/**
 * The folder of the project a post of the metrics was published from; undefined when no record holds one (published
 * outside Fishcut, or restored without its folder). For a caller that has the post already: finding one builds the whole
 * metrics model. Only the daemon reads the folder: no answer holds it.
 */
export function folderOfPost(
	publisher: Publisher,
	post: Pick<ChannelMetricVideo, "channelId" | "platform" | "videoId">,
): string | undefined {
	return (
		publisher.store
			.records()
			.findLast(
				(r) =>
					r.status === "complete" &&
					r.channelId === post.channelId &&
					r.platform === post.platform &&
					r.postId === post.videoId,
			)?.project || undefined
	);
}

/**
 * The folder of the project that the post `reference` names was published from (#2725: a 새 판 is asked for by post).
 */
export function postProjectFolder(
	publisher: Publisher,
	openProjects: readonly Pick<Project, "dir" | "id">[],
	reference: string,
): string {
	const folder = folderOfPost(
		publisher,
		postNamed(publisher, openProjects, reference),
	);
	if (!folder)
		throw apiError(
			409,
			"edition_post_without_project",
			`no Fishcut project on this computer published "${reference}", so there is nothing to copy; give another post of the same video`,
		);
	return folder;
}

const VIDEO_ACTIONS = ["join", "apart", "regroup"] as const;

/**
 * `POST /api/publishing/videos` (#2686): puts two posts in one video, takes one apart, or takes back what was done to
 * one. The answer is the video that post is in afterwards.
 */
function changeVideo(
	body: Body,
	publisher: Publisher,
	read: () => PublishingMetricsRead,
): Json {
	const action = VIDEO_ACTIONS.find((a) => a === body.action);
	const given: unknown[] = Array.isArray(body.posts) ? body.posts : [];
	const references = given.filter(
		(p): p is string => typeof p === "string" && p !== "",
	);
	if (
		!action ||
		references.length !== given.length ||
		references.length !== (action === "join" ? 2 : 1)
	)
		throw badParams(
			"action is join (with two posts), apart or regroup (with one); a post is its id or its address",
		);
	const before = read();
	const posts = answerPosts(before);
	const ids = references.map((reference) => {
		const post = findPost(posts, reference);
		if (post) return post.id;
		// what was stored about a post must be removable after the post is gone
		const cell = publisher.store.state().videoGroups;
		if (
			action === "regroup" &&
			(cell?.apart.includes(reference) ||
				cell?.joined.some((group) => group.includes(reference)))
		)
			return reference;
		throw apiError(
			404,
			"no_post",
			`no post "${reference}" in the metrics; give its address or its id (platform:videoId)`,
		);
	});
	const [first = "", second = ""] = ids;
	if (action === "join" && first === second)
		throw badParams("join needs two different posts");
	const already =
		action === "join" &&
		videoOfPost(before, first).some((post) => post.id === second);
	publisher.store.changeVideoGroups((groups) =>
		action === "join"
			? joinPosts(groups, first, second)
			: action === "apart"
				? detachPost(groups, first)
				: regroupPost(groups, first),
	);
	const after = read();
	const names = new Map(after.channels.map((c) => [c.id, c.name]));
	// a private or unlisted post is counted in no video (#901), so the link shows only once it is public
	const uncounted = answerPosts(after)
		.filter((post) => ids.includes(post.id) && !isCounted(post))
		.map((post) => post.id);
	return {
		ok: true,
		posts: videoOfPost(after, first).map((post) => ({
			id: post.id,
			channel_id: post.channelId,
			channel: names.get(post.channelId) ?? "",
			title: post.title,
		})),
		...(action === "join" ? { already } : {}),
		...(uncounted.length ? { not_counted: uncounted } : {}),
	};
}

/** Answers the publishing routes; undefined when the path is not one of them. */
export async function publishingRoute(
	method: string,
	parts: readonly string[],
	body: () => Promise<Body>,
	publisher: Publisher,
	local: boolean,
	query = new URLSearchParams(),
	openProjects: () => readonly Pick<Project, "dir" | "id">[] = () => [],
	/** A window or the socket of this computer asks, to which a folder that is gone means something. */
	thisComputer = local,
	/** The ids a channel's `voice_preset` may name. */
	voicePresets: () => readonly string[] = () => [],
): Promise<Json | undefined> {
	const only = () => {
		if (!local)
			throw apiError(
				403,
				"socket_only",
				"this publishing action is only accepted on the Unix socket",
			);
	};
	if (parts[0] !== "api" || parts[1] !== "publishing") return undefined;
	const rest = parts.slice(2);
	const channelAction = (action: string, methods = ["POST"]) =>
		methods.includes(method) &&
		rest[0] === "channels" &&
		rest[2] === action &&
		rest.length === 3;
	const channelRef = () => decodeURIComponent(rest[1] ?? "");
	if (rest[0] === "tiktok-business") {
		try {
			return await tikTokBusinessRoute(
				method,
				rest.slice(1),
				body,
				publisher,
				local,
				openInBrowser,
			);
		} catch (error) {
			if (error instanceof ApiError) throw error;
			// An unexpected failure during disconnect can follow a successful remote revoke.
			if (
				isPublishError(error)
					? (error as { uncertain?: boolean }).uncertain
					: method === "POST" && rest[1] === "disconnect"
			)
				throw apiError(
					409,
					"action_uncertain",
					`Check the current TikTok authorization before making another change. The result is unknown.${causeText(error)}`,
					{ retryable: false, ...failureDetails(error, "change") },
				);
			throw publishFailure(error);
		}
	}
	if (rest[0] === "manage") {
		const read = method === "GET" && rest.length === 1;
		const phase = rest[1];
		if (
			!read &&
			!(
				method === "POST" &&
				rest.length === 2 &&
				(phase === "review" || phase === "apply")
			)
		)
			return undefined;
		let ref: string | undefined;
		let params: unknown;
		let approval: unknown;
		if (read) {
			const { channel, ...fields } = Object.fromEntries(query);
			ref = channel;
			params = fields;
		} else {
			const b = await body();
			ref = str(b, "channel");
			params = b.params;
			approval = b.approval;
		}
		if (!ref) throw badParams("A publishing channel is required");
		try {
			return await publisher.manage(
				ref,
				read ? "get" : phase === "review" ? "review" : "apply",
				params,
				approval,
			);
		} catch (error) {
			if (isPublishError(error) && (error as { uncertain?: boolean }).uncertain)
				throw apiError(
					409,
					"action_uncertain",
					`Check the current post on the service before considering another action. The last change may already have been applied.${causeText(error)}`,
					{ retryable: false, ...failureDetails(error, "change") },
				);
			if (isPublishError(error))
				throw publishFailure(error, phase === "apply" ? "change" : "read");
			if (phase === "apply")
				throw apiError(
					409,
					"action_uncertain",
					`The result is unknown. Check the service before making another change.${causeText(error)}`,
					{ retryable: false },
				);
			throw publishFailure(error);
		}
	}
	if (method === "GET" && rest.length === 0) return publishingView(publisher);
	if (
		method === "GET" &&
		((rest.length === 1 && rest[0] === "metrics") ||
			(rest.length === 3 && rest[0] === "metrics" && rest[1] === "channels"))
	) {
		const curves = query.get("curves");
		if (curves !== null && curves !== CURVES_NEWEST)
			throw badParams(`curves is "${CURVES_NEWEST}"`);
		publisher.expireStoredData();
		const model = metricsModel(
			publisher,
			openProjects(),
			thisComputer ? folderGone() : undefined,
		);
		const id = decodeURIComponent(rest[2] ?? "");
		const asked = rest.length === 1 ? model : channelMetricsRead(model, id);
		if (!asked) throw apiError(404, "no_channel", `no channel "${id}"`);
		return (curves ? withNewestCurves(asked) : asked) as unknown as Json;
	}
	if (method === "POST" && rest[0] === "apps" && rest.length === 2) {
		only();
		const b = await body();
		const platform = platformOf(rest[1]);
		const settings = b.settings;
		if (
			typeof settings !== "object" ||
			settings === null ||
			Array.isArray(settings)
		)
			throw badParams(
				`settings is an object with ${Object.keys(APP_SPEC[platform].settings).join(", ")}`,
			);
		try {
			saveAppSettings(
				publisher.store.dir,
				platform,
				settings as Record<string, string>,
			);
		} catch (error) {
			if (isPublishError(error)) throw error;
			throw badParams((error as Error).message);
		}
		return { ok: true, apps: publisher.apps() as unknown as Json };
	}
	if (method === "DELETE" && rest[0] === "apps" && rest.length === 2) {
		only();
		clearAppSettings(publisher.store.dir, platformOf(rest[1]));
		return { ok: true, apps: publisher.apps() as unknown as Json };
	}
	if (
		method === "POST" &&
		rest[0] === "apps" &&
		rest[1] === "youtube" &&
		rest[2] === "import"
	) {
		only();
		const path = str(await body(), "path");
		if (!path?.startsWith("/"))
			throw apiError(
				400,
				"path_not_absolute",
				"path must be the absolute path of the Google client JSON",
			);
		let client: ReturnType<typeof parseGoogleClientJson>;
		try {
			client = parseGoogleClientJson(readFileSync(path, "utf8"));
		} catch (error) {
			throw badParams((error as Error).message.replace(path, "the file"));
		}
		saveAppSettings(publisher.store.dir, "youtube", {
			clientId: client.clientId,
		});
		if (client.clientSecret)
			publisher.vault.setSecret(APP_SPEC.youtube.secret, client.clientSecret);
		return {
			ok: true,
			secret_saved: client.clientSecret !== undefined,
			apps: publisher.apps() as unknown as Json,
		};
	}
	// connecting and completing are a person's steps the window may take, but only through the sign-in's state (above)
	if (method === "POST" && rest[0] === "connect" && rest.length === 1) {
		const b = await body();
		const platform: ConnectTarget =
			b.platform === "drive" ? "drive" : platformOf(b.platform);
		let c: Connection;
		try {
			c =
				platform === "drive"
					? await publisher.startConnectDrive()
					: await publisher.startConnect(platform, {
							...(str(b, "name") ? { name: str(b, "name") as string } : {}),
							directPost: b.direct_post === true,
							revenue: b.revenue === true,
							manage: b.manage === true,
							audio: b.audio === true,
							hashtags: b.hashtags === true,
						});
		} catch (error) {
			throw publishFailure(error, "sign_in");
		}
		if (local) return { ok: true, connection: c as unknown as Json };
		const opened = await openInBrowser(c.authorizeUrl);
		if (opened !== true) {
			publisher.cancelConnect(c.id);
			throw apiError(
				502,
				"open_failed",
				`the daemon could not open the sign-in in a browser (${opened}); run ${cliAdvice(`${programCliName()} publish connect ${platform}`)} in a terminal and open the address it prints`,
				{ next: ["publish", "connect", platform] },
			);
		}
		return {
			ok: true,
			opened: true,
			connection: withoutAddress(c),
		};
	}
	if (method === "GET" && rest[0] === "connections" && rest.length === 2) {
		const c = publisher.connection(rest[1] ?? "");
		if (!c)
			throw apiError(
				404,
				"no_connection",
				"no such connection (a daemon restart ends a waiting one)",
			);
		return {
			ok: true,
			connection: local ? (c as unknown as Json) : withoutAddress(c),
		};
	}
	if (
		method === "POST" &&
		rest[0] === "connections" &&
		rest[2] === "complete" &&
		rest.length === 3
	) {
		const b = await body();
		const pasted = str(b, "pasted") ?? "";
		if (!pasted && !str(b, "ig_user_id"))
			throw badParams(
				"pasted is the address the sign-in ended on (or ig_user_id, the account to pick)",
			);
		try {
			const c = await publisher.completeInstagram(
				rest[1] ?? "",
				pasted,
				str(b, "ig_user_id"),
				{ sameSignIn: !local },
			);
			return {
				ok: true,
				connection: local ? (c as unknown as Json) : withoutAddress(c),
			};
		} catch (error) {
			throw publishFailure(error, "sign_in");
		}
	}
	if (channelAction("disconnect")) {
		if (!local)
			throw apiError(
				403,
				"socket_only",
				`disconnecting is only accepted on the Unix socket: run ${cliAdvice(`${programCliName()} publish disconnect ${channelRef()}`)} in a terminal`,
				{ next: ["publish", "disconnect", channelRef()] },
			);
		try {
			return {
				ok: true,
				...((await publisher.disconnect(channelRef())) as unknown as {
					[key: string]: Json;
				}),
			};
		} catch (error) {
			throw publishFailure(error, "connection");
		}
	}
	if (channelAction("profile")) {
		// asks the service with the channel's token: only a person at the socket starts it
		only();
		try {
			return {
				ok: true,
				channel: (await publisher.refreshProfile(
					channelRef(),
				)) as unknown as Json,
			};
		} catch (error) {
			throw publishFailure(error, "read");
		}
	}
	if (channelAction("restore")) {
		only();
		const b = await body();
		const path = str(b, "file");
		if (!path?.startsWith("/"))
			throw apiError(
				400,
				"path_not_absolute",
				"file must be the absolute path of the saved metrics answer",
			);
		const from = str(b, "from");
		if (!from)
			throw badParams(
				"from is the id of the channel the copy's rows came from",
			);
		const copy = readMetricsCopyFile(path);
		try {
			return {
				ok: true,
				...(publisher.restoreChannelData(channelRef(), copy, {
					from,
					dryRun: b.dry_run === true,
					otherAccount: b.other_account === true,
				}) as unknown as { [key: string]: Json }),
			};
		} catch (error) {
			throw publishFailure(error, "storage");
		}
	}
	if (
		method === "POST" &&
		rest[0] === "drive" &&
		rest[1] === "disconnect" &&
		rest.length === 2
	) {
		if (!local)
			throw apiError(
				403,
				"socket_only",
				`disconnecting is only accepted on the Unix socket: run ${cliAdvice(`${programCliName()} publish drive disconnect`)} in a terminal`,
				{ next: ["publish", "drive", "disconnect"] },
			);
		return { ok: true, ...publisher.disconnectDrive() };
	}
	// how posts are counted (#2686): no file, no token, no service, so the port may (see the header)
	if (method === "POST" && rest.length === 1 && rest[0] === "videos") {
		const b = await body();
		publisher.expireStoredData();
		return changeVideo(b, publisher, () =>
			metricsModel(publisher, openProjects()),
		);
	}
	// pinned comment templates (#1867): words only, no file and no token, so the port may use them (see the header)
	if (rest[0] === "pinned-templates") {
		const all = () => publisher.pinnedTemplates() as unknown as Json;
		if (method === "GET" && rest.length === 1)
			return { ok: true, templates: all() };
		if (method === "POST" && rest.length === 1) {
			const b = await body();
			try {
				const { created } = publisher.setPinnedTemplate(b.name, b.variants);
				return { ok: true, created, templates: all() };
			} catch (error) {
				throw publishFailure(error);
			}
		}
		if (method === "DELETE" && rest.length === 2) {
			const name = decodeURIComponent(rest[1] ?? "");
			try {
				const removed = publisher.removePinnedTemplate(name);
				if (!removed.removed)
					throw apiError(
						404,
						"no_template",
						`no pinned comment template "${name}" (\`publish pinned list\`)`,
					);
				return { ok: true, ...removed, templates: all() };
			} catch (error) {
				if (error instanceof ApiError) throw error;
				throw publishFailure(error);
			}
		}
	}
	// a channel's settings (#1867, glossary 채널 기본값): no token, so a channel that needs connecting again can still have them
	if (channelAction("defaults", ["GET", "POST"])) {
		const ref = channelRef();
		const answer = (c: Channel) => ({
			ok: true,
			channel: { id: c.id, platform: c.platform, name: c.name },
			defaults: (c.defaults ?? {}) as unknown as Json,
		});
		if (method === "GET") {
			const channel = publisher.store.findChannel(ref);
			if (!channel)
				throw apiError(
					404,
					"no_channel",
					`no channel "${ref}" (\`publish channels\`)`,
				);
			return answer(channel);
		}
		try {
			return answer(
				publisher.setChannelDefaults(ref, await body(), voicePresets()),
			);
		} catch (error) {
			throw publishFailure(error);
		}
	}
	// the person says they went through the exposure settings (#2203): a date, no token and no file, so the port may keep it too
	if (channelAction("exposure-check")) {
		try {
			const c = publisher.checkExposure(channelRef());
			return {
				ok: true,
				channel: { id: c.id, platform: c.platform, name: c.name },
				checked_at: c.exposureCheckedAt ?? null,
			};
		} catch (error) {
			throw publishFailure(error);
		}
	}
	return undefined;
}

/** A connection as the port shows it: the sign-in address (and so its state) stays with the daemon and the browser. */
function withoutAddress(c: Connection): Json {
	const { authorizeUrl: _address, ...rest } = c;
	return rest as unknown as Json;
}

/** Whether an error came from the publishing domain and carries safe text. */
export function isPublishError(error: unknown): boolean {
	return error instanceof Error && error.name === "PublishError";
}

/** `details.failure` of an API error (#2223): the step, why, whether anything changed, when to try again, the numbers. */
function failureDetails(error: unknown, step: FailureStep): { details?: Json } {
	if (!isPublishError(error)) return {};
	const e = error as PublishError;
	return {
		details: {
			failure: failureOf(e, {
				step,
				published: e.uncertain ? "unknown" : "no",
			}),
			...(e.recordId ? { record: e.recordId } : {}),
		} as unknown as Json,
	};
}

/** ` What happened: ...`: the cause behind a fixed sentence. Only a PublishError's words are safe; of others the kind. */
const causeText = (error: unknown): string =>
	` What happened: ${isPublishError(error) ? (error as Error).message : networkWord(error)}`;

/** A PublishError as an API error: its text is safe (core guarantees it carries no token). */
export function publishFailure(error: unknown, step: FailureStep = "check") {
	const e = error as { code?: string; message?: string };
	if (
		isPublishError(error) &&
		typeof e.code === "string" &&
		typeof e.message === "string"
	) {
		const status =
			e.code === "busy"
				? 409
				: e.code === "storage_unavailable" ||
						e.code === "vault_unavailable" ||
						e.code === "keychain_unavailable" ||
						e.code === "app_config_unavailable"
					? 503
					: 400;
		return apiError(status, e.code, e.message, {
			retryable: status >= 500,
			...failureDetails(error, step),
		});
	}
	return apiError(
		500,
		"publishing_failed",
		`publishing failed unexpectedly (${networkWord(error)}; its words are not shown: they could hold a secret)`,
		{ retryable: true },
	);
}

// ---- jobs

/** Schedules already saved with a flat output folder pin its real absolute path. Only its direct MP4 is eligible. */
function savedOutputFile(projectDir: string, file: string): string {
	const folder = flatProjectOutputDirectory(projectDir);
	const name = basename(file);
	if (
		!folder ||
		dirname(file) !== folder ||
		!isFinishedResultName(name) ||
		!name.toLowerCase().endsWith(".mp4")
	)
		throw badParams(
			"the saved file must be a completed MP4 in this project's result folder",
		);
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (!stat?.isFile() || stat.size === 0)
		throw apiError(
			400,
			"no_file",
			`${name} is not a file in the result folder`,
		);
	return file;
}

/** The worker always gets a real regular file inside the project or its assigned result directory. */
export function publishFile(
	project: Pick<Project, "dir">,
	params: { readonly file?: unknown; readonly result_file?: unknown },
	fromSchedule = false,
): string {
	const { file, result_file: selection } = params;
	if (selection !== undefined) {
		if (
			file !== undefined ||
			typeof selection !== "object" ||
			selection === null ||
			!("folder" in selection) ||
			(selection.folder !== "renders" && selection.folder !== "publish") ||
			!("name" in selection) ||
			typeof selection.name !== "string" ||
			!isFinishedResultName(selection.name)
		)
			throw badParams(
				"params.result_file needs a renders or publish folder and one completed filename; give it without params.file",
			);
		const dir = existingOutputDirectory(
			projectOutputFolder(project.dir, selection.folder),
		);
		const path = dir && join(dir, selection.name);
		if (!path || !lstatSync(path, { throwIfNoEntry: false })?.isFile())
			throw apiError(
				400,
				"no_file",
				`${selection.name} is not a file in the ${selection.folder} folder`,
			);
		return path;
	}
	if (file === undefined) {
		const latest = latestProjectExport(project.dir);
		if (!latest)
			throw apiError(
				400,
				"no_file",
				"the project has no export yet; run `export` first or pass params.file",
			);
		return latest.path;
	}
	if (fromSchedule && typeof file === "string" && isAbsolute(file))
		return savedOutputFile(project.dir, file);
	if (typeof file !== "string" || !isPortablePath(file) || file.includes("\0"))
		throw badParams("params.file must be a portable path inside the project");
	const path = resolve(project.dir, file);
	if (!statSync(path, { throwIfNoEntry: false })?.isFile())
		throw apiError(400, "no_file", `${file} is not a file in the project`);
	const real = realpathSync(path);
	if (!real.startsWith(realpathSync(project.dir) + sep))
		throw badParams("params.file must stay inside the project");
	if (
		!isFinishedResultName(basename(file)) ||
		!isFinishedResultName(basename(real))
	)
		throw badParams("params.file must identify a completed file");
	return real;
}

const WORDS = [
	"title",
	"description",
	"tags",
	"pinned_comment",
	"pinned_template",
] as const;
const KNOWN = new Set([
	"channel",
	"file",
	"result_file",
	...WORDS,
	"privacy",
	"made_for_kids",
	"contains_synthetic_media",
	"publish_at",
	"tiktok_mode",
	...TIKTOK_DIRECT_PARAMS,
	...INSTAGRAM_REEL_KEYS,
	"ai_generated",
	"approval",
]);

/**
 * The template name a request or a saved copy names (#1867): left out keeps the saved one, `null` or an empty text clears it,
 * a text must be a template name. Whether the template exists is the review's question (a missing one is a problem there),
 * so a job param never fails on it.
 */
function templateParam(
	value: Json | undefined,
	fallback: string | undefined,
	what: string,
): string | undefined {
	if (value === undefined) return fallback;
	if (value === null || value === "") return undefined;
	try {
		return templateName(value);
	} catch (error) {
		throw badParams(
			`${what} must be a pinned comment template name: ${(error as Error).message}`,
		);
	}
}

/** The params both jobs take, checked and as plain data for the worker (no token anywhere). */
export function publishWorkerParams(
	project: Project,
	params: { readonly [key: string]: Json },
	publisher: Publisher,
	needApproval: boolean,
	fromSchedule = false,
): { [key: string]: Json } {
	for (const key of Object.keys(params))
		if (!KNOWN.has(key)) throw badParams(`unknown param "${key}"`);
	const ref = params.channel;
	if (typeof ref !== "string" || ref === "")
		throw badParams(
			"params.channel is a channel id or name (`publish channels`)",
		);
	const channel = publisher.store.findChannel(ref);
	if (!channel)
		throw apiError(
			404,
			"no_channel",
			`no channel "${ref}" (\`publish channels\`)`,
		);
	const saved = publisher.store.state().copies[project.dir];
	const text = (k: string, fallback: string) => {
		const v = params[k];
		if (v === undefined) return fallback;
		if (typeof v !== "string") throw badParams(`params.${k} must be text`);
		return v;
	};
	const tags =
		params.tags ?? (saved?.tags as unknown as Json | undefined) ?? [];
	if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string"))
		throw badParams("params.tags must be a list of text");
	const pinnedTemplate = templateParam(
		params.pinned_template,
		saved?.pinnedTemplate,
		"params.pinned_template",
	);
	const copy: PublishCopy = {
		title: text("title", saved?.title ?? ""),
		description: text("description", saved?.description ?? ""),
		tags: tags as string[],
		pinnedComment: text("pinned_comment", saved?.pinnedComment ?? ""),
		...(pinnedTemplate ? { pinnedTemplate } : {}),
		...(saved?.overrides ? { overrides: saved.overrides } : {}),
	};
	const privacy =
		params.privacy ?? channel.defaults?.privacyStatus ?? "private";
	if (!PRIVACY.includes(privacy as never))
		throw badParams(`params.privacy is one of ${PRIVACY.join(", ")}`);
	const flag = (k: string) => {
		const v = params[k];
		if (v !== undefined && typeof v !== "boolean")
			throw badParams(`params.${k} must be true or false`);
		return v === true;
	};
	let tiktok: Json | undefined;
	let instagram: Json | undefined;
	if (
		channel.platform !== "tiktok" &&
		["tiktok_mode", ...TIKTOK_DIRECT_PARAMS].some(
			(k) => params[k] !== undefined,
		)
	)
		throw badParams("TikTok settings require a TikTok channel");
	if (
		channel.platform !== "instagram" &&
		INSTAGRAM_REEL_KEYS.some((k) => params[k] !== undefined)
	)
		throw badParams("Instagram settings require an Instagram channel");
	try {
		if (channel.platform === "tiktok")
			tiktok = parseTikTokOptions(params) as unknown as Json;
		if (channel.platform === "instagram")
			instagram = parseInstagramOptions(params) as unknown as Json | undefined;
	} catch (error) {
		throw publishFailure(error);
	}
	const approval = params.approval;
	if (
		needApproval &&
		(typeof approval !== "string" || !/^[0-9a-f]{64}$/.test(approval))
	)
		throw apiError(
			400,
			"approval_required",
			"params.approval is the hash `publish review` printed for exactly this; nothing is sent without it",
		);
	if (params.publish_at !== undefined && typeof params.publish_at !== "string")
		throw badParams("params.publish_at must be a date text");
	return {
		channel_id: channel.id,
		file: publishFile(project, params, fromSchedule),
		project: project.dir,
		copy: copy as unknown as Json,
		privacy: privacy as string,
		made_for_kids: flag("made_for_kids"),
		contains_synthetic_media: flag("contains_synthetic_media"),
		...(typeof params.publish_at === "string"
			? { publish_at: params.publish_at }
			: {}),
		...(tiktok ? { tiktok } : {}),
		...(instagram ? { instagram } : {}),
		ai_generated: flag("ai_generated"),
		// 출처 표기: the CC BY lines of the fetched files the video uses, made from the document at review time
		credits: [...creditsOf(project.doc).required],
		// the document's language (#1726, `languageOfDocument`: its own, else its script style's, else Korean): the header of a
		// new 출처 list follows it, the same language that made the credit lines, on review, upload and schedule alike
		language: languageOfDocument(project.doc),
		...(needApproval ? { approval: approval as string } : {}),
	};
}

export function publishJobTypes(publisher: Publisher): JobType[] {
	return [
		{
			type: "publish.review",
			description:
				"Write out exactly what a publish would send (channel, file hash, words, settings) and the approval hash; sends nothing (params: channel, file? (project path) or result_file? ({folder: renders|publish, name}), title?, description?, tags?, pinned_comment?, pinned_template? (a saved pinned comment template; shown as the comment the person posts and pins by hand, never sent), privacy?, made_for_kids?, contains_synthetic_media?, publish_at?, tiktok_mode?, tiktok_privacy?, allow_comment?, allow_duet?, allow_stitch?, video_cover_timestamp_ms?, tiktok_consent?, brand_organic_toggle?, brand_content_toggle?, trial_params?, cover_url?, thumb_offset?, collaborators?, audio_configuration?, share_to_feed?, ai_generated?)",
			prepare: (project, params) => ({
				worker: publishWorkerParams(project, params, publisher, false),
				requiresOpenProject: false,
				finish: (_p, result) => result,
			}),
		},
		{
			type: "publish.upload",
			description:
				"Send the file to the channel's service after the person's approval: params of publish.review plus approval (the hash). Never repeats an upload that may have gone through; the result is the publish record",
			prepare: (project, params, request) => {
				const worker = publishWorkerParams(
					project,
					params,
					publisher,
					true,
					request.scheduled === true,
				);
				/** The worker's result is the record of this very upload, and the service has it. */
				const isSent = (result: Json): boolean => {
					const record =
						result &&
						typeof result === "object" &&
						"record" in result &&
						result.record;
					return (
						!!record &&
						typeof record === "object" &&
						"status" in record &&
						record.status === "complete" &&
						typeof record.id === "string" &&
						record.id.length > 0 &&
						record.project === worker.project &&
						record.channelId === worker.channel_id &&
						record.approval === worker.approval
					);
				};
				return {
					worker,
					requiresOpenProject: false,
					keepResultOnCancel: isSent,
					finish(_p, result, job) {
						// the first channel a video was sent to is the one it goes to, unless one was picked (#2290)
						try {
							if (
								isSent(result) &&
								!publisher.store.videoChannel(project.dir).picked
							)
								pickVideoChannel(
									project,
									publisher.store,
									String(worker.channel_id),
								);
						} catch (error) {
							// the video is out: what is only kept for next time never makes the upload look failed
							job.notes.push(
								`could not keep the channel for this video: ${error instanceof Error ? error.message : String(error)}`,
							);
						}
						return result;
					},
				};
			},
		},
		{
			type: "publish.metrics",
			description:
				"Read the numbers of a finished publish from its service (views, likes, comments, shares, saves, reach, retention, where the API gives them) and keep them as one snapshot; the numbers a service does not give are named with the reason (params: record)",
			prepare: (_project, params) => {
				for (const key of Object.keys(params))
					if (key !== "record") throw badParams(`unknown param "${key}"`);
				const id = params.record;
				if (typeof id !== "string" || id === "")
					throw badParams(
						"params.record is a publish record id (`publish records`)",
					);
				const record = publisher.store.records().find((r) => r.id === id);
				if (!record)
					throw apiError(404, "no_record", `no publish record "${id}"`);
				if (record.status !== "complete")
					throw apiError(
						400,
						"not_published",
						`the publish is ${record.status}: there is nothing to read numbers of`,
					);
				return {
					worker: { record: id },
					requiresOpenProject: false,
					finish: (_p, result) => result,
				};
			},
		},
	];
}

/** Reads `overrides`: platform -> { title?, description?, tags? } (the shape of `PublishCopy.overrides`). */
function overridesOf(value: Json): NonNullable<PublishCopy["overrides"]> {
	const bad = (why: string) =>
		badParams(`overrides ${why} (platform -> {title, description, tags})`);
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw bad("must be an object");
	const out: {
		[k: string]: { title?: string; description?: string; tags?: string[] };
	} = {};
	for (const [platform, own] of Object.entries(value)) {
		if (!isPlatform(platform))
			throw bad(`has no service "${platform}" (${PLATFORMS.join(", ")})`);
		if (typeof own !== "object" || own === null || Array.isArray(own))
			throw bad(`.${platform} must be an object`);
		const fields: { title?: string; description?: string; tags?: string[] } =
			{};
		for (const [k, v] of Object.entries(own)) {
			if (k === "title" || k === "description") {
				if (typeof v !== "string") throw bad(`.${platform}.${k} must be text`);
				fields[k] = v;
			} else if (k === "tags") {
				if (!Array.isArray(v) || v.some((t) => typeof t !== "string"))
					throw bad(`.${platform}.tags must be a list of text`);
				fields.tags = v as string[];
			} else throw bad(`.${platform}.${k} is not a field`);
		}
		if (Object.keys(fields).length > 0) out[platform] = fields;
	}
	return out;
}

/** A field of the saved words as the change check compares it: a field that is not there reads as empty. */
const copyValue = (copy: PublishCopy | undefined, field: CopyField): Json =>
	field === "tags"
		? [...(copy?.tags ?? [])]
		: field === "overrides"
			? ((copy?.overrides ?? {}) as unknown as Json)
			: (copy?.[field] ?? "");

/** Keeps the channel a video goes to (undefined: none) and tells the windows that have the video open. */
function pickVideoChannel(
	project: Pick<Project, "dir" | "doc" | "emit">,
	store: PublishingStore,
	id: string | undefined,
): void {
	store.pickVideoChannel(project.dir, id, scriptLanguageOf(project.doc));
	project.emit("video_channel", { channel: id ?? null });
}

/**
 * 올릴 채널 of a project, by the project folder (#2290). `channels` are the ones to pick from, each with what its service
 * says about it: an agent picks by that description, never by the language alone (docs/decisions.md 2026-11-19).
 */
export async function videoChannelRoute(
	method: string,
	project: Pick<Project, "dir" | "doc" | "emit">,
	body: () => Promise<Body>,
	store: PublishingStore,
): Promise<{ [key: string]: Json }> {
	if (method === "POST") {
		const { channel: ref } = await body();
		const channel =
			typeof ref === "string" ? store.findChannel(ref) : undefined;
		if (!channel && ref !== null)
			throw typeof ref === "string"
				? apiError(
						404,
						"no_channel",
						`no channel "${ref}" (\`publish channels\`)`,
					)
				: badParams("channel is a channel id or name, or null for none");
		pickVideoChannel(project, store, channel?.id);
	}
	const { picked, channel } = store.videoChannel(project.dir);
	const suggested = picked
		? undefined
		: store.suggestedChannel(scriptLanguageOf(project.doc));
	return {
		picked,
		channel: channel?.id ?? null,
		suggested: suggested?.id ?? null,
		channels: store.state().channels.map((c) => ({
			id: c.id,
			platform: c.platform,
			name: c.name,
			description: c.profile?.description ?? null,
			voice_preset: c.defaults?.voicePreset ?? null,
		})),
	};
}

/** Saved words (게시 글) of a project, by the project folder. */
export async function copyRoute(
	method: string,
	project: Project,
	body: () => Promise<Body>,
	publisher: Publisher,
): Promise<Json> {
	if (method === "GET") {
		const c = publisher.copyOf(project.dir);
		return {
			ok: true,
			copy: c.copy as unknown as Json,
			history: c.history as unknown as Json,
			// 출처 표기: required lines go out with every publish; optional (CC0) lines are the person's choice
			credits: creditsOf(project.doc) as unknown as Json,
		};
	}
	const b = await body();
	// restoring an older step is a step too (the history only grows)
	if (b.restore !== undefined) {
		if (typeof b.restore !== "number" || !Number.isInteger(b.restore))
			throw badParams("restore is the number of a step");
		try {
			const r = publisher.restoreCopy(project.dir, b.restore);
			return {
				ok: true,
				changed: r.changed,
				...(publisher.copyOf(project.dir) as unknown as { [k: string]: Json }),
			};
		} catch (error) {
			throw publishFailure(error);
		}
	}
	const prev = publisher.store.state().copies[project.dir];
	const text = (k: string, fallback: string) =>
		typeof b[k] === "string" ? (b[k] as string) : fallback;
	const tags = b.tags ?? (prev?.tags as unknown as Json | undefined) ?? [];
	if (!Array.isArray(tags) || tags.some((t) => typeof t !== "string"))
		throw badParams("tags must be a list of text");
	// `pinned_template` (#1867): a saved template's name, `null` or "" clears it, left out keeps it. A name that is not saved is
	// refused here (a typo found at once); a template removed later is a problem of the review.
	const pinnedTemplate = templateParam(
		b.pinned_template,
		prev?.pinnedTemplate,
		"pinned_template",
	);
	if (
		pinnedTemplate &&
		pinnedTemplate !== prev?.pinnedTemplate &&
		!publisher.pinnedTemplates().some((t) => t.name === pinnedTemplate)
	)
		throw apiError(
			404,
			"no_template",
			`no pinned comment template "${pinnedTemplate}" (\`publish pinned list\`; save one with \`publish pinned set\`)`,
		);
	const next: PublishCopy = {
		title: text("title", prev?.title ?? ""),
		description: text("description", prev?.description ?? ""),
		tags: tags as string[],
		pinnedComment: text("pinned_comment", prev?.pinnedComment ?? ""),
		...(pinnedTemplate ? { pinnedTemplate } : {}),
	};
	// `overrides` replaces the whole set (`{}` clears it); left out, the saved set stays (#1658)
	const overrides =
		b.overrides === undefined ? prev?.overrides : overridesOf(b.overrides);
	if (overrides && Object.keys(overrides).length > 0)
		(next as { overrides?: PublishCopy["overrides"] }).overrides = overrides;
	const changed = COPY_FIELDS.filter(
		(k) =>
			JSON.stringify(copyValue(next, k)) !== JSON.stringify(copyValue(prev, k)),
	);
	const label = str(b, "label") ?? copyStepLabel(changed);
	const r = publisher.saveCopy(project.dir, next, label);
	return {
		ok: true,
		changed: r.changed,
		...(publisher.copyOf(project.dir) as unknown as { [k: string]: Json }),
	};
}
