// The daemon's HTTP API. The same routes answer on the Unix socket (CLI, `local`) and on the 127.0.0.1 port (web

import { existsSync, readFileSync, statSync } from "node:fs";
// app, after the browser checks in guard.ts). Bodies are JSON; success is `{ok: true, ...}`, failure is
// `{ok: false, error: {code, message, retryable, next_command}}` (errors.ts).

import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { programCliName } from "@fishcut/core/addons";
import type { PiAgentCatalog } from "@fishcut/core/agent";
import { resolveLutFile } from "@fishcut/core/capcut/lut-files";
import type { Command } from "@fishcut/core/commands";
import {
	ALPHA_LAYOUT_HEADER,
	ALPHA_LAYOUT_STACKED,
	documentLutPaths,
} from "@fishcut/core/compositor";
import {
	type Asset,
	findAsset,
	REFERENCE_KIND,
	referenceStems,
	STEMS,
	type Stem,
} from "@fishcut/core/document";
import { externalAgentStates } from "@fishcut/core/external-agents";
import type { Json } from "@fishcut/core/kernel";
import { sounds } from "@fishcut/core/planner";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import {
	LanguageVersionError,
	languageCheck,
	projectSources,
} from "@fishcut/core/project";
import { DRAFT_JUDGE_CASES } from "@fishcut/core/protocol";
import {
	describeActivity,
	hasWork,
	isIdle,
} from "@fishcut/core/protocol/build";
import {
	bgmRecordPath,
	KeyStoreError,
	loadStage3dKit,
	parseBgmRecord,
} from "@fishcut/core/providers";
import type { PublishingMetricsRead } from "@fishcut/core/publishing";
import {
	checkStyle,
	findFrame,
	findStyle,
	frameOfDocument,
	IMAGE_STYLES,
	STYLES,
	styleFrames,
	styleOfDocument,
	TEXT_COMBOS,
} from "@fishcut/core/templates";
import {
	ImageStyleError,
	imageStylePreviewFile,
	imageStylePrompt,
} from "@fishcut/core/templates/image-style";
import {
	agentShellJobs,
	agentShellRefusal,
	defaultModeRoute,
} from "./agent-permission-routes.ts";
import {
	agentActivityRoute,
	createWorkspaceProject,
	modelsElsewhere,
	projectAgentRoute,
	refuseAnsweringWorkspace,
	talkAboutEdition,
	workspaceAgentRoute,
} from "./agent-routes.ts";
import { refreshOpenedProjectFacts } from "./asset-facts.ts";
import { audioSearchRoute } from "./audio-search.ts";
import { createLanguageVersion, exportBundle, importBundle } from "./bundle.ts";
import { defaultSounds } from "./default-sounds.ts";
import { playable, playableImage, soundFile } from "./derived-media.ts";
import {
	DEVICE_JOB,
	deviceDownloadLink,
	deviceProject,
	deviceSync,
} from "./device-requests.ts";
import {
	datasetPicture,
	discoverRoute,
	discoverThumbnail,
} from "./discover-routes.ts";
import { looksLikeJpeg, writeDraftCover } from "./draft-cover.ts";
import { editRoute } from "./edit-routes.ts";
import { createEdition } from "./edition.ts";

export {
	createWorkspaceProject,
	projectAgentRoute,
	workspaceAgentRoute,
} from "./agent-routes.ts";

import { eventStream, presenceEventFeed, sseResponse } from "./event-stream.ts";

export {
	eventStream,
	presenceEventFeed,
	projectEventFeed,
	sseResponse,
	type WindowEventFeed,
} from "./event-stream.ts";

import { ApiError, apiError, errorResponse, safeDiagnostic } from "./errors.ts";
import { codecAvailability } from "./export/encoders.ts";
import { FontImportError, importFont } from "./export/font-import.ts";
import {
	fontDirs,
	LIBRARY_FONTS,
	pickFont,
	scanFonts,
} from "./export/fonts.ts";
import { fontLayouter } from "./export/render.ts";
import { fileResponse, inside, webResponse } from "./files.ts";
import { fromPage } from "./guard.ts";
import { FINISHED } from "./jobs.ts";
import { keyRoute } from "./key-routes.ts";
import {
	findLibrarySound,
	libraryDirsOf,
	libraryInstallAdvice,
	libraryInstallHint,
	listLibrarySounds,
} from "./library.ts";
import { cutPictureResponse } from "./looked-cuts.ts";
import { servedMediaFile, servedProjectFile } from "./media-access.ts";
import {
	hashFile as hashPreviewFile,
	fileGuard as previewGuard,
	guardHolds as previewUnchanged,
} from "./media-cache.ts";
import { modelDownloadRoute } from "./model-download-routes.ts";
import { myPresetRoute } from "./my-presets.ts";
import { clientPath } from "./paths.ts";
import { validConversation } from "./pi-conversations.ts";
import { signInRoute } from "./pi-sign-in.ts";
import {
	BASE_REVISION_PATTERN,
	type DraftWriteRequest,
	openDraftProject,
	type Project,
} from "./project.ts";
import type { ProjectAnalysisStore } from "./project-analysis.ts";
import { createProject, keepImportedMarker } from "./project-create.ts";
import type { DoneInfo } from "./project-done.ts";
import { importLookup, resolveLookup } from "./project-lut.ts";
import type { PosterState } from "./project-posters.ts";
import { providerRoute } from "./provider-routes.ts";
import { channelSyncRoute } from "./publishing/channel-sync.ts";
import { postCaptionsRoute } from "./publishing/post-captions.ts";
import { postWordsRoute } from "./publishing/post-words.ts";
import { scheduleRoute } from "./publishing/publish-schedule.ts";
import {
	copyRoute,
	hasDocument,
	isPublishError,
	plainPostId,
	postProjectFolder,
	publishFailure,
	publishFile,
	publishingRoute,
	videoChannelRoute,
} from "./publishing/publishing.ts";
import { browseRoute } from "./reference-browse.ts";
import { referenceRecord } from "./reference-record.ts";
import { linkHash, shelfRoute } from "./reference-shelf.ts";
import { remoteForbidden, tailnetOnly } from "./remote-access.ts";
import { type RenderCacheRequest, renderCacheRequest } from "./render-cache.ts";
import type { RouteContext } from "./route-context.ts";
import {
	type Body,
	checkOnArrival,
	ok,
	okNoStore,
	optString,
	parseBody,
	readActor,
	readBody,
	readCommands,
} from "./route-io.ts";
import { refreshSkillTemplates, skillRoute } from "./skill-routes.ts";
import { narrationVoice } from "./speech/narration-voice.ts";
import { SAMPLE_NAME, sampleDir } from "./speech/speech-sample-job.ts";
import { userReadingRoute } from "./speech/user-readings.ts";
import { voicePresetSampleRoute } from "./speech/voice-preset-samples.ts";
import { voicePresetIds, voicePresetRoute } from "./speech/voice-presets.ts";
import { voicePreviewRoute } from "./speech/voice-previews.ts";
import { voiceRoute } from "./speech/voice-routes.ts";
import { starterRoute } from "./starter-sounds.ts";
import {
	fillAlone,
	fillStyleReferences,
	startStyleOf,
} from "./style-references.ts";
import type { TailnetGrant } from "./tailnet-devices.ts";
import { fontVersion, pageFontPath, pageText } from "./text-layout.ts";
import { visualSearchRoute } from "./visual-search.ts";

/**
 * A project's summary with its 완료 / 진행 중 state (`done`, #2083), for a CapCut draft project the facts of 초안 삭제
 * (`capcut_trash`, #2084), the videos it came from (`sources`) and the 분석 프로젝트 marker (`analysis`, #2541); the
 * project itself knows nothing of its publish records or its marker. `done`, `published` and `analysisOf` are the
 * daemon's answers (`ProjectDone.snapshot`, `publishedSnapshot`, `ProjectAnalysisStore.snapshot`): a list reads the
 * files once.
 */
function decorateSummary(
	ctx: RouteContext,
	project: Project,
	done: DoneInfo,
	published: (path: string) => boolean,
	analysisOf: AnalysisOf,
	projectSummary: Json,
): Json {
	const trash = ctx.draftTrash.facts(project, published);
	const sources = projectSources(project.doc, linkHash);
	const analysis = analysisOf(project.doc);
	return {
		...(projectSummary as { [key: string]: Json }),
		done: { ...done },
		...(ctx.versions?.facts(project) ?? { versions: 0 }),
		...(trash ? { capcut_trash: { ...trash } } : {}),
		...(sources.length > 0
			? { sources: sources.map((source) => ({ ...source })) }
			: {}),
		...(analysis ? { analysis: { ...analysis } } : {}),
	};
}

type AnalysisOf = ReturnType<ProjectAnalysisStore["snapshot"]>;

function summaryOf(
	ctx: RouteContext,
	project: Project,
	done: DoneInfo,
	published: (path: string) => boolean,
	analysisOf: AnalysisOf,
): Json {
	return decorateSummary(
		ctx,
		project,
		done,
		published,
		analysisOf,
		project.summary(),
	);
}

function listSummaryOf(
	ctx: RouteContext,
	project: Project,
	done: DoneInfo,
	published: (path: string) => boolean,
	analysisOf: AnalysisOf,
): Json {
	return decorateSummary(
		ctx,
		project,
		done,
		published,
		analysisOf,
		project.listSummary(),
	);
}

function projectListResponse(
	req: Request,
	projects: readonly Json[],
): Response {
	const body = JSON.stringify({ ok: true, projects });
	const etag = `"${new Bun.CryptoHasher("sha256").update(body).digest("hex")}"`;
	const headers = {
		"cache-control": "private, max-age=0, must-revalidate",
		"content-type": "application/json;charset=utf-8",
		etag,
	};
	if (req.headers.get("if-none-match") === etag)
		return new Response(null, { status: 304, headers });
	return new Response(body, { headers });
}

/**
 * The picture of a video's card: its 프로젝트 포스터. A video made in CapCut has an empty document here, so its card shows
 * its last changed 영상 버전 instead (#2205).
 */
function videoPicture(ctx: RouteContext, project: Project, remote: boolean) {
	const poster = ctx.posters?.state(project) ?? {
		status: "none" as const,
		reason: "unsupported",
		message: "this daemon does not draw project posters",
	};
	// the remote address gets no file through a link it can write itself (project-versions.ts)
	if (remote || poster.status !== "none" || poster.reason !== "empty")
		return poster;
	const newest = ctx.versions?.list(project)[0];
	return (newest && ctx.versions?.picture(project, newest.id)) ?? poster;
}

/** A poster's answer: the JPEG, 202 while it is drawn, or 200 `poster: false` when there is none. */
function pictureResponse(
	req: Request,
	state:
		| PosterState
		| {
				readonly status: "none";
				readonly reason: string;
				readonly message: string;
		  },
): Response {
	if (state.status === "ready")
		return fileResponse(req, state.file, {
			cache: "private, max-age=31536000, immutable",
		});
	if (state.status === "pending")
		return Response.json(
			{ ok: true, ready: false, retry_ms: POSTER_RETRY_MS },
			{ status: 202, headers: { "cache-control": "no-store" } },
		);
	// Nothing to draw is an answer, not an error: the card keeps its
	// frame poster or blueprint cover, and the browser logs no failed load.
	return Response.json(
		{
			ok: true,
			poster: false,
			reason: state.reason,
			message: state.message,
		},
		{ headers: { "cache-control": "no-store" } },
	);
}

/** `summaryOf` for one project. */
function summaryWith(ctx: RouteContext, project: Project): Json {
	return summaryOf(
		ctx,
		project,
		ctx.done.of(project.dir),
		ctx.done.publishedSnapshot(),
		ctx.analysis.snapshot(),
	);
}

export type { RouteContext } from "./route-context.ts";

/**
 * A bundle is unpacked in memory (`Bun.Archive` reads it whole), so an uploaded one may not be larger than this; a
 * bigger body is refused with a named 413 instead of growing the daemon without bound. Media uploads are different:
 * they stream to disk (edit-routes.ts importRoute) and have no cap here.
 */
export const MAX_BUNDLE_IMPORT_BYTES = 1024 * 1024 * 1024;
/** The 새 판 of the open project `source`, asked for by its id or by a post published from it (#2673, #2725). */
async function newEdition(
	req: Request,
	ctx: RouteContext,
	local: boolean,
	source: Project,
	body: Body,
	/** Asked for by a post (#2793): that post's id, and the start window's conversation to take the words from. */
	by: { post?: string | undefined; conversation?: string } = {},
): Promise<Response> {
	// as for a language version: an edition of an analysis project would be an ordinary project with a stranger's
	// video and the full tools (#2541)
	if (ctx.analysis.mayBeAnalysis(source.id))
		throw apiError(
			409,
			"edition_of_analysis",
			"an analysis project holds no video of its own to make a new edition of (also refused while project-analysis.json in the data folder cannot be read)",
		);
	const name = optString(body, "name");
	const into = optString(body, "into");
	if (by.conversation !== undefined)
		refuseAnsweringWorkspace(ctx, by.conversation);
	const made = await createEdition(ctx.projects, source, {
		assetWorkspace: ctx.jobs.assetWorkspace,
		publishing: ctx.publishing.store,
		runningJob: () =>
			ctx.jobs.list(source).find((j) => !FINISHED.includes(j.status)),
		withoutDraftChanges: body.without_draft_changes === true,
		...(name !== undefined ? { name } : {}),
		...(into !== undefined
			? { into: clientPath(into) }
			: { projectsRoot: ctx.projectsRoot() }),
	});
	if (fromPage(req, local)) ctx.projects.openedInApp(made.project);
	const conversation = await talkAboutEdition(ctx, made.project.id, by);
	return ok({
		project: summaryWith(ctx, made.project),
		edition: made.report as unknown as Json,
		...(conversation ? { conversation } : {}),
	});
}

/**
 * `POST /api/projects/open` by `post` (#2793): the project a post was published from, on the list again when the person
 * had taken it off. The caller names no folder and no answer names one, but the opened project's summary.
 */
function openByPost(
	req: Request,
	ctx: RouteContext,
	local: boolean,
	body: Body,
): Response {
	const { post } = body;
	if (
		typeof post !== "string" ||
		!post ||
		[body.path, body.create, body.name].some((other) => other !== undefined)
	)
		throw apiError(
			400,
			"bad_request",
			'"post" is the post\'s address or its id (platform:videoId) and goes alone, without "path", "create" or "name"',
		);
	let folder: string;
	try {
		folder = postProjectFolder(ctx.publishing, ctx.projects.list(), post);
	} catch (error) {
		// the lookup is the 새 판's too, and refuses in its words
		if (
			error instanceof ApiError &&
			error.body.code === "edition_post_without_project"
		)
			throw apiError(
				409,
				"post_without_project",
				`no Fishcut project on this computer published "${post}", so there is nothing to open`,
			);
		throw error;
	}
	if (!hasDocument(folder))
		throw apiError(
			404,
			"post_project_missing",
			"the project that post was published from is gone (moved or deleted), so there is nothing to open",
		);
	try {
		return opened(req, ctx, local, ctx.projects.open(folder));
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		// the daemon's own words name the folder
		throw apiError(
			error.status,
			error.body.code,
			`the project that post was published from could not be opened (${error.body.code})`,
			{ retryable: error.body.retryable },
		);
	}
}

/** The answer of an open: what the window shows of a project it has now. */
function opened(
	req: Request,
	ctx: RouteContext,
	local: boolean,
	{ project, opened }: { project: Project; opened: boolean },
): Response {
	if (opened) void refreshOpenedProjectFacts([project], ctx.jobs.dataDir);
	if (fromPage(req, local)) ctx.projects.openedInApp(project);
	return ok({ opened, project: summaryWith(ctx, project) });
}

/** `FISHCUT_MAX_BUNDLE_BYTES` overrides it (tests). */
const bundleCap = (): number =>
	Number(process.env.FISHCUT_MAX_BUNDLE_BYTES) || MAX_BUNDLE_IMPORT_BYTES;

async function boundedBundle(req: Request): Promise<Uint8Array> {
	const tooBig = () =>
		apiError(
			413,
			"bundle_too_large",
			`an uploaded bundle may hold at most ${bundleCap()} bytes; give the bundle file's path ({"bundle": path}) for a bigger one`,
		);
	const declared = Number(req.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > bundleCap()) throw tooBig();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	if (req.body)
		for await (const chunk of req.body) {
			bytes += chunk.byteLength;
			if (bytes > bundleCap()) throw tooBig();
			chunks.push(chunk);
		}
	const out = new Uint8Array(bytes);
	let at = 0;
	for (const c of chunks) {
		out.set(c, at);
		at += c.byteLength;
	}
	return out;
}

/** The text table the page draws `doc` with and the fonts it loads first (GET text-layout, a dry run's text_layout). */
export function textLayoutAnswer(
	project: Project,
	doc: Project["doc"],
): { table: Json; fonts: Json } {
	const text = pageText(project, doc);
	return {
		table: text.table as unknown as Json,
		fonts: text.fonts.map((f) => ({
			family: f.family,
			weight: f.weight,
			url: `${pageFontPath(project.id, f)}?v=${f.version}`,
		})),
	};
}

/** The base the caller read the project at (glossary 기준 revision, #1889); undefined: the request has no condition. */
function readBaseRevision(body: Body): string | undefined {
	const base = optString(body, "base_revision");
	if (base !== undefined && !BASE_REVISION_PATTERN.test(base))
		throw apiError(
			400,
			"bad_request",
			'"base_revision" must be the `base_revision` of the project (GET /api/projects/:id) or of an apply answer',
		);
	return base;
}

/**
 * How a change of a draft project is written into its CapCut draft (`./fishcut capcut`'s `capcut` field: a backup
 * beside the draft, files to put in it). Only a client on this machine's socket may ask: it names files the daemon
 * reads and folders it writes. Anything else gets the screen's default (one backup per session in the project).
 */
function readDraftWrite(
	body: Body,
	local: boolean,
): DraftWriteRequest | undefined {
	const c = body.capcut;
	if (c === undefined) return undefined;
	if (!local)
		throw apiError(
			403,
			"forbidden",
			'"capcut" (draft write options) is only taken from a client on this machine',
		);
	if (typeof c !== "object" || c === null || Array.isArray(c))
		throw apiError(400, "bad_request", '"capcut" must be an object');
	const o = c as { [k: string]: Json };
	const backup = o.backup;
	if (
		backup !== undefined &&
		backup !== "next-to-draft" &&
		backup !== "project" &&
		backup !== "none"
	)
		throw apiError(
			400,
			"bad_request",
			'"capcut.backup" is next-to-draft, project or none',
		);
	const files: { rel: string; source: string }[] = [];
	if (o.files !== undefined) {
		if (!Array.isArray(o.files))
			throw apiError(400, "bad_request", '"capcut.files" must be a list');
		for (const f of o.files) {
			const x = f as { [k: string]: Json } | null;
			if (
				typeof x?.rel !== "string" ||
				typeof x.source !== "string" ||
				x.rel.split("/").includes("..") ||
				x.rel.startsWith("/")
			)
				throw apiError(
					400,
					"bad_request",
					'"capcut.files" entries are {rel, source} with rel inside the draft',
				);
			files.push({ rel: x.rel, source: x.source });
		}
	}
	const roots = o.cache_roots;
	if (
		roots !== undefined &&
		!(
			Array.isArray(roots) &&
			roots.every((r) => typeof r === "string" && r.startsWith("/"))
		)
	)
		throw apiError(
			400,
			"bad_request",
			'"capcut.cache_roots" is a list of absolute folders',
		);
	return {
		...(backup !== undefined ? { backup } : {}),
		...(typeof o.backup_dir === "string" ? { backupDir: o.backup_dir } : {}),
		...(files.length > 0 ? { files } : {}),
		...(roots !== undefined ? { cacheRoots: roots as string[] } : {}),
	};
}

/**
 * Whether a request to a draft project takes the project's turn (#1376), and whether it first asks which processes
 * have the draft open. Only the requests that change the history queue: apply, undo, redo, a drag (begin, update,
 * commit, cancel), re-import and a job's start. Anything that reads untrusted input at length (a font download, a
 * bundle, a language version, a new edition, the publishing copy, an upload) does not hold the turn. The body is read (bounded, and
 * kept for the handler) and checked before the turn is taken, so a slow or oversized body never holds the project.
 * A drag's begin, update and cancel, a dry run and re-import commit nothing to the draft and do not ask `lsof`.
 */
async function draftTurnOf(
	req: Request,
	project: Project,
	method: string,
	rest: readonly string[],
): Promise<{ lookup: boolean } | undefined> {
	if (method !== "POST" || !project.isDraft) return undefined;
	const route = rest.join("/");
	const drag = new Set(["gesture/begin", "gesture/update", "gesture/cancel"]);
	const commits = new Set(["apply", "undo", "redo", "gesture/commit", "jobs"]);
	if (!drag.has(route) && !commits.has(route) && route !== "draft/reimport")
		return undefined;
	const body = await readBody(req);
	if (route === "apply" && body.dry_run === true) return undefined;
	return { lookup: commits.has(route) };
}

/**
 * The cases of a judge request: `{cases: {[key]: Command[]}}`, at most `DRAFT_JUDGE_CASES`. A case that is not an
 * array of commands makes the whole request a 400, not a verdict.
 */
function readJudgeCases(body: Body): [string, Command[]][] {
	const cases = body.cases;
	if (typeof cases !== "object" || cases === null || Array.isArray(cases))
		throw apiError(
			400,
			"bad_request",
			'"cases" is required: an object of case key -> array of commands',
		);
	const entries = Object.entries(cases);
	if (entries.length > DRAFT_JUDGE_CASES)
		throw apiError(
			400,
			"bad_request",
			`at most ${DRAFT_JUDGE_CASES} cases in one request (${entries.length} sent)`,
		);
	for (const [key, commands] of entries)
		if (
			!Array.isArray(commands) ||
			!commands.every(
				(c) => typeof c === "object" && c !== null && !Array.isArray(c),
			)
		)
			throw apiError(
				400,
				"bad_request",
				`case ${JSON.stringify(key)} is not an array of commands`,
			);
	return entries as unknown as [string, Command[]][];
}

/**
 * One request to the daemon. `local`: it came on the Unix socket. `remote`: it came to the port with the remote
 * address's Host; the daemon has already checked it against the remote list (remote-access.ts), and the rows that
 * also read the body or query check it here.
 */
export async function route(
	req: Request,
	ctx: RouteContext,
	local: boolean,
	remote = false,
	/**
	 * The request comes from this computer: the Unix socket, or a window on the loopback port that no proxy and no
	 * public Origin sits in front of (`guard.ts` `isThisComputer`). A request on the port from anywhere else is false.
	 * Only what must never be done for a remote client or a phone (초안 삭제, #2084) asks for it; it is a stricter
	 * test than `remote` (a proxy header on the loopback Host is not remote, and is not this computer either).
	 */
	thisComputer: boolean = local,
	/**
	 * The proof of a tailnet device the Mac allowed for the AI 작업실 (tailnet-devices.ts, #2155): the daemon makes it
	 * before the request reaches here. A remote request for a tailnet row that arrives without it is refused here too, so
	 * a caller that forgets the check fails closed.
	 */
	grant?: TailnetGrant,
): Promise<Response> {
	try {
		if (remote && !grant) {
			const { pathname } = new URL(req.url);
			if (tailnetOnly(req.method, pathname))
				throw remoteForbidden(`${req.method} ${pathname}`);
		}
		if (grant) checkOnArrival(req, grant.check);
		if (ctx.voiceStore) {
			const voice = await voiceRoute(req, ctx.voiceStore);
			if (voice) return voice;
		}
		return await dispatch(req, ctx, local, remote, thisComputer, grant);
	} catch (error) {
		if (error instanceof ApiError) return errorResponse(error);
		// a request that needs a key while the keychain gives no answer (#2900); lists go on without it (`keyLook`)
		if (error instanceof KeyStoreError)
			return errorResponse(
				apiError(503, "keychain_unavailable", error.message, {
					retryable: true,
				}),
			);
		// the publishing data cannot be read: what a project or a job asks of it (올릴 채널, #2290) fails with that reason
		if (isPublishError(error)) return errorResponse(publishFailure(error));
		console.error("daemon request failed", {
			method: req.method,
			path: new URL(req.url).pathname,
			error: safeDiagnostic(error),
		});
		return errorResponse(
			apiError(
				500,
				"internal",
				"the daemon could not complete this request; check daemon.log and try again",
				{
					retryable: true,
				},
			),
		);
	}
}

export { refreshSkillTemplates } from "./skill-routes.ts";

async function dispatch(
	req: Request,
	ctx: RouteContext,
	local: boolean,
	remote: boolean,
	thisComputer: boolean,
	grant: TailnetGrant | undefined,
): Promise<Response> {
	const url = new URL(req.url);
	const parts = url.pathname.split("/").filter(Boolean);
	const method = req.method;
	const is = (m: string, ...path: string[]) =>
		method === m &&
		parts.length === path.length &&
		path.every((p, i) => p === "*" || p === parts[i]);

	if (is("GET", "health")) return Response.json(ctx.health());
	if (is("POST", "api", "render", "cache")) {
		if (!thisComputer) throw remoteForbidden("render cache");
		const body = (await parseBody(
			req,
			256 * 1024 * 1024,
		)) as unknown as RenderCacheRequest;
		const validOperation =
			body &&
			(["reserve", "publish", "cancel", "render_solid"] as const).includes(
				body.op,
			);
		const needsKey = body?.op !== "render_solid";
		if (
			!validOperation ||
			(needsKey && (typeof body.key !== "object" || body.key === null))
		)
			throw apiError(
				400,
				"bad_request",
				"render cache operation and key are required",
			);
		const answer = await renderCacheRequest(ctx.renderWorker, body);
		return Response.json(answer, { headers: { "cache-control": "no-store" } });
	}
	const shellRefusal = agentShellRefusal(req, parts);
	if (shellRefusal) throw shellRefusal;
	if (parts.join("/") === "api/agent/permission-mode") {
		if (remote || !thisComputer) throw remoteForbidden("permission mode");
		return defaultModeRoute(req, ctx.agent());
	}
	if (parts[0] === "api" && parts[1] === "agent" && parts[2] === "workspace") {
		// this computer, or a tailnet device the Mac allowed, for the rows remote-access.ts lists (#2520)
		if (!grant && (remote || !thisComputer))
			throw remoteForbidden("workspace agent");
		return workspaceAgentRoute(
			req,
			ctx,
			parts.slice(3).join("/"),
			thisComputer && !remote,
			refreshSkillTemplates,
			fromPage(req, local),
			grant,
		);
	}
	if (is("GET", "api", "agent", "activity")) return agentActivityRoute(ctx);
	const skills = await skillRoute(req, ctx, parts, local, remote, thisComputer);
	if (skills) return skills;
	if (is("GET", "api", "agent", "conversations")) {
		const conversations = [];
		for (const project of ctx.projects.list())
			conversations.push(...(await ctx.agent().conversations(project.id)));
		return Response.json(
			{
				ok: true,
				conversations: conversations.sort((a, b) =>
					b.updated_at.localeCompare(a.updated_at),
				),
			},
			{ headers: { "cache-control": "no-store" } },
		);
	}
	if (is("GET", "api", "external-agents")) {
		// 이 컴퓨터의 링크 상태라 Pi 공급자 읽기와 같은 호출자만 받는다. 링크를 읽기만 한다 (#2591)
		if (remote || !thisComputer) throw remoteForbidden("external agents");
		return Response.json(
			{
				ok: true,
				agents: externalAgentStates({
					home: process.env.HOME || homedir(),
					programRoot: PROGRAM_ROOT,
				}),
			},
			{ headers: { "cache-control": "no-store" } },
		);
	}
	if (
		is("GET", "api", "agent", "providers") ||
		is("POST", "api", "agent", "providers") ||
		(req.method === "DELETE" &&
			parts.length === 4 &&
			parts[0] === "api" &&
			parts[1] === "agent" &&
			parts[2] === "providers")
	) {
		// 목록 읽기는 이 컴퓨터의 소켓과 창만(원격 주소와 프록시를 거친 요청은 거절). 바꾸기는 소켓만 받는다.
		// 앱의 설정 화면은 main 프로세스가 묶은 CLI로 소켓에 보낸다 (#2464)
		if (remote || !thisComputer) throw remoteForbidden("Pi providers");
		if (is("GET", "api", "agent", "providers"))
			return Response.json(
				{ ok: true, providers: await ctx.agent().providers() },
				{ headers: { "cache-control": "no-store" } },
			);
		if (!local)
			throw apiError(
				403,
				"socket_only",
				`Pi providers are changed only on the Unix socket (the desktop app's settings screen, or \`${programCliName()} agent providers register|remove\`)`,
			);
		if (is("POST", "api", "agent", "providers")) {
			const body = await parseBody(req, 128 * 1024);
			const result = await ctx.agent().registerProvider(body);
			return Response.json(
				{ ok: true, ...result },
				{ headers: { "cache-control": "no-store" } },
			);
		}
		const providerId = parts[3];
		if (!providerId)
			throw apiError(400, "bad_params", "공급자 ID가 필요합니다.");
		const result = await ctx.agent().removeProvider(providerId);
		return Response.json(
			{ ok: true, ...result },
			{ headers: { "cache-control": "no-store" } },
		);
	}
	if (
		is("GET", "api", "agent", "sign-in") ||
		is("POST", "api", "agent", "sign-in") ||
		is("DELETE", "api", "agent", "sign-in")
	) {
		// A window starts and cancels an account sign-in too: it binds nothing without the address or the code, which stay
		// in the daemon and the browser it opens (pi-sign-in.ts, #2590)
		if (remote || !thisComputer) throw remoteForbidden("a model sign-in");
		return signInRoute(req, ctx.agent().signIn, local);
	}
	if (is("GET", "api", "agent", "claude-code")) {
		// the state of a program on this computer: read by the dialog that connects it (#2826), as the list of providers is
		if (remote || !thisComputer) throw remoteForbidden("Claude Code");
		return Response.json(
			{ ok: true, claude_code: await ctx.agent().claudeCode() },
			{ headers: { "cache-control": "no-store" } },
		);
	}
	const catalogReply = (catalog: PiAgentCatalog) =>
		Response.json(
			{
				ok: true,
				...(thisComputer && !remote
					? {
							...catalog,
							default_permission_mode: ctx.agent().permissions.modes.default,
						}
					: modelsElsewhere(catalog)),
			},
			{ headers: { "cache-control": "no-store" } },
		);
	if (is("GET", "api", "agent", "models"))
		return catalogReply(await ctx.agent().catalog());
	if (is("PUT", "api", "agent", "models", "default")) {
		const body = await parseBody(req, 2048);
		return catalogReply(await ctx.agent().setDefaultModel(body.model));
	}
	if (is("PUT", "api", "agent", "thinking", "default")) {
		const body = await parseBody(req, 2048);
		return catalogReply(
			await ctx.agent().setDefaultThinkingLevel(body.thinking_level),
		);
	}
	if (is("GET", "api", "commands"))
		return ok({ commands: ctx.describeCommands() });
	if (is("GET", "api", "job-types"))
		return ok({ job_types: ctx.jobs.describe() });
	// the export dialog's codec list: which codecs this machine's ffmpeg can make (export settings, #1145)
	if (is("GET", "api", "export", "options"))
		return ok({ codecs: codecAvailability() as unknown as Json });
	// 저장 위치 (#1164): a one-time grant for a folder the person picked, handed out on the socket only (the desktop
	// app's main process asks right after the native folder dialog); the window presents it as `folder_grant`
	if (is("POST", "api", "export", "folder-grants")) {
		if (!local)
			throw apiError(
				403,
				"socket_only",
				`a folder grant is only handed out on the Unix socket (the desktop app's folder picker, or \`${programCliName()} export-folder-grant\`)`,
			);
		const body = await readBody(req);
		const folder = optString(body, "folder");
		if (!folder?.startsWith("/"))
			throw apiError(400, "bad_params", '"folder" must be an absolute path');
		return ok({ ...ctx.folderGrants.grant(folder) });
	}
	// the 3D kit's modules as module.json says them, for the 3D cut fields of the inspector (#837); read on every
	// request so a module added or changed under packages/core/providers/visual/stage3d/kit shows without a restart
	if (is("GET", "api", "stage3d", "kit"))
		return ok({ kit: loadStage3dKit() as unknown as Json });
	if (is("GET", "api", "models")) {
		const capability = url.searchParams.get("capability");
		return ok({
			models: ctx
				.models()
				.filter(
					(m) => capability === null || m.capability === capability,
				) as unknown as Json,
		});
	}
	if (ctx.referenceDiscovery) {
		// 둘러보기 and 적어 둔 말 (#2837): this computer's window and the socket only
		const browsed = await browseRoute(
			method,
			parts,
			url,
			() => readBody(req),
			{
				discovery: ctx.referenceDiscovery,
				projects: ctx.projects,
				publisher: ctx.publishing,
				analysis: ctx.analysis,
			},
			{ socket: local, remote, thisComputer },
		);
		if (browsed !== undefined)
			return ok(browsed as unknown as { [key: string]: Json });
		// 레퍼런스 보관함 (#2827): this computer's window and the socket only
		const shelf = shelfRoute(
			method,
			parts,
			{
				discovery: ctx.referenceDiscovery,
				projects: ctx.projects,
				publisher: ctx.publishing,
				analysis: ctx.analysis,
				postPictures: ctx.postPictures,
			},
			{ socket: local, remote, thisComputer },
		);
		if (shelf !== undefined)
			return ok(shelf as unknown as { [key: string]: Json });
		// the picture file of a candidate is the one discovery answer that is not JSON
		const thumbnail = discoverThumbnail(req, parts, ctx.referenceDiscovery);
		if (thumbnail) return thumbnail;
		const rowPicture = datasetPicture(req, url, parts, ctx.referenceDiscovery, {
			socket: local,
			remote,
		});
		if (rowPicture) return rowPicture;
		if (
			!remote &&
			parts[1] === "discover" &&
			method === "POST" &&
			(parts[4] === "tag" || parts[4] === "untag")
		)
			refreshSkillTemplates(ctx.jobs.dataDir);
		const found = await discoverRoute(
			method,
			parts,
			url,
			() => readBody(req),
			ctx.referenceDiscovery,
			ctx.projects,
			(b) => readActor(b as Body, local ? "ai" : "human"),
			{ socket: local, remote },
		);
		if (found !== undefined)
			return ok(found as unknown as { [key: string]: Json });
	}
	if (ctx.voicePreviews) {
		const sample = await voicePreviewRoute(req, parts, ctx.voicePreviews);
		if (sample) return sample;
	}
	if (ctx.modelDownloads) {
		const download = await modelDownloadRoute(
			method,
			parts,
			ctx.modelDownloads,
		);
		if (download !== undefined) return ok(download as { [key: string]: Json });
	}
	if (ctx.discovery) {
		const discovered = await providerRoute(
			method,
			parts,
			() => readBody(req),
			ctx.discovery,
		);
		if (discovered !== undefined)
			return okNoStore(
				(remote ? withoutModelPaths(discovered) : discovered) as unknown as {
					[key: string]: Json;
				},
			);
	}
	if (ctx.audioSearch) {
		const found = await audioSearchRoute(req, parts, ctx.audioSearch);
		if (found instanceof Response) return found;
		if (found !== undefined) return ok(found);
	}
	if (ctx.visualSearch) {
		const found = await visualSearchRoute(req, parts, ctx.visualSearch);
		if (found instanceof Response) return found;
		if (found !== undefined) return ok(found);
	}
	try {
		const scheduled = scheduleRoute(method, parts, ctx.schedules);
		if (scheduled !== undefined)
			return ok(scheduled as { [key: string]: Json });
	} catch (error) {
		if (isPublishError(error)) return errorResponse(publishFailure(error));
		throw error;
	}
	const picture = ctx.postPictures.route(req, parts);
	if (picture) return picture;
	try {
		const synced = await channelSyncRoute(
			method,
			parts,
			async () => {
				const body = await readBody(req);
				return remote ? deviceSync(body) : body;
			},
			ctx.channelSync,
		);
		if (synced !== undefined) return ok(synced as { [key: string]: Json });
		const words = postWordsRoute(
			method,
			parts,
			url.searchParams,
			ctx.publishing,
			ctx.projects,
			local,
		);
		if (words !== undefined) return ok(words as { [key: string]: Json });
		const captions = postCaptionsRoute(
			method,
			parts,
			url.searchParams,
			ctx.publishing,
			ctx.projects,
			thisComputer && !remote,
		);
		if (captions !== undefined) return ok(captions as { [key: string]: Json });
		const published = await publishingRoute(
			method,
			parts,
			() => readBody(req),
			ctx.publishing,
			local,
			url.searchParams,
			() => ctx.projects.list(),
			thisComputer && !remote,
			() => voicePresetIds(ctx.voicePresets),
		);
		if (published !== undefined)
			return ok(
				(parts[2] === "metrics" && parts.length === 3
					? ctx.postPictures.withPictures(
							published as unknown as PublishingMetricsRead,
						)
					: published) as { [key: string]: Json },
			);
	} catch (error) {
		if (isPublishError(error)) return errorResponse(publishFailure(error));
		throw error;
	}
	// the API keys: names, state, source and the free connection check; a value goes in once (PUT) and never comes out
	const keyed = await keyRoute(
		method,
		parts,
		() => readBody(req),
		ctx.keys,
		local,
	);
	if (keyed !== undefined) return ok(keyed as { [key: string]: Json });
	// 내 프리셋 (glossary): the person's saved text styles, one store for the screen and the CLI
	const mine = await myPresetRoute(
		method,
		parts,
		() => readBody(req),
		ctx.myPresets,
	);
	if (mine !== undefined) return ok(mine as { [key: string]: Json });
	// 목소리 프리셋 (glossary): the shared ones and the person's own, one store for the screen, the CLI and the narration job
	const voicePresets = await voicePresetRoute(
		method,
		parts,
		() => readBody(req),
		ctx.voicePresets,
		ctx.models,
		(id) =>
			ctx.publishing.store
				.state()
				.channels.filter((c) => c.defaults?.voicePreset === id)
				.map((c) => c.name),
	);
	if (voicePresets !== undefined)
		return ok(voicePresets as { [key: string]: Json });
	const presetSample = await voicePresetSampleRoute(
		req,
		parts,
		ctx.voicePresetSamples,
	);
	if (presetSample) return presetSample;
	// 내 읽기 사전 (glossary): the readings a person sets for every video, one store for the screen, the CLI and the narration job
	const readings = await userReadingRoute(
		method,
		parts,
		() => readBody(req),
		ctx.userReadings,
	);
	if (readings !== undefined) return ok(readings as { [key: string]: Json });
	// 글자 조합 (glossary): the repository's text combos, inserted with text.insert_combo
	if (is("GET", "api", "text-combos"))
		return ok({ combos: TEXT_COMBOS as unknown as Json });
	// 그림체 프리셋 (glossary): the list the picker shows, and one preset's prompt composed with a scene (the same
	// imageStylePrompt the `image.generate` job and the CLI use; the desktop Codex panel cannot import it)
	if (is("GET", "api", "image-styles"))
		return ok({
			styles: IMAGE_STYLES.map((s) => ({
				id: s.id,
				label: s.label,
				label_en: s.label_en,
				palette: s.palette ?? null,
				swatches: s.swatches ?? [],
				// where the picker loads the preview picture from; null for a preset without one
				preview_url: imageStylePreviewFile(s.id)
					? `/api/image-styles/${s.id}/preview`
					: null,
			})) as unknown as Json,
		});
	if (is("GET", "api", "image-styles", "*", "preview")) {
		const file = imageStylePreviewFile(decodeURIComponent(parts[2] ?? ""));
		if (!file)
			throw apiError(404, "not_found", "this image style has no preview");
		return fileResponse(req, file, { cache: "no-cache" });
	}
	if (is("POST", "api", "image-styles", "prompt")) {
		const body = await readBody(req);
		const style = optString(body, "style");
		const scene = optString(body, "scene");
		if (!style)
			throw apiError(400, "bad_params", '"style" must be an image style id');
		if (scene === undefined || scene.trim() === "")
			throw apiError(400, "bad_params", '"scene" must be a non-empty text');
		try {
			return ok({ style, prompt: imageStylePrompt(style, scene) });
		} catch (error) {
			if (error instanceof ImageStyleError)
				throw apiError(400, "bad_params", error.message);
			throw error;
		}
	}
	// 기본 소리 묶음 (starter-sounds.ts): the one-time question's answer and how many of its sounds are here
	const starter = starterRoute(
		method,
		parts,
		() => readBody(req),
		ctx.jobs.dataDir,
	);
	if (starter !== undefined) return ok(await starter);
	const libraryDirs = libraryDirsOf(ctx.jobs.dataDir);
	if (is("GET", "api", "library", "audio")) {
		// The 오디오 tool's list (music and sound effects): the shared indexes, then 내 라이브러리.
		// `install` is how this daemon's program folder spells the install command (#2278), shown by the screen as it is
		return ok({
			sounds: listLibrarySounds(libraryDirs) as unknown as Json,
			install: libraryInstallHint(),
		});
	}
	if (is("GET", "api", "library", "audio", "*")) {
		// Always 200: a sound the index does not list (a public export has no index) is just not available.
		const id = decodeURIComponent(parts[3] ?? "");
		const sound = findLibrarySound(id, libraryDirs);
		return ok({
			id,
			listed: sound !== undefined,
			kind: sound?.kind ?? "",
			name: sound?.name ?? id,
			available: !!sound?.file,
			file_name: sound?.file_name ?? "",
			url: sound?.file
				? `/api/library/audio/${encodeURIComponent(sound.id)}/file`
				: null,
		});
	}
	if (is("GET", "api", "library", "audio", "*", "file")) {
		const sound = findLibrarySound(
			decodeURIComponent(parts[3] ?? ""),
			libraryDirs,
		);
		if (!sound?.file)
			throw apiError(
				404,
				"library_missing",
				`"${parts[3] ?? ""}" is not on this machine (packages/core/library/README.md); install the shared audio pack with ${libraryInstallAdvice()}`,
			);
		return fileResponse(req, sound.file);
	}

	if (is("GET", "api", "capcut-luts", "file")) {
		// A colour lookup (필터, LUT) from this Mac's own CapCut files, found by its path under CapCut's User Data folder.
		// Only a .cube, .png or .vf inside those folders answers; nothing is copied. The remote address reads only a
		// lookup an open document names (#2093).
		const rel = url.searchParams.get("path") ?? "";
		if (
			remote &&
			!ctx.projects.list().some((p) => documentLutPaths(p.doc).includes(rel))
		)
			throw remoteForbidden("a colour lookup no open project uses");
		const file = resolveLutFile(rel);
		if (!file)
			throw apiError(
				404,
				"not_found",
				`no colour lookup "${rel}" in this Mac's CapCut files`,
			);
		return fileResponse(req, file);
	}

	if (is("POST", "api", "shutdown")) {
		if (!local)
			throw apiError(
				403,
				"socket_only",
				"shutdown is only accepted on the Unix socket",
			);
		// `if_idle` (#1014): a client that found a daemon of a different build of its own program folder stops it only when nothing would be cut short;
		// checked here, in the same turn as the shutdown, so a job submitted since the client's /health still wins.
		// `if_free` (#2509) is fishcut.app's: open windows do not hold it, work does.
		const body = await readBody(req);
		if (body.if_idle === true || body.if_free === true) {
			const activity = ctx.activity();
			if (body.if_idle === true ? !isIdle(activity) : hasWork(activity))
				throw apiError(
					409,
					"daemon_busy",
					`the daemon is busy (${describeActivity(activity)}); it keeps running`,
					{ retryable: true, details: { ...activity } },
				);
		}
		ctx.shutdown();
		return ok({ stopping: true, pid: process.pid });
	}

	// One stream per open window (#1014): it counts as activity, so a CLI does not restart the daemon under a
	// window (its session ends and the window dies). A phone's page connects again by itself and does not (#2509). Its
	// hello carries the daemon's build for the page's banner.
	if (is("GET", "api", "presence")) {
		const feed = presenceEventFeed(ctx, remote);
		return sseResponse(req, feed.hello, feed.subscribe);
	}

	if (is("GET", "api", "launch-url")) {
		if (!local)
			throw apiError(
				403,
				"socket_only",
				"the launch URL is only handed out on the Unix socket",
			);
		return ok({ url: ctx.launchUrl(), public_url: ctx.publicUrl() ?? null });
	}

	if (is("POST", "api", "projects", "new-folder")) {
		if (!local)
			throw apiError(
				403,
				"socket_only",
				"project folder preparation needs the local socket",
			);
		const body = await readBody(req);
		const path = optString(body, "path");
		return ok({
			path:
				path === undefined
					? ctx.projects.newFolder(optString(body, "name"), ctx.projectsRoot())
					: ctx.projects.writablePath(clientPath(path)),
		});
	}
	if (is("GET", "api", "projects")) {
		const snapshots = ctx.done.snapshots();
		const analysisOf = ctx.analysis.snapshot();
		return projectListResponse(
			req,
			ctx.projects
				.list()
				.map((p) =>
					listSummaryOf(
						ctx,
						p,
						snapshots.done(p.dir),
						snapshots.published,
						analysisOf,
					),
				),
		);
	}
	// a new project, or the 분석 프로젝트 of a link (#2541): made on this computer; a tailnet device it allowed makes one by
	// its name alone (#2717)
	if (is("POST", "api", "projects")) {
		if (remote ? !grant : !thisComputer)
			throw remoteForbidden("making a project");
		const body = await readBody(req);
		const asked = remote
			? deviceProject(body)
			: { name: optString(body, "name"), analysis: body.analysis };
		const { created, opened, project } = createProject(ctx, asked);
		if (fromPage(req, local)) ctx.projects.openedInApp(project);
		return ok({ created, opened, project: summaryWith(ctx, project) });
	}
	// 새 판 of the project a post was published from (#2725): the caller names the post, the publish record the folder
	if (is("POST", "api", "projects", "edition")) {
		if (remote || !thisComputer) throw remoteForbidden("making a project");
		const body = await readBody(req);
		const post = optString(body, "post");
		if (!post)
			throw apiError(
				400,
				"bad_request",
				'"post" is required: the post\'s address or its id (platform:videoId)',
			);
		const { conversation } = body;
		if (
			conversation !== undefined &&
			(typeof conversation !== "string" || !validConversation(conversation))
		)
			throw apiError(400, "bad_params", "대화 ID를 확인해 주세요.");
		const folder = postProjectFolder(ctx.publishing, ctx.projects.list(), post);
		if (!hasDocument(folder))
			throw apiError(
				404,
				"edition_source_missing",
				`the project that post was published from is gone (${folder}); put it back, or give a post of another project of this video`,
			);
		const by = {
			post: plainPostId(ctx.publishing, ctx.projects.list(), post),
			...(conversation === undefined ? {} : { conversation }),
		};
		// a source that was not open is closed again: a video the person took off the list does not come back
		return ctx.projects.lend(folder, (source) =>
			newEdition(req, ctx, local, source, body, by),
		);
	}
	if (is("POST", "api", "projects", "open")) {
		const body = await readBody(req);
		if (body.post !== undefined) {
			// a folder the publish record names, listed or not: this computer only (#2793)
			if (remote || !thisComputer)
				throw remoteForbidden("opening a project by its post");
			return openByPost(req, ctx, local, body);
		}
		const path = optString(body, "path");
		const name = optString(body, "name");
		const create = body.create === true;
		// the remote address only marks a listed project opened (a card tap); it names no new folder (#2093)
		if (
			remote &&
			(create ||
				name !== undefined ||
				!ctx.projects.list().some((p) => p.dir === path))
		)
			throw remoteForbidden(
				"opening a folder that is not in the project list, or making one,",
			);
		if (!path) {
			if (!create)
				throw apiError(
					400,
					"bad_request",
					'"path" is required to open a project (create: true without a path makes one in the default folder)',
				);
			const { project, opened } = createWorkspaceProject(ctx, name);
			if (fromPage(req, local)) ctx.projects.openedInApp(project);
			return ok({ opened, project: summaryWith(ctx, project) });
		}
		return opened(
			req,
			ctx,
			local,
			ctx.projects.open(clientPath(path), {
				create,
				...(name !== undefined ? { name } : {}),
			}),
		);
	}

	// The draft project of a `./fishcut capcut` edit (#1481): the daemon names its folder from the draft, starts its
	// history over when it no longer describes the draft, and opens it. The client names the draft that later applies
	// write, so like apply's `capcut` options it is taken on the Unix socket only.
	if (is("POST", "api", "capcut", "draft-project")) {
		if (!local)
			throw apiError(
				403,
				"socket_only",
				`a CapCut draft project is only started on the Unix socket (${programCliName()} capcut)`,
			);
		const body = await readBody(req);
		const draft = optString(body, "draft");
		const source = optString(body, "source");
		if (!draft || !source)
			throw apiError(
				400,
				"bad_request",
				'"draft" (the draft folder the edit writes) and "source" (the draft it reads) are required',
			);
		const roots = body.cache_roots;
		if (
			roots !== undefined &&
			!(
				Array.isArray(roots) &&
				roots.every((r) => typeof r === "string" && r.startsWith("/"))
			)
		)
			throw apiError(
				400,
				"bad_request",
				'"cache_roots" is a list of absolute folders',
			);
		const target = clientPath(draft);
		// the draft is the one it reads, or a new folder of a `--out` edit: never a file, never in a missing folder
		if (
			existsSync(target)
				? !statSync(target).isDirectory()
				: !existsSync(dirname(target))
		)
			throw apiError(
				400,
				"bad_request",
				`"draft" must be a draft folder or a new folder in an existing one: ${target}`,
			);
		const { project, opened, started } = await openDraftProject(
			ctx.projects,
			ctx.jobs.dataDir,
			{
				draft: target,
				source: clientPath(source),
				...(roots !== undefined ? { cacheRoots: roots as string[] } : {}),
			},
		);
		if (opened) void refreshOpenedProjectFacts([project], ctx.jobs.dataDir);
		return ok({
			opened,
			started,
			project: summaryWith(ctx, project),
		});
	}

	// `./fishcut capcut cover set` (#1516): the CLI makes the picture, the daemon writes it into the draft under the
	// draft's edit lock (draft-cover.ts). The client names the draft, the picture and the backup folder, so like
	// draft-project it is taken on the Unix socket only.
	if (is("POST", "api", "capcut", "draft-cover")) {
		if (!local)
			throw apiError(
				403,
				"socket_only",
				`a CapCut draft's cover is only written on the Unix socket (${programCliName()} capcut cover set)`,
			);
		const body = await readBody(req);
		const draft = optString(body, "draft");
		const cover = optString(body, "cover");
		const readStamp = optString(body, "read_stamp");
		if (!draft || !cover || !readStamp)
			throw apiError(
				400,
				"bad_request",
				'"draft" (the draft folder), "cover" (the JPEG to write) and "read_stamp" (the draft as read) are required',
			);
		const target = optString(body, "target");
		const backupDir = optString(body, "backup_dir");
		const coverFile = clientPath(cover);
		if (!looksLikeJpeg(coverFile))
			throw apiError(
				400,
				"bad_request",
				`"cover" must be a JPEG file: ${coverFile}`,
			);
		const result = await writeDraftCover(ctx.projects, ctx.jobs.dataDir, {
			draft: clientPath(draft),
			cover: coverFile,
			readStamp,
			...(target !== undefined ? { target: clientPath(target) } : {}),
			...(backupDir !== undefined ? { backupDir: clientPath(backupDir) } : {}),
		});
		return ok({
			target: result.target,
			backup: result.backup,
			verified: result.verified,
		});
	}

	if (is("POST", "api", "bundles", "import")) {
		// a bundle path in JSON (CLI), or the bundle's bytes as the body with ?into= (the screen's file picker)
		const json = (req.headers.get("content-type") ?? "").includes("json");
		let bundle: string | Uint8Array;
		let into: string | undefined;
		if (json) {
			const body = await readBody(req);
			const path = optString(body, "bundle");
			if (!path)
				throw apiError(
					400,
					"bad_request",
					'"bundle" (a bundle file path) is required',
				);
			bundle = clientPath(path);
			into = optString(body, "into");
		} else {
			bundle = await boundedBundle(req);
			if (bundle.byteLength === 0)
				throw apiError(400, "bad_request", "the body must be a bundle file");
			into = url.searchParams.get("into") ?? undefined;
		}
		const { project, result } = await importBundle(ctx.projects, {
			assetWorkspace: ctx.jobs.assetWorkspace,
			bundle,
			keepMarker: (made, marker) => keepImportedMarker(ctx, made, marker),
			...(into
				? { into: clientPath(into) }
				: { projectsRoot: ctx.projectsRoot() }),
		});
		if (fromPage(req, local)) ctx.projects.openedInApp(project);
		return ok({
			opened: true,
			project: summaryWith(ctx, project),
			bundle: result as unknown as Json,
		});
	}

	if (parts[0] === "api" && parts[1] === "projects" && parts[2]) {
		let id: string;
		try {
			id = decodeURIComponent(parts[2]);
		} catch {
			throw apiError(400, "bad_params", "the project ID is not valid");
		}
		const project = ctx.projects.get(id);
		const rest = parts.slice(3);
		const at = (m: string, ...path: string[]) =>
			method === m &&
			rest.length === path.length &&
			path.every((p, i) => p === rest[i]);

		if (at("POST", "giphy", "search") || at("POST", "giphy", "import")) {
			const body = await parseBody(req, 4096);
			if (rest[1] === "search") {
				if (
					typeof body.query !== "string" ||
					(body.limit !== undefined && typeof body.limit !== "number")
				)
					throw apiError(
						400,
						"bad_params",
						"Supply a text query and an optional numeric limit.",
					);
				return ok(
					await ctx.giphy.search(project, body.query, body.limit, req.signal),
				);
			}
			if (
				typeof body.id !== "string" ||
				(body.seconds !== undefined && typeof body.seconds !== "number")
			)
				throw apiError(
					400,
					"bad_params",
					"Supply a GIPHY candidate ID and an optional duration in seconds.",
				);
			return ok(
				await ctx.giphy.import(
					project,
					body.id,
					body.seconds === undefined
						? undefined
						: Math.round(body.seconds * 1_000_000),
					req.signal,
				),
			);
		}

		if (
			!remote &&
			((method === "POST" &&
				(rest[0] === "apply" || rest[0] === "jobs" || rest[0] === "agent")) ||
				rest[0] === "style-check")
		)
			refreshSkillTemplates(ctx.jobs.dataDir);
		if (rest[0] === "agent")
			return projectAgentRoute(
				req,
				ctx,
				project,
				rest.join("/"),
				grant?.check,
				grant?.access,
				thisComputer && !remote ? ctx.jobs.dataDir : undefined,
				thisComputer && !remote,
				// a language version (#2175) is a new project: a device the Mac allowed starts one as well (#2614)
				(thisComputer && !remote) || grant !== undefined,
				fromPage(req, local),
			);

		const handle = async (): Promise<Response | undefined> => {
			// a remote upload asks the grant again for every chunk; without one it is refused (route() checks first)
			const remoteAccess = remote
				? (grant?.check ??
					(() => {
						throw remoteForbidden(`${req.method} ${url.pathname}`);
					}))
				: undefined;
			const edited = await editRoute(
				req,
				ctx,
				project,
				rest,
				local,
				remoteAccess,
			);
			if (edited) return edited;
			if (at("GET"))
				return ok({
					project: summaryWith(ctx, project),
					doc: project.doc as unknown as Json,
				});
			if (at("GET", "events")) return eventStream(project, req, remote);
			if (at("POST", "bundle")) {
				const body = await readBody(req);
				const out = optString(body, "out");
				const result = await exportBundle(
					project,
					out !== undefined ? clientPath(out) : undefined,
					ctx.analysis.of(project.id),
				);
				return ok({ bundle: result as unknown as Json });
			}
			if (at("POST", "language-version")) {
				// An analysis project holds a stranger's video and no video of its own. A version of it would be an
				// ordinary project with the same content and the full tools (#2541). `create --from`, from the CLI and
				// from the chat, ends here too.
				if (ctx.analysis.mayBeAnalysis(project.id))
					throw apiError(
						409,
						"language_version_of_analysis",
						"an analysis project holds no video to make a language version of (also refused while project-analysis.json in the data folder cannot be read)",
					);
				const body = await readBody(req);
				const language = optString(body, "language");
				if (!language)
					throw apiError(400, "bad_request", '"language" is required (ko, en)');
				const name = optString(body, "name");
				const into = optString(body, "into");
				const made = await createLanguageVersion(ctx.projects, project, {
					assetWorkspace: ctx.jobs.assetWorkspace,
					language,
					...(name !== undefined ? { name } : {}),
					...(into !== undefined
						? { into: clientPath(into) }
						: { projectsRoot: ctx.projectsRoot() }),
				});
				return ok({
					opened: true,
					project: summaryWith(ctx, made.project),
					language_version: made.report as unknown as Json,
				});
			}
			if (at("POST", "edition"))
				return newEdition(req, ctx, local, project, await readBody(req));
			if (at("GET", "language-check")) {
				const language =
					url.searchParams.get("language") ?? project.doc.language;
				if (!language)
					throw apiError(
						400,
						"bad_request",
						"the document has no language; give ?language=ko or en",
					);
				const revision = project.revision;
				try {
					return ok({
						revision,
						check: languageCheck(project.doc, language) as unknown as Json,
					});
				} catch (error) {
					if (error instanceof LanguageVersionError)
						throw apiError(400, error.code, error.message);
					throw error;
				}
			}
			// 기본 소리 (default-sounds.ts): the music and the card's sound this video's frame gets, and whether they are here
			if (at("GET", "default-sounds"))
				return ok(defaultSounds(project.doc, ctx.jobs.dataDir));
			if (at("GET", "style-check")) {
				// without ?style: the style the document was started with (doc.style), else the one style that fits the document's frame (canvas -> explainer); none or several
				// (letterbox has four) -> style_not_found, the caller passes ?style=
				const own = frameOfDocument(project.doc);
				const fitting = STYLES.filter(
					(s) => !own || styleFrames(s).includes(own.id),
				);
				const id =
					url.searchParams.get("style") ??
					styleOfDocument(project.doc)?.id ??
					(fitting.length === 1 ? fitting[0]?.id : undefined);
				const style =
					id === undefined
						? undefined
						: id === project.doc.style
							? styleOfDocument(project.doc)
							: (findStyle(id, own?.id) ?? findStyle(id));
				// the document's own frame when the style fits it (explainer on fullscreen), else the style's default
				const frame =
					style &&
					(own && styleFrames(style).includes(own.id)
						? own
						: findFrame(style.frame));
				if (!style || !frame)
					throw apiError(
						404,
						"style_not_found",
						id === undefined
							? project.doc.frame !== undefined && !own
								? `no style given and the document's frame "${project.doc.frame}" no longer exists (it was removed or renamed), so no style is known to fit it; pass style= (known: ${STYLES.map((f) => f.id).join(", ")})`
								: `no style given and ${fitting.length} styles fit frame "${own?.id ?? "none"}"; pass style= (known: ${STYLES.map((f) => f.id).join(", ")})`
							: `style "${id}" does not exist (known: ${STYLES.map((f) => f.id).join(", ")})`,
					);
				const revision = project.revision;
				// the subtitle boxes are laid out with the project's fonts, as the export does (#2302); a font the
				// project lacks is reported by the check's own items, it does not fail this route
				const text = fontLayouter(scanFonts(fontDirs(project.dir))).layouter;
				return ok({
					revision,
					report: checkStyle(project.doc, style, frame, {
						text,
					}) as unknown as Json,
				});
			}
			if (at("GET", "text-layout")) {
				// Read the document once: an edit between the two reads would pair a table with the wrong revision.
				const revision = project.revision;
				const doc = project.doc;
				return ok({
					revision,
					// the font families a text can pick (the inspector's 글꼴): the project's fonts/, then the library's
					families: [
						...new Set(scanFonts(fontDirs(project.dir)).map((f) => f.family)),
					].sort(),
					// those of them the library has: the inspector never offers these as online fonts (font-import.ts)
					library_families: [
						...new Set(scanFonts([LIBRARY_FONTS]).map((f) => f.family)),
					].sort(),
					...textLayoutAnswer(project, doc),
				});
			}
			if (at("POST", "luts", "import")) {
				const cube = optString(await readBody(req), "cube");
				if (!cube) throw apiError(400, "bad_params", "Expected a .cube table");
				return ok({ path: importLookup(project.dir, cube) });
			}
			if (at("GET", "luts", "file")) {
				const rel = url.searchParams.get("path") ?? "";
				const file = documentLutPaths(project.doc).includes(rel)
					? resolveLookup(project.dir, rel)
					: undefined;
				if (!file)
					throw apiError(
						404,
						"not_found",
						"This project colour lookup is unavailable.",
					);
				return fileResponse(req, file);
			}
			if (at("POST", "fonts", "import")) {
				// an online font (glossary 온라인 글꼴) by catalogue id and weight; the daemon picks the URL (font-import.ts)
				const body = await readBody(req);
				const sourceId = optString(body, "source_id");
				const weight = body.weight;
				if (!sourceId || typeof weight !== "number")
					throw apiError(
						400,
						"bad_params",
						'font import needs "source_id" (fishcut fonts) and a numeric "weight"',
						{ next: ["fonts"] },
					);
				try {
					const font = await importFont(project.dir, sourceId, weight);
					return ok({
						font: {
							source_id: font.source_id,
							family: font.family,
							weight: font.weight,
							downloaded: font.downloaded,
						},
						families: [
							...new Set(scanFonts(fontDirs(project.dir)).map((f) => f.family)),
						].sort(),
					});
				} catch (error) {
					if (!(error instanceof FontImportError)) throw error;
					const [status, code, retryable] = {
						unknown_font: [404, "not_found", false],
						bad_weight: [400, "bad_params", false],
						font_exists: [409, "font_exists", false],
						download: [502, "font_download_failed", true],
					}[error.code] as [number, string, boolean];
					throw apiError(status, code, error.message, {
						retryable,
						...(error.code === "download" ? {} : { next: ["fonts"] }),
					});
				}
			}
			if (method === "GET" && rest.length === 3 && rest[0] === "fonts") {
				const family = decodeURIComponent(rest[1] ?? "");
				const weight = Number(rest[2]);
				const font = Number.isFinite(weight)
					? pickFont(scanFonts(fontDirs(project.dir)), family, weight)
					: undefined;
				const version = url.searchParams.get("v");
				if (!font || (version !== null && version !== fontVersion(font.file)))
					throw apiError(404, "not_found", `no font for ${family} ${rest[2]}`);
				return fileResponse(req, font.file, { cache: "public, max-age=3600" });
			}
			// 프로젝트 포스터 (#1957): one real frame of the committed document, made on the first ask (project-posters.ts)
			if (at("GET", "poster")) {
				return pictureResponse(req, videoPicture(ctx, project, remote));
			}
			// 영상 버전 (#2205): the CapCut drafts this video is linked to that are there now (project-versions.ts); reads only
			if (at("GET", "versions"))
				return ok({
					versions: (ctx.versions?.list(project) ?? []) as unknown as Json,
				});
			if (
				method === "GET" &&
				rest.length === 3 &&
				rest[0] === "versions" &&
				rest[2] === "picture"
			) {
				const picture = ctx.versions?.picture(
					project,
					decodeURIComponent(rest[1] ?? ""),
				);
				if (!picture)
					throw apiError(404, "not_found", `no version "${rest[1]}" here`);
				return pictureResponse(req, picture);
			}
			// 버전 열기 (#2216): the version's CapCut draft as its draft project, for the editor. The window names a version,
			// never a path; opening writes nothing into the draft folder (edits follow the draft project's own rules).
			if (
				method === "POST" &&
				rest.length === 3 &&
				rest[0] === "versions" &&
				rest[2] === "open"
			) {
				// the remote address can write a draft link, so only this computer follows one to a draft
				if (!thisComputer)
					throw apiError(
						403,
						"version_open_local_only",
						"a version is only opened from this computer (the Unix socket or the window on this computer)",
					);
				const versionId = decodeURIComponent(rest[1] ?? "");
				const draft = ctx.versions?.draft(project, versionId);
				if (!draft)
					throw apiError(404, "not_found", `no version "${rest[1]}" here`);
				// a project imported from the draft and changed after it holds the version's last state (#2250)
				const copy = ctx.versions?.importedCopy(
					ctx.projects.list(),
					versionId,
					draft,
				);
				if (copy) {
					copy.markOpened();
					if (fromPage(req, local)) ctx.projects.openedInApp(project, copy);
					return ok({
						opened: false,
						started: false,
						project: summaryWith(ctx, copy),
					});
				}
				const version = await openDraftProject(ctx.projects, ctx.jobs.dataDir, {
					draft,
					source: draft,
				});
				if (version.opened)
					void refreshOpenedProjectFacts([version.project], ctx.jobs.dataDir);
				// the video too: a draft project is not kept for the next daemon (#2656)
				if (fromPage(req, local))
					ctx.projects.openedInApp(project, version.project);
				return ok({
					opened: version.opened,
					started: version.started,
					project: summaryWith(ctx, version.project),
				});
			}
			if (method === "GET" && rest.length === 2 && rest[0] === "media")
				return mediaResponse(
					req,
					project,
					decodeURIComponent(rest[1] ?? ""),
					join(ctx.jobs.dataDir, "cache", "derived"),
					url.searchParams.get("sound") === "1",
				);
			// which voice would read the narration, and why (#2290)
			if (ctx.discovery && at("GET", "speech", "voice"))
				return ok(
					narrationVoice(
						ctx.discovery.set,
						project,
						url.searchParams,
						ctx.voicePresets,
						ctx.publishing.store,
					),
				);
			// 시험 듣기 (#1623): the audio a `speech.sample` job wrote under the data folder; reads only, no document
			if (
				method === "GET" &&
				rest.length === 2 &&
				rest[0] === "speech-samples"
			) {
				const name = decodeURIComponent(rest[1] ?? "");
				const file = SAMPLE_NAME.test(name)
					? join(sampleDir(ctx.jobs.dataDir), name)
					: undefined;
				if (!file || !existsSync(file))
					throw apiError(404, "not_found", `no speech sample "${name}"`);
				return fileResponse(req, file);
			}
			if (
				method === "GET" &&
				rest.length === 4 &&
				rest[0] === "media" &&
				rest[2] === "stems"
			)
				return stemResponse(
					req,
					project,
					decodeURIComponent(rest[1] ?? ""),
					decodeURIComponent(rest[3] ?? ""),
				);
			// 분석 기록 (#1423): the typed reading of the reference's rea-video 분석 묶음; reads only, writes nothing
			if (
				method === "GET" &&
				rest.length === 3 &&
				rest[0] === "references" &&
				rest[2] === "analysis-record"
			) {
				const { record } = referenceRecord(
					project,
					decodeURIComponent(rest[1] ?? ""),
				);
				return ok({ record: record as unknown as Json });
			}
			// 살펴본 컷 (#2542): the first frame of one 컷 of the reference's 분석 묶음; reads only
			if (
				method === "GET" &&
				rest.length === 4 &&
				rest[0] === "references" &&
				rest[2] === "cuts"
			)
				return cutPictureResponse(
					project,
					decodeURIComponent(rest[1] ?? ""),
					rest[3] ?? "",
				);
			// 원곡 기록 (#1428): what `reference.bgm` kept for the reference; reads only
			if (
				method === "GET" &&
				rest.length === 3 &&
				rest[0] === "references" &&
				rest[2] === "bgm"
			) {
				const id = decodeURIComponent(rest[1] ?? "");
				const asset = findAsset(project.doc, id);
				if (asset?.kind !== REFERENCE_KIND)
					throw apiError(404, "not_found", `reference "${id}" does not exist`);
				let text: string;
				try {
					text = readFileSync(join(project.dir, bgmRecordPath(id)), "utf8");
				} catch (error) {
					// only a file that is not there means "no record yet"; another error must not send the person to make it again
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
					throw apiError(
						404,
						"no_bgm_record",
						`reference "${id}" has no 원곡 record; run reference bgm ${id}`,
						{ next: ["reference", "bgm", id] },
					);
				}
				const record = parseBgmRecord(text);
				if (!record)
					throw apiError(
						422,
						"bad_bgm_record",
						`the 원곡 record of ${id} is not readable; run reference bgm ${id} again`,
						{ next: ["reference", "bgm", id] },
					);
				return ok({ record: record as unknown as Json });
			}
			// 파일 위치 열기 (#1168): the file's absolute path, for the desktop app to show it in Finder
			if (
				method === "GET" &&
				rest.length === 3 &&
				rest[0] === "media" &&
				rest[2] === "path"
			)
				return ok({
					path: assetFile(project, decodeURIComponent(rest[1] ?? "")).path,
				});
			if (
				method === "GET" &&
				rest.length === 3 &&
				rest[0] === "media" &&
				rest[2] === "peaks"
			)
				return peaksResponse(
					ctx,
					project,
					decodeURIComponent(rest[1] ?? ""),
					url.searchParams.get("wait"),
				);
			if (at("POST", "done")) {
				const body = await readBody(req);
				const state = body.state;
				if (state !== "done" && state !== "active" && state !== "auto")
					throw apiError(
						400,
						"bad_params",
						'"state" must be "done" (완료로 옮기기), "active" (진행 중으로 되돌리기) or "auto" (the person\'s value cleared)',
					);
				try {
					ctx.done.set(project.dir, state);
				} catch (error) {
					throw apiError(
						500,
						"done_not_saved",
						`the project's 완료 / 진행 중 value could not be saved: ${safeDiagnostic(error)}`,
					);
				}
				return ok({ project: summaryWith(ctx, project) });
			}
			// 초안 삭제 (#2084): a finished CapCut draft folder to the Trash. Never for a remote client or a phone, and the
			// move needs `confirm: true` in the body; the GET only says whether it would be moved now (draft-trash.ts).
			if (at("GET", "capcut-trash") || at("POST", "capcut-trash")) {
				if (!thisComputer)
					throw apiError(
						403,
						"draft_trash_local_only",
						"a CapCut draft is only moved to the Trash from this computer (the Unix socket or the window on this computer)",
					);
				if (method === "GET")
					return ok({
						trash: (await ctx.draftTrash.check(project)) as unknown as Json,
					});
				const body = await readBody(req);
				if (body.confirm !== true)
					throw apiError(
						400,
						"draft_trash_confirm_required",
						'moving a CapCut draft to the Trash needs {"confirm": true}; the person confirms each draft',
					);
				const trashed = await ctx.draftTrash.run(project);
				return ok({
					trashed: { ...trashed },
					project: summaryWith(ctx, project),
				});
			}
			if (at("POST", "close")) {
				if (ctx.agentRunning(project.id))
					throw apiError(
						409,
						"pi_agent_busy",
						"cancel the active agent turn before closing the project",
						{ retryable: true },
					);
				ctx.analysis.seenAt(project.id, project.dir);
				ctx.projects.close(project.id);
				return ok({ closed: project.id });
			}
			if (at("POST", "apply")) {
				const body = await readBody(req);
				const dryRun = body.dry_run === true;
				const amendEntry = optString(body, "amend_entry");
				const write = readDraftWrite(body, local);
				const commands = readCommands(body);
				const baseRevision = readBaseRevision(body);
				// a start from a script style (`frame.apply` with `style` on a document with no frame and no reference) also
				// puts that style's references in (스타일 레퍼런스 넣기, #1655, #2905): the same group, so one undo takes it back
				const startStyle =
					!dryRun && ctx.referenceDiscovery && !project.isDraft
						? startStyleOf(commands, project.doc)
						: undefined;
				const group =
					optString(body, "group") ??
					(startStyle !== undefined
						? `start_${crypto.randomUUID()}`
						: undefined);
				const run = () =>
					project.apply({
						commands,
						actor: readActor(body, local ? "ai" : "human"),
						label: optString(body, "label") ?? "편집",
						...(group !== undefined ? { group } : {}),
						...(amendEntry !== undefined ? { amendEntry } : {}),
						...(baseRevision !== undefined ? { baseRevision } : {}),
						dryRun,
					});
				const { value: result, draft } = project.withDraftWrite(write, run);
				if (!result.ok)
					throw apiError(
						422,
						"batch_rejected",
						`the batch was rejected (${result.errors.length} error${result.errors.length === 1 ? "" : "s"}); nothing was applied`,
						{
							next: ["commands"],
							details: result.errors as unknown as Json,
						},
					);
				// the document right after this batch, read before the fill can wait (#1919)
				const afterBatch = {
					revision: project.revision,
					base: project.baseRevision,
				};
				const style = startStyle !== undefined ? project.doc.style : undefined;
				const discovery = ctx.referenceDiscovery;
				const filled =
					style !== undefined && discovery && group !== undefined
						? await fillAlone(project, group, () =>
								fillStyleReferences(
									{
										discovery,
										analysis: ctx.analysis,
										projects: ctx.projects,
										assetWorkspace: ctx.jobs.assetWorkspace,
									},
									project,
									style,
									group,
								),
							)
						: undefined;
				const styleReferences = filled?.value;
				// after the fill, so the answer names the document the caller now has. When another client's edit or a
				// job's result was committed while the fill read its files, the caller never read it: the answer names the
				// document right after the batch, so the next apply with that base is refused instead of landing on it
				const now =
					filled === undefined || filled.alone
						? { revision: project.revision, base: project.baseRevision }
						: afterBatch;
				return ok({
					dry_run: dryRun,
					revision: now.revision,
					// the base of the document the caller now has (a dry run: the one it previewed against)
					base_revision: now.base,
					changes: result.changes as unknown as Json,
					changed_ids: result.changed_ids as unknown as Json,
					entry: (result.entry ?? null) as unknown as Json,
					...(styleReferences
						? { style_references: styleReferences as unknown as Json }
						: {}),
					...(draft ? { draft: draft as unknown as Json } : {}),
					...(dryRun ? { doc: result.doc as unknown as Json } : {}),
					// text_layout: the dry run's text table and fonts too, so the screen can draw a document it only
					// previews (a 글자 효과 or 글자 조합 card's 미리 보기) the way the preview draws the real one
					...(dryRun && body.text_layout === true
						? textLayoutAnswer(project, result.doc)
						: {}),
				});
			}
			// what a real apply of each case would answer for the draft, nothing written (#1534): the screen dims a
			// control whose edit would be refused
			if (at("POST", "draft", "judge")) {
				const body = await readBody(req);
				const answer = await project.judgeDraft(
					readJudgeCases(body),
					readActor(body, local ? "ai" : "human"),
				);
				return ok({
					revision: answer.revision,
					verdicts: answer.verdicts as unknown as Json,
				});
			}
			if (at("POST", "draft", "reimport")) {
				project.reimportDraft();
				return ok({
					revision: project.revision,
					doc: project.doc as unknown as Json,
				});
			}
			if (at("POST", "undo") || at("POST", "redo")) {
				const undo = rest[0] === "undo";
				const body = await readBody(req);
				const base = readBaseRevision(body);
				const { value: entries, draft } = project.withDraftWrite(
					readDraftWrite(body, local),
					() => (undo ? project.undo(base) : project.redo(base)),
				);
				return ok({
					[undo ? "undone" : "redone"]: entries as unknown as Json,
					revision: project.revision,
					...(draft ? { draft: draft as unknown as Json } : {}),
				});
			}
			if (at("GET", "publishing", "copy") || at("POST", "publishing", "copy"))
				return ok(
					(await copyRoute(
						method,
						project,
						() => readBody(req),
						ctx.publishing,
					)) as { [key: string]: Json },
				);
			// 올릴 채널 (#2290): the channel this video goes to
			if (
				at("GET", "publishing", "channel") ||
				at("POST", "publishing", "channel")
			)
				return ok(
					await videoChannelRoute(
						method,
						project,
						() => readBody(req),
						ctx.publishing.store,
					),
				);
			if (at("GET", "publishing", "preview")) {
				if (remote) throw remoteForbidden("a publication preview");
				const expected = url.searchParams.get("sha256");
				if (!expected || !/^[a-f0-9]{64}$/.test(expected))
					throw apiError(400, "bad_params", "A reviewed sha256 is required");
				const file = publishFile(project, {});
				const stale = () =>
					apiError(
						409,
						"approval_mismatch",
						"The latest export changed. Review it again.",
					);
				if (!/\.mp4$/i.test(file)) throw stale();
				try {
					const before = previewGuard(file);
					if (
						(await hashPreviewFile(file)).sha256 !== expected ||
						!previewUnchanged(file, before)
					)
						throw stale();
					return fileResponse(req, file);
				} catch {
					throw stale();
				}
			}
			if (at("POST", "publishing", "schedules")) {
				const body = await readBody(req);
				const params = body.params;
				if (
					typeof params !== "object" ||
					params === null ||
					Array.isArray(params)
				)
					throw apiError(400, "bad_request", '"params" must be an object');
				const when = optString(body, "at");
				if (!when) throw apiError(400, "bad_request", '"at" is required');
				const schedule = await ctx.schedules.create(
					project,
					params as Body,
					when,
				);
				return ok({ schedule: schedule as unknown as Json });
			}
			if (at("GET", "jobs"))
				return ok({ jobs: ctx.jobs.list(project) as unknown as Json });
			if (at("POST", "jobs")) {
				const body = await readBody(req);
				// a tailnet device starts the download of one public video and no other job (#2717); one that lost the
				// answer and asks again gets the download that is already running
				if (remote) {
					remoteAccess?.();
					const link = deviceDownloadLink(body);
					const job = ctx.jobs.submit(
						project,
						DEVICE_JOB,
						{ url: link },
						(id) => ctx.projects.get(id),
						{ local: false, once: link },
					);
					return ok({ job: job as unknown as Json });
				}
				const type = optString(body, "type");
				if (!type) throw apiError(400, "bad_request", '"type" is required');
				const params = body.params ?? {};
				if (
					typeof params !== "object" ||
					params === null ||
					Array.isArray(params)
				)
					throw apiError(400, "bad_request", '"params" must be an object');
				const write = readDraftWrite(body, local);
				const check = agentShellJobs(req, (provider) =>
					ctx.productionApprovals.bills(provider),
				);
				const job = ctx.jobs.submit(
					project,
					type,
					params as Body,
					(id) => ctx.projects.get(id),
					{
						local,
						folderGrants: ctx.folderGrants,
						...(check ? { check } : {}),
						...(write ? { draft: write } : {}),
					},
				);
				return ok({ job: job as unknown as Json });
			}
			return undefined;
		};
		// a draft project's requests that change its history take their turn (Project.draftTurn)
		const turn = await draftTurnOf(req, project, method, rest);
		const answer = turn
			? await project.draftTurn(turn.lookup, handle)
			: await handle();
		if (answer) return answer;
	}

	if (is("POST", "api", "jobs", "*", "cancel"))
		return ok({ job: ctx.jobs.cancel(parts[2] ?? "") as unknown as Json });

	if (is("GET", "api", "jobs", "*")) {
		const id = parts[2] ?? "";
		const wait = url.searchParams.get("wait");
		const job = wait
			? await ctx.jobs.wait(id, Math.min(Number(wait) || 0, 600) * 1000)
			: ctx.jobs.get(id);
		return ok({ job: job as unknown as Json });
	}

	if (method === "GET" && parts[0] !== "api")
		return webResponse(req, ctx.webDir);

	throw apiError(404, "not_found", `no route ${method} ${url.pathname}`);
}

/** The provider list without the local model folders: the remote address gets no paths of this Mac (#2093). */
function withoutModelPaths(answer: unknown): unknown {
	const { providers } = answer as { providers?: unknown };
	if (!Array.isArray(providers)) return answer;
	return {
		...(answer as object),
		providers: providers.map((p) => ({ ...p, config: { model_paths: {} } })),
	};
}

/** The file of an asset whose locator is in the project folder (root `project`). */
export async function mediaResponse(
	req: Request,
	project: Project,
	assetId: string,
	derivedDir: string,
	sound = false,
): Promise<Response> {
	const { asset, path } = assetFile(project, assetId);
	// the sound of a video never comes from the picture copy, which has none (#1305)
	if (sound && asset.kind === "video") {
		try {
			return fileResponse(req, await soundFile(path, derivedDir));
		} catch (error) {
			throw apiError(
				500,
				"media_unplayable",
				error instanceof Error ? error.message : String(error),
			);
		}
	}
	// The preview and export draw the same browser-readable picture, retaining the project original.
	if (asset.kind === "video" || asset.kind === "image") {
		try {
			if (asset.kind === "image")
				return fileResponse(req, await playableImage(path, derivedDir));
			const got = await playable(path, derivedDir);
			const res = fileResponse(req, got.file);
			if (got.stacked)
				res.headers.set(ALPHA_LAYOUT_HEADER, ALPHA_LAYOUT_STACKED);
			return res;
		} catch (error) {
			throw apiError(
				500,
				"media_unplayable",
				error instanceof Error ? error.message : String(error),
			);
		}
	}
	return fileResponse(req, path);
}

/**
 * One file of a reference's 소리 분리 (glossary): `vocals` (말소리) or `background` (배경음), at the project-relative
 * path the reference asset keeps (reference.set_stems). 404 until the reference has been separated.
 */
function stemResponse(
	req: Request,
	project: Project,
	assetId: string,
	stem: string,
): Response {
	const asset = findAsset(project.doc, assetId);
	if (!asset)
		throw apiError(404, "not_found", `asset "${assetId}" does not exist`);
	if (
		asset.kind !== REFERENCE_KIND ||
		!(STEMS as readonly string[]).includes(stem)
	)
		throw apiError(
			404,
			"not_found",
			`no ${stem} of ${assetId}: stems are ${STEMS.join(", ")} of a reference`,
		);
	const rel = referenceStems(asset)?.[stem as Stem];
	if (rel === undefined)
		throw apiError(
			404,
			"not_separated",
			`reference "${assetId}" has no 소리 분리 yet; run reference.separate`,
		);
	const path = inside(project.dir, rel);
	if (!path || !existsSync(path))
		throw apiError(
			404,
			"media_unavailable",
			`${rel} is missing in the project`,
			{
				retryable: true,
			},
		);
	return fileResponse(req, servedProjectFile(project, rel));
}

/** How long a peaks request waits for a decode by default before it answers "not ready, ask again". */
const PEAKS_WAIT_MS = 2000;
/** How soon a card asks again for a poster still being drawn (#1957: one draw takes about 0.6-0.7 s, the first after a
 *  daemon start about 2.4 s, and a wall's cards wait for each other on the one-at-a-time lane). A finished poster is
 * noticed within half a second without adding a request per card. */
const POSTER_RETRY_MS = 500;

/**
 * Waveform peaks of an asset that sounds (audio, video with sound), read-only (#1005). Cached by sha256: a
 * known file answers at once; otherwise the decode starts (or joins the one running) and the answer waits up
 * to `wait` ms (default 2 s, at most 10 s). Not done by then: 202 `{ready: false, retry_ms}` and the decode
 * goes on, so asking again picks it up.
 */
async function peaksResponse(
	ctx: RouteContext,
	project: Project,
	assetId: string,
	waitParam: string | null,
): Promise<Response> {
	const { asset, path } = assetFile(project, assetId);
	if (!sounds(asset))
		throw apiError(
			404,
			"no_sound",
			`asset "${assetId}" (kind ${asset.kind}) has no sound`,
		);
	const wait = Math.min(
		10_000,
		Math.max(0, Number(waitParam ?? PEAKS_WAIT_MS) || 0),
	);
	const building = ctx.waveforms.get(
		path,
		asset.source?.sha256,
		asset.source?.bytes,
	);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<undefined>((done) => {
		timer = setTimeout(() => done(undefined), wait);
	});
	try {
		const waveform = await Promise.race([building, late]);
		if (!waveform)
			return Response.json(
				{ ok: true, ready: false, retry_ms: 500 },
				{ status: 202, headers: { "cache-control": "no-store" } },
			);
		return Response.json(
			{ ok: true, ready: true, ...waveform },
			{ headers: { "cache-control": "no-store" } },
		);
	} catch (error) {
		throw apiError(
			422,
			"peaks_failed",
			error instanceof Error ? error.message : String(error),
		);
	} finally {
		clearTimeout(timer);
		// a decode still running after the answer must not end as an unhandled rejection
		building.catch(() => undefined);
	}
}

/** An asset and its file, which must be in the project folder (root `project`) and exist. */
function assetFile(
	project: Project,
	assetId: string,
): { asset: Asset; path: string } {
	const asset = findAsset(project.doc, assetId);
	if (!asset)
		throw apiError(404, "not_found", `asset "${assetId}" does not exist`);
	const source = asset.source;
	if (!source)
		throw apiError(
			404,
			"media_unavailable",
			`asset "${assetId}" has no file (kind ${asset.kind})`,
		);
	if (source.root !== "project")
		throw apiError(
			404,
			"media_unavailable",
			`asset "${assetId}" lives under root "${source.root}", which this daemon does not serve`,
		);
	const path = inside(project.dir, source.path);
	if (!path || !existsSync(path))
		throw apiError(
			404,
			"media_unavailable",
			`${source.path} is missing in the project`,
			{ retryable: true },
		);
	// the name stays inside; the file it reaches must too (media-access.ts, #2093)
	return { asset, path: servedMediaFile(project, asset, path) };
}
