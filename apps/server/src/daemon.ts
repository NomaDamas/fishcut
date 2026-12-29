// One daemon per device: owns every open project, serves the CLI on a Unix socket (0600) and the web app on
// 127.0.0.1, runs heavy jobs in worker processes.
//
// Data folder layout (`--data-dir`):
//   daemon.lock          pid of the running daemon (one per data folder; a second daemon exits)
//   daemon.json          {pid, socket, port, url, public_url, build_id, token} of the running daemon, mode 0600: clients
//                        of the port read the per-start token here (guard.ts); removed when the daemon stops
//   remote.json          the remote mode the last remote start ran with, {public_url, host, port}, mode 0600; kept
//                        across stops and read by a start that names nothing (remote-mode.ts, #1812)
//   open-projects.json   the projects the daemon has open, in order, mode 0600; kept across stops so the next daemon
//                        opens them again (open-projects.ts, #1812)
//   tailnet-devices.json the tailnet devices that reached the remote address and the AI 작업실 switch of each, mode 0600;
//                        written by the daemon only, kept across stops (tailnet-devices.ts, #2155)
//   daemon.sock          default socket path (the CLI's default), unless --socket says otherwise
//   cache/media/<sha256>.json   metadata cache (media-cache.ts)
//   cache/waveform/<sha256>.json   waveform peaks of sound files (waveform.ts)
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { programCliName, terminalMenuItem } from "@fishcut/core/addons";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { DiscoveryRegistry } from "@fishcut/core/discovery";
import type { Json } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { PROGRAM_ROOT } from "@fishcut/core/program-root";
import {
	type BuildIdentity,
	type DaemonActivity,
	isIdle,
} from "@fishcut/core/protocol/build";
import { ClientPathError } from "@fishcut/core/protocol/client-path";
import {
	assertWorkspaceOwner,
	projectsRoot,
} from "@fishcut/core/protocol/project-folder";
import {
	KeyService,
	listModels,
	loadProviders,
	loadStage3dKit,
	type ModelListing,
	PROVIDER_SETTINGS_ENV,
	PROVIDER_SETTINGS_FILE,
	type ProviderSet,
} from "@fishcut/core/providers";
import {
	Publisher,
	type PublishRecord,
	type PublishSchedule,
} from "@fishcut/core/publishing";
import { WorkspaceLock } from "@fishcut/core/workspace-lock";
import { refreshOpenedProjectFacts } from "./asset-facts.ts";
import { audioGenerationJobTypes } from "./audio-generation-jobs.ts";
import { AudioSearchService } from "./audio-search.ts";
import { audioSearchJobTypes } from "./audio-search-jobs.ts";
import { bgmJobTypes } from "./bgm-jobs.ts";
import { gitSha, sourceStamp } from "./build.ts";
import { ensureBundledSkills } from "./bundled-skills.ts";
import { captionsJobTypes } from "./captions-jobs.ts";
import { compositionFrameJobTypes } from "./composition-frame-jobs.ts";
import { compositionJobTypes } from "./composition-jobs.ts";
import { cutsJobTypes } from "./cuts-jobs.ts";
import { defaultSoundJobTypes } from "./default-sounds.ts";
import {
	DraftTrash,
	type DraftTrashDeps,
	systemTrashDeps,
} from "./draft-trash.ts";
import { apiError, errorResponse, safeDiagnostic } from "./errors.ts";
import { FolderGrants } from "./export/folder-grants.ts";
import { GiphyProduction } from "./giphy-production.ts";
import {
	checkBrowserRequest,
	isThisComputer,
	newToken,
	PortAuth,
} from "./guard.ts";
import { imageJobTypes } from "./image-jobs.ts";
import { FINISHED, JOB_TYPES, JobQueue } from "./jobs.ts";
import { lookedCuts } from "./looked-cuts.ts";
import { manimJobTypes } from "./manim-jobs.ts";
import { ModelDownloadService } from "./model-downloads.ts";
import { musicJobTypes } from "./music-jobs.ts";
import { MyPresetStore } from "./my-presets.ts";
import { OpenProjectsStore } from "./open-projects.ts";
import { webDir } from "./paths.ts";
import type { ReadPhoneNetwork } from "./phone-network.ts";
import { PhonePairing } from "./phone-pairing.ts";
import { PiAgentHost, type PiConnectionDeps } from "./pi-agent.ts";
import { PiProductionApprovals } from "./pi-production-approval.ts";
import type { HolderLookup, ProjectEvent } from "./project.ts";
import { ProjectAnalysisStore } from "./project-analysis.ts";
import { ProjectDone, ProjectDoneStore } from "./project-done.ts";
import { ProjectPosters } from "./project-posters.ts";
import { ProjectVersions } from "./project-versions.ts";
import { ProjectRegistry } from "./projects.ts";
import { dropOldPromptFiles } from "./prompt-files.ts";
import { ProviderDiscoveryService } from "./provider-discovery.ts";
import { readLastSuccess } from "./provider-status.ts";
import {
	ChannelSync,
	type ChannelSyncOptions,
} from "./publishing/channel-sync.ts";
import { PostPictures } from "./publishing/post-pictures.ts";
import {
	caffeinateHold,
	PublishScheduler,
	type RunOutcome,
} from "./publishing/publish-schedule.ts";
import { publishJobTypes } from "./publishing/publishing.ts";
import { publishingDir } from "./publishing/publishing-work.ts";
import { recordedFolders } from "./recorded-folders.ts";
import {
	loadDiscoveryRegistry,
	ReferenceDiscoveryService,
} from "./reference-discovery.ts";
import { referenceJobTypes } from "./reference-jobs.ts";
import { referencePrevizJob } from "./reference-previz-jobs.ts";
import { referenceSfxJob } from "./reference-sfx-jobs.ts";
import { remoteRefusal, tailnetOnly, tailnetRequest } from "./remote-access.ts";
import {
	DEFAULT_HOST,
	parsePublicOrigin,
	writeRemoteMode,
} from "./remote-mode.ts";
import {
	RenderWorkerSocketBridge,
	RustRenderWorker,
	renderWorkerCommand,
} from "./render-engine.ts";
import { restyleJobTypes } from "./restyle-jobs.ts";
import {
	presenceEventFeed,
	projectEventFeed,
	type RouteContext,
	refreshSkillTemplates,
	route,
	type WindowEventFeed,
} from "./routes.ts";
import { segmentMediaJobTypes } from "./segment-media-jobs.ts";
import { speechJobTypes } from "./speech/speech-jobs.ts";
import { UserReadingStore } from "./speech/user-readings.ts";
import { VoicePresetSamples } from "./speech/voice-preset-samples.ts";
import { VoicePresetStore } from "./speech/voice-presets.ts";
import { VoicePreviewService } from "./speech/voice-previews.ts";
import { VoiceStoreService } from "./speech/voice-store.ts";
import { stage3dJobTypes } from "./stage3d-jobs.ts";
import { starterJobTypes } from "./starter-sounds.ts";
import { acquirePidLock, atomicWriteFile, releasePidLock } from "./storage.ts";
import {
	TailnetAccess,
	TailnetDevices,
	type TailnetGrant,
} from "./tailnet-devices.ts";
import { type TailnetLookup, TailscaleCli } from "./tailnet-lookup.ts";
import type { ThumbnailFetchOptions } from "./thumbnail-fetcher.ts";
import { videoEditJobTypes } from "./video-edit-jobs.ts";
import { videoJobTypes } from "./video-jobs.ts";
import { VisualSearchService } from "./visual-search.ts";
import { visualSearchJobTypes } from "./visual-search-jobs.ts";
import { WaveformCache } from "./waveform.ts";

export interface DaemonOptions {
	readonly phoneNetwork?: ReadPhoneNetwork;
	readonly discoveryRegistry?: DiscoveryRegistry;
	/** How card pictures for TikTok and Instagram are fetched (#2229). Tests name a stand-in yt-dlp and picture server. */
	readonly thumbnailFetch?: ThumbnailFetchOptions;
	/** The channel analysis sync (#1674): its timer and pacing; tests turn the timer off (`auto: false`). */
	readonly channelSync?: ChannelSyncOptions;
	readonly dataDir: string;
	/** Unix socket path. Default `<dataDir>/daemon.sock`. */
	readonly socket?: string;
	/** HTTP bind host. Default `127.0.0.1`; a remote host also needs `publicUrl`. */
	readonly host?: string;
	/** 127.0.0.1 port; 0 picks a free one. */
	readonly port?: number;
	/** Browser origin used for remote launch links, for example a Tailscale HTTPS address. */
	readonly publicUrl?: string;
	/** Git sha for the build id; default `git rev-parse HEAD` of this checkout (build.ts). */
	readonly gitSha?: string;
	/** Source stamp of the loaded code; default `sourceStamp()` of this checkout (build.ts, #1014). */
	readonly sourceStamp?: string;
	/** Built web app served at `/`. Default `webDir()` (apps/web/dist, or FISHCUT_WEB_DIR). */
	readonly webDir?: string;
	/**
	 * Makes the default web app match this daemon's build (web-sync.ts `syncWebBundle`, #2152). Called once at start with
	 * the daemon's identity, after the data folder is ours and before the port opens, and only when `webDir` is not given.
	 * No default: only `apps/server/main.ts` passes it, so a daemon a test starts never rebuilds the checkout's page.
	 */
	readonly syncWeb?: (identity: BuildIdentity) => void;
	/** How a draft project finds who has the draft open; default `draftHolders` (`lsof`). Tests hold its answer. */
	readonly draftHolders?: HolderLookup;
	/** How 초안 삭제 (#2084) finds a running CapCut and moves a folder to the Trash; default the system's (draft-trash.ts). Tests give their own. */
	readonly draftTrash?: DraftTrashDeps;
	/** Project root. The canonical workspace uses `~/.fishcut/projects`; isolated daemons may provide another root. */
	readonly projectsRoot?: string;
	/** Owning workspace root. Production defaults to the data folder (`~/.fishcut`). */
	readonly workspaceRoot?: string;
	/** How the daemon asks Tailscale who a tailnet request's device is (#2155); default the CLI. Tests give their own. */
	readonly tailnet?: TailnetLookup;
	/** How a model connection signs in at its service (#2590); default Pi's own way. Tests give their own. */
	readonly piConnections?: PiConnectionDeps;
	/** Optional packaged Rust worker command. When absent, Chromium remains the render path. */
	readonly renderWorkerCommand?: readonly string[];
}

/**
 * The most one request body may hold. Bun's default is 128 MiB, which refuses a 4K phone clip or a project bundle with
 * a bare 413 and no body (the browser shows only "Failed to fetch"). Files are streamed to disk, so the daemon takes
 * what the disk takes; routes that read a body into memory cap it themselves (`MAX_JSON_BODY_BYTES`, route-io.ts).
 */
export const MAX_UPLOAD_BYTES = 2 ** 40;
/** How often the files of requests that got no project are looked through. */
const PROMPT_FILES_SWEEP_MS = 6 * 60 * 60 * 1000;

export class DaemonRunningError extends Error {
	constructor(readonly pid: number) {
		super(`a daemon (pid ${pid}) is already running for this data folder`);
	}
}

export { gitSha };

/** How long `projects_changed` waits to join the changes that follow it (open, close, 완료, publish): about one frame of reading. */
const PROJECT_LIST_SIGNAL_DELAY_MS = 150;
/**
 * An edit changes a card's poster, and the window asks the daemon to draw it again, so edits wait longer: a window
 * reads the list at most about once every two seconds while an agent or another window keeps editing.
 */
const PROJECT_LIST_EDIT_DELAY_MS = 2000;

interface SocketFeed {
	getFeed: () => WindowEventFeed;
	unsubscribe?: () => void;
}

export class Daemon {
	readonly dataDir: string;
	readonly projectsRoot: string;
	readonly #projectsRootError?: ClientPathError;
	readonly workspaceRoot: string;
	readonly socketPath: string;
	readonly startedAt = new Date();
	readonly gitSha: string;
	readonly sourceStamp: string;
	readonly projects: ProjectRegistry;
	/** The list of open projects kept in the data folder (#1812): written by the registry, read once at start. */
	readonly openProjects: OpenProjectsStore;
	readonly jobs: JobQueue;
	/** 저장 위치 grants for the port (export/folder-grants.ts), kept in memory: they die with the daemon. */
	readonly folderGrants = new FolderGrants();
	/** Channels, connections and publish records (glossary 게시); tokens are in the keychain, never in this object. */
	readonly publisher: Publisher;
	/** 완료 / 진행 중 (#2083): the person's values in `project-done.json` and the publish records. */
	readonly projectDone: ProjectDone;
	readonly projectAnalysis: ProjectAnalysisStore;
	/** 초안 삭제 (#2084): a finished CapCut draft folder to the Trash. */
	readonly draftTrash: DraftTrash;
	/** 게시 예약 (#1596): the uploads kept for a time; the daemon sends them and holds the Mac awake while one waits. */
	readonly schedules: PublishScheduler;
	/** 동기화 (#1674): re-reads the connected channels' videos and numbers by a person's press and, for YouTube and TikTok, on a timer. */
	readonly channelSync: ChannelSync;
	readonly postPictures: PostPictures;
	#picturesAtStart: ReturnType<typeof setTimeout> | undefined;
	#promptFilesSweep: ReturnType<typeof setInterval> | undefined;
	/** API keys (glossary 연결 확인): the keychain store and the last check of each key, in memory only. */
	readonly keyService = new KeyService();
	readonly waveforms: WaveformCache;
	/** 프로젝트 포스터 (#1957): the video cards' real frames, drawn one at a time on a lane of their own. */
	readonly posters: ProjectPosters;
	/** 영상 버전 (#2205): the CapCut drafts each video is linked to (project-versions.ts). */
	readonly versions: ProjectVersions;
	#phone?: PhonePairing;
	#http: Bun.Server<SocketFeed> | undefined;
	#unix: Bun.Server<undefined> | undefined;
	#stopped = false;
	#shutdownRequested = false;
	#agent: PiAgentHost | undefined;
	readonly #productionApprovals = new PiProductionApprovals(
		() => this.#providers,
	);
	readonly #publicOrigin: URL | undefined;
	/** The catalog the job types were built from, as `GET /api/models` lists it. */
	#providers: ProviderSet | undefined;
	readonly discovery: ProviderDiscoveryService;
	readonly modelDownloads: ModelDownloadService;
	readonly voiceStore: VoiceStoreService;
	/** 소리 검색: search, preview and the recent results `audio_search.fetch` reads (audio-search.ts). */
	readonly audioSearch: AudioSearchService;
	readonly voicePreviews: VoicePreviewService;
	/** 시험 듣기 of a voice preset (#2290), read on a lane of its own. */
	readonly voicePresetSamples: VoicePresetSamples;
	/** 사진과 영상 검색: search, previews and the recent results `visual_search.fetch` reads (visual-search.ts). */
	readonly visualSearch: VisualSearchService;
	readonly giphy: GiphyProduction;
	/** One Rust worker per daemon, never one process per render. */
	readonly renderWorker?: RustRenderWorker;
	/** Unix socket bridge used by export workers and browser preview requests. */
	readonly renderWorkerBridge?: RenderWorkerSocketBridge;
	readonly referenceDiscovery: ReferenceDiscoveryService;
	/** The tailnet devices that reached the remote address and the switch of each one's AI 작업실 (#2155). */
	readonly tailnetDevices: TailnetDevices;
	readonly #tailnet: TailnetAccess;
	/** Drawn at every start; required on every request to the port. */
	readonly #token = newToken();
	/** Token and in-memory local window sessions for the port; sessions die with this process. */
	readonly #auth: PortAuth;
	/** Open `GET /api/presence` streams: one per open window, also on the home page (no project stream there). */
	readonly #presence = new Set<(event: ProjectEvent) => void>();
	/** Those of them that are a phone's page (`activity.phones`, #2509). */
	readonly #phonePresence = new Set<(event: ProjectEvent) => void>();
	/** The one pending `projects_changed` for the open windows (`notifyProjectList`) and when it is due (ms). */
	#projectListSignal:
		| { timer: ReturnType<typeof setTimeout>; due: number }
		| undefined;
	readonly #workspaceLock: WorkspaceLock;
	#ownsRuntime = false;

	/** The model list with each model's state (key missing, unsupported, configured) and last success (#304). */
	models(): readonly ModelListing[] {
		const last = readLastSuccess(this.dataDir);
		return this.#providers ? listModels(this.#providers, (id) => last[id]) : [];
	}

	/** Acquire ownership before constructing services that recover or expire stored data. */
	static launch(options: DaemonOptions): Daemon {
		const lock = new WorkspaceLock(
			resolve(options.workspaceRoot ?? options.dataDir),
		);
		return Daemon.#startAsOwner(
			lock,
			options.dataDir,
			() => new Daemon(options, lock),
		);
	}

	constructor(
		readonly options: DaemonOptions,
		lock?: WorkspaceLock,
	) {
		this.dataDir = resolve(options.dataDir);
		this.#publicOrigin = parsePublicOrigin(options.publicUrl);
		this.#auth = new PortAuth(
			this.#token,
			() => this.port,
			this.#publicOrigin?.origin,
		);
		this.workspaceRoot = resolve(options.workspaceRoot ?? this.dataDir);
		const home = process.env.HOME || homedir();
		try {
			this.projectsRoot =
				options.projectsRoot !== undefined
					? resolve(options.projectsRoot)
					: projectsRoot(process.env, home, this.workspaceRoot);
		} catch (error) {
			// Explicit project paths still work with an invalid projects-dir setting.
			if (!(error instanceof ClientPathError)) throw error;
			this.#projectsRootError = error;
			this.projectsRoot = join(this.workspaceRoot, "projects");
		}
		assertWorkspaceOwner(this.workspaceRoot, this.projectsRoot, home);
		this.#workspaceLock = lock ?? new WorkspaceLock(this.workspaceRoot);
		this.socketPath = resolve(
			options.socket ?? join(this.dataDir, "daemon.sock"),
		);
		const renderCommand = options.renderWorkerCommand ?? renderWorkerCommand();
		this.renderWorker = renderCommand
			? new RustRenderWorker(renderCommand)
			: undefined;
		this.renderWorkerBridge = this.renderWorker
			? new RenderWorkerSocketBridge(
					this.renderWorker,
					join(this.dataDir, "render-worker.sock"),
				)
			: undefined;
		if (this.renderWorkerBridge)
			process.env.FISHCUT_RENDER_SOCKET = this.renderWorkerBridge.socketPath;
		this.gitSha = options.gitSha ?? gitSha();
		this.sourceStamp = options.sourceStamp ?? sourceStamp();
		const runner = new CommandRunner(
			createDefaultKinds(),
			// stage3d.set_cut checks module ids and values against the kit as it is on disk now (#837)
			createDefaultCommands({ stage3dKit: () => loadStage3dKit() }),
		);
		this.openProjects = new OpenProjectsStore(this.dataDir);
		this.projects = new ProjectRegistry(
			runner,
			options.draftHolders,
			(path) => assertWorkspaceOwner(this.workspaceRoot, path, home),
			this.projectsRoot,
			(open) => {
				this.openProjects.write(open);
				this.notifyProjectList();
			},
			// an edit changes the name, the title lines and the poster of the project's card (a rename is an edit)
			() => this.notifyProjectList(PROJECT_LIST_EDIT_DELAY_MS),
			() => recordedFolders(this.publisher.store, this.projectDone.store),
		);
		this.publisher = new Publisher({ dir: publishingDir(this.dataDir) });
		this.projectDone = new ProjectDone(
			new ProjectDoneStore(this.dataDir),
			() => this.publisher.store.records(),
			() => this.notifyProjectList(),
		);
		this.projectAnalysis = new ProjectAnalysisStore(this.dataDir, () =>
			this.notifyProjectList(),
		);
		this.draftTrash = new DraftTrash(
			options.draftTrash ?? systemTrashDeps(),
			this.projectDone,
			this.projects,
			() => this.notifyProjectList(),
		);
		// the 30-day rule for stored YouTube data (#1233); a failure must not stop the daemon
		try {
			this.publisher.expireStoredData();
		} catch (error) {
			console.error("stored publishing data expiry failed", {
				error: safeDiagnostic(error),
			});
		}
		this.channelSync = new ChannelSync(this.publisher, {
			...options.channelSync,
			...(process.env.FISHCUT_CHANNEL_SYNC === "off" ? { auto: false } : {}),
			onSynced: (channelId) => this.#fillPictures(channelId),
		});
		this.waveforms = new WaveformCache(join(this.dataDir, "cache", "waveform"));
		this.posters = new ProjectPosters(this.dataDir);
		this.versions = new ProjectVersions(this.dataDir, this.posters, (dir) => {
			try {
				return this.publisher.store.state().editions?.[dir] !== undefined;
			} catch {
				// a damaged publishing state is reported where it is read for publishing; the list still opens
				return false;
			}
		});
		const providers = loadProviders({
			...process.env,
			[PROVIDER_SETTINGS_ENV]: join(this.dataDir, PROVIDER_SETTINGS_FILE),
		});
		this.#providers = providers;
		this.discovery = new ProviderDiscoveryService(providers, this.dataDir);
		this.modelDownloads = new ModelDownloadService(this.discovery);
		this.voiceStore = new VoiceStoreService(this.dataDir);
		this.voicePreviews = new VoicePreviewService(this.discovery, this.dataDir);
		this.voicePresetSamples = new VoicePresetSamples(
			() => this.discovery.set,
			new VoicePresetStore(this.dataDir),
			this.dataDir,
		);
		this.audioSearch = new AudioSearchService(providers);
		this.visualSearch = new VisualSearchService(providers);
		this.referenceDiscovery = new ReferenceDiscoveryService(
			this.dataDir,
			options.discoveryRegistry ??
				loadDiscoveryRegistry(
					{
						// Provider listings are polled. Only explicit searches may look up credentials or call Meta.
						connected: () =>
							this.publisher.store
								.state()
								.channels.some((c) => c.platform === "instagram"),
						read: (tag, signal) => this.publisher.instagramHashtag(tag, signal),
					},
					this.publisher.tiktokDiscoveryGrant,
				),
			{
				// Instagram accounts are read with the person's own Instagram connection, one call per refresh (#1650)
				readers: {
					instagram: {
						connected: () => this.publisher.instagramChannel() !== undefined,
						read: (username, signal) =>
							this.publisher.businessDiscovery(username, signal),
					},
				},
			},
			undefined,
			options.thumbnailFetch,
		);
		// the same queue as the reference cards: one request at a time per platform, whoever asks
		this.postPictures = new PostPictures(
			this.dataDir,
			this.referenceDiscovery.fetcher,
		);
		// the posts a sync listed before this daemon (or before this feature) get theirs without waiting for the next sync
		this.#picturesAtStart = setTimeout(() => this.#fillPictures(), 5_000);
		this.#picturesAtStart.unref?.();
		this.jobs = new JobQueue(
			this.dataDir,
			(job) => {
				try {
					// a finished upload may write the `complete` record that makes its project 완료 (project-done.ts)
					if (job.type === "publish.upload" && FINISHED.includes(job.status))
						this.notifyProjectList();
					const project = this.projects.get(job.project_id);
					if (this.jobs.belongsTo(job, project))
						project.emit("job", job as unknown as Json);
				} catch {
					// project closed while its job ran; the job record stays readable
				}
			},
			2,
			[
				...JOB_TYPES,
				...speechJobTypes(providers, this.dataDir, this.publisher.store),
				...stage3dJobTypes(providers, this.dataDir),
				...compositionJobTypes(providers),
				...compositionFrameJobTypes(providers),
				...manimJobTypes(providers),
				...referenceJobTypes(providers, (candidateId, download) =>
					this.referenceDiscovery.linkDownload(candidateId, download),
				),
				...bgmJobTypes(providers),
				referenceSfxJob(),
				referencePrevizJob(providers),
				...cutsJobTypes(providers),
				...segmentMediaJobTypes(),
				...captionsJobTypes(providers),
				...imageJobTypes(providers),
				...videoJobTypes(providers),
				...audioGenerationJobTypes(providers),
				...audioSearchJobTypes(this.audioSearch),
				...visualSearchJobTypes(this.visualSearch),
				...starterJobTypes(this.dataDir),
				...defaultSoundJobTypes(this.dataDir),
				...restyleJobTypes(providers),
				...videoEditJobTypes(providers),
				...musicJobTypes(providers),
				...publishJobTypes(this.publisher),
			],
			undefined,
			{ workspaceRoot: this.workspaceRoot, projectsRoot: this.projectsRoot },
		);
		this.tailnetDevices = new TailnetDevices(this.dataDir);
		this.#tailnet = new TailnetAccess(
			options.tailnet ?? new TailscaleCli(),
			this.tailnetDevices,
		);
		this.giphy = new GiphyProduction({
			dataDir: this.dataDir,
			assetWorkspace: this.jobs.assetWorkspace,
		});
		const tick = Number(process.env.FISHCUT_SCHEDULE_TICK_MS);
		this.schedules = new PublishScheduler({
			publisher: this.publisher,
			run: (s) => this.#runSchedule(s),
			hold: caffeinateHold(),
			...(Number.isFinite(tick) && tick > 0 ? { tickMs: tick } : {}),
		});
	}

	/** Pictures of one channel's listed posts, or of every channel's; an extra: whatever goes wrong with it must not fail the sync. */
	#fillPictures(channelId?: string): void {
		try {
			const analysis = this.publisher.store.channelAnalysis();
			this.postPictures.sweep(analysis);
			for (const id of channelId === undefined
				? (analysis?.channels ?? []).map((c) => c.channelId)
				: [channelId])
				this.postPictures.fill(analysis, id);
		} catch (error) {
			console.error("post pictures failed", { error: safeDiagnostic(error) });
		}
	}

	/** Runs the `publish.upload` job of a schedule through the ordinary job path and waits for its end. */
	async #runSchedule(s: PublishSchedule): Promise<RunOutcome> {
		const { project } = this.projects.open(s.project);
		const job = this.jobs.submit(
			project,
			"publish.upload",
			s.params,
			(id) => this.projects.get(id),
			{ local: true, scheduled: true },
		);
		let done = await this.jobs.wait(job.id, 60_000);
		while (!FINISHED.includes(done.status))
			done = await this.jobs.wait(job.id, 60_000);
		if (done.status === "done")
			return {
				kind: "done",
				record: (done.result as unknown as { record: PublishRecord }).record,
			};
		return { kind: "failed", error: done.error ?? done.status };
	}

	/** git sha + start time: two runs of the same build differ, so a client can tell it reached a new daemon. */
	get buildId(): string {
		return `${this.gitSha.slice(0, 12)}-${this.startedAt.getTime()}`;
	}

	get port(): number {
		return this.#http?.port ?? 0;
	}

	/** This start's launch address, the same for every window while the daemon runs (socket only; never carries the
	 *  token). Always loopback, also in remote mode: the desktop window runs on this machine, which may not resolve
	 *  the public name (#1810). */
	get launchUrl(): string {
		return `${this.url}/launch?key=${this.#auth.launchKey}`;
	}

	/** The remote-mode public origin a phone opens directly (#1637), or undefined in local mode. */
	get publicUrl(): string | undefined {
		return this.#publicOrigin?.origin;
	}

	get url(): string {
		return `http://127.0.0.1:${this.port}`;
	}

	/**
	 * Tells every open window that what `GET /api/projects` answers changed (`projects_changed` on the presence stream,
	 * no payload: a window reads the list again). Changes that follow each other share one signal: a signal already
	 * waiting for an earlier moment stays, one waiting for a later moment moves up, so a burst (an agent's edits, a
	 * folder of projects opening) costs a window one read, never one per change, and never waits past `delayMs`. With no
	 * window open nothing is scheduled.
	 */
	notifyProjectList(delayMs = PROJECT_LIST_SIGNAL_DELAY_MS): void {
		// no window, nothing to tell: a window that opens later reads the list at its `hello`
		if (this.#stopped || this.#presence.size === 0) return;
		const due = Date.now() + delayMs;
		const waiting = this.#projectListSignal;
		if (waiting && waiting.due <= due) return;
		if (waiting) clearTimeout(waiting.timer);
		const timer = setTimeout(() => {
			this.#projectListSignal = undefined;
			for (const send of [...this.#presence])
				try {
					send({ event: "projects_changed", data: {} });
				} catch {
					// a window that went away without closing its stream must not stop the others
				}
		}, delayMs);
		timer.unref();
		this.#projectListSignal = { timer, due };
	}

	/** What a restart would cut short (#1014): a client restarts a different-build daemon only when all are 0. */
	activity(): DaemonActivity {
		const projects = this.projects.list();
		const agentTurns = this.#agent?.runningCount ?? 0;
		const phones =
			this.#phonePresence.size + projects.reduce((n, p) => n + p.phoneCount, 0);
		return {
			...(agentTurns > 0 ? { agent_turns: agentTurns } : {}),
			jobs:
				this.jobs
					.list()
					.filter((j) => j.status === "queued" || j.status === "running")
					.length +
				this.referenceDiscovery.busy +
				this.channelSync.active +
				this.modelDownloads.activeCount(),
			gestures: projects.filter((p) => p.gestureOpen).length,
			streams:
				this.#presence.size -
				this.#phonePresence.size +
				projects.reduce((n, p) => n + p.listenerCount, 0),
			...(phones > 0 ? { phones } : {}),
			unsaved: projects.filter((p) => p.unsaved).length,
		};
	}

	/**
	 * The build this daemon loaded at start; the presence stream's hello carries it to the page. `program_root` is the
	 * program folder it runs from: a client of another folder only warns about a different build (#1812), and the
	 * page's old-build banner names the folder for the same reason. `cli` is how this program folder's CLI is named in
	 * a hint (`programCliName`: fishcut.app `fishcut`, a checkout `./fishcut`) and the app menu item that makes the app's
	 * command (`terminalMenuItem`, null in a checkout): the page spells every command it shows from it (#2351).
	 */
	build(): Json {
		return {
			build_id: this.buildId,
			git_sha: this.gitSha,
			source_stamp: this.sourceStamp,
			started_at: this.startedAt.toISOString(),
			program_root: PROGRAM_ROOT,
			cli: { name: programCliName(), menu: terminalMenuItem() },
		};
	}

	health(): Json {
		const activity = this.activity();
		return {
			ok: true,
			...(this.build() as { [key: string]: Json }),
			pid: process.pid,
			socket: this.socketPath,
			port: this.port,
			/** The remote-mode address a phone opens, null in local mode (#1637). */
			public_url: this.publicUrl ?? null,
			projects: this.projects.list().length,
			activity: { ...activity },
			idle: isIdle(activity),
			render_engine: (this.renderWorker?.telemetry() ?? {
				enabled: false,
			}) as unknown as Json,
			...(this.renderWorkerBridge
				? { render_worker_socket: this.renderWorkerBridge.socketPath }
				: {}),
		};
	}

	start(): void {
		Daemon.#startAsOwner(this.#workspaceLock, this.dataDir, () => this);
	}

	/** Scratch data and the workspace must both be ours before recovery or discovery can write. */
	static #startAsOwner(
		lock: WorkspaceLock,
		dataDir: string,
		make: () => Daemon,
	): Daemon {
		mkdirSync(dataDir, { recursive: true, mode: 0o700 });
		lock.acquire();
		const dataLock = join(resolve(dataDir), "daemon.lock");
		let held = false;
		let daemon: Daemon | undefined;
		try {
			const holder = acquirePidLock(dataLock, false);
			if (holder !== undefined) throw new DaemonRunningError(holder);
			held = true;
			chmodSync(dataDir, 0o700);
			daemon = make();
			daemon.#ownsRuntime = true;
			daemon.#startServices();
			return daemon;
		} catch (error) {
			if (daemon) void daemon.stop();
			else {
				if (held) releasePidLock(dataLock);
				lock.release();
			}
			throw error;
		}
	}

	#startServices(): void {
		try {
			ensureBundledSkills(this.dataDir);
		} catch (error) {
			console.error("Default skills unavailable", safeDiagnostic(error));
		}
		refreshSkillTemplates(this.dataDir);
		this.#dropOldPromptFiles();
		this.#syncWeb();
		// the projects the last daemon had open, then the projects folder (#1812); one that cannot be opened is a log line
		this.projects.restore(
			this.openProjects.read(),
			this.#projectsRootError ? undefined : this.projectsRoot,
			(path, error) => {
				console.error("project could not be opened at startup", {
					path,
					error: safeDiagnostic(error),
				});
			},
		);

		const ctx: RouteContext = {
			health: () => this.health(),
			renderWorker: this.renderWorker,
			discovery: this.discovery,
			modelDownloads: this.modelDownloads,
			voiceStore: this.voiceStore,
			audioSearch: this.audioSearch,
			voicePreviews: this.voicePreviews,
			visualSearch: this.visualSearch,
			giphy: this.giphy,
			socketPath: this.socketPath,
			productionApprovals: this.#productionApprovals,
			referenceDiscovery: this.referenceDiscovery,
			projects: this.projects,
			agent: () => {
				if (this.#stopped || this.#shutdownRequested)
					throw apiError(503, "daemon_stopping", "the daemon is stopping");
				this.#agent ??= new PiAgentHost(
					this.dataDir,
					undefined,
					undefined,
					(id, looked) => {
						const project = this.projects.list().find((p) => p.id === id);
						return project && this.projectAnalysis.of(id)
							? lookedCuts(project, looked)
							: [];
					},
					this.options.piConnections,
				);
				return this.#agent;
			},
			agentRunning: (id) => this.#agent?.isRunning(id) ?? false,
			projectsRoot: () => {
				if (this.#projectsRootError)
					throw apiError(
						500,
						"projects_dir_invalid",
						this.#projectsRootError.message,
					);
				return this.projectsRoot;
			},
			jobs: this.jobs,
			publishing: this.publisher,
			done: this.projectDone,
			analysis: this.projectAnalysis,
			draftTrash: this.draftTrash,
			schedules: this.schedules,
			channelSync: this.channelSync,
			postPictures: this.postPictures,
			keys: this.keyService,
			myPresets: new MyPresetStore(this.dataDir),
			voicePresets: new VoicePresetStore(this.dataDir),
			voicePresetSamples: this.voicePresetSamples,
			userReadings: new UserReadingStore(this.dataDir),
			describeCommands: () => this.projects.runner.registry.describe(),
			shutdown: () => {
				if (this.#shutdownRequested) return;
				this.#shutdownRequested = true;
				// Give the socket time to return the acknowledgement.
				setTimeout(() => void this.stop().then(() => process.exit(0)), 10);
			},
			launchUrl: () => this.launchUrl,
			publicUrl: () => this.publicUrl,
			webDir: this.options.webDir ?? webDir(),
			models: () => this.models(),
			waveforms: this.waveforms,
			posters: this.posters,
			versions: this.versions,
			folderGrants: this.folderGrants,
			activity: () => this.activity(),
			presence: (send, phone = false) => {
				// one entry per stream, even if a caller hands in the same function twice
				const entry = (event: ProjectEvent) => send(event);
				this.#presence.add(entry);
				if (phone) this.#phonePresence.add(entry);
				return () => {
					this.#phonePresence.delete(entry);
					this.#presence.delete(entry);
				};
			},
			build: () => this.build(),
		};
		const phone = new PhonePairing(
			this.dataDir,
			ctx.webDir,
			this.projects,
			this.posters,
			this.options.phoneNetwork,
			undefined,
			ctx,
		);
		this.#phone = phone;
		const pairing = (req: Request) =>
			/^\/api\/phone-pairing(?:\/|$)/.test(new URL(req.url).pathname);
		const tailnetManage = (req: Request) =>
			/^\/api\/tailnet-devices(?:\/|$)/.test(new URL(req.url).pathname);
		const tailnetStatus = (req: Request) =>
			new URL(req.url).pathname === "/api/tailnet/device";
		this.#http = Bun.serve<SocketFeed>({
			websocket: {
				idleTimeout: 0,
				maxPayloadLength: 1024,
				closeOnBackpressureLimit: true,
				open(socket) {
					try {
						const feed = socket.data.getFeed();
						const send = (event: WindowEventFeed["hello"]) => {
							if (socket.send(JSON.stringify(event)) === 0)
								socket.close(1013, "Reconnect for the latest state");
						};
						send(feed.hello);
						socket.data.unsubscribe = feed.subscribe(send);
					} catch {
						socket.close(1008, "Project is no longer open");
					}
				},
				message(socket) {
					socket.close(1008, "Event stream is read-only");
				},
				close(socket) {
					socket.data.unsubscribe?.();
				},
			},
			hostname: this.options.host ?? "127.0.0.1",
			port: this.options.port ?? 0,
			idleTimeout: 0, // event streams stay open
			maxRequestBodySize: MAX_UPLOAD_BYTES,
			fetch: (req, server) => {
				const refused = checkBrowserRequest(req, this.port, {
					allowedHosts: this.#publicOrigin ? [this.#publicOrigin.host] : [],
					allowedOrigins: this.#publicOrigin ? [this.#publicOrigin.origin] : [],
				});
				if (refused) return errorResponse(refused);
				const peer = server.requestIP(req)?.address;
				// the remote address takes only what the phone's page needs (remote-access.ts, #2093), with or
				// without a credential, before any route (the launch, the streams, phone management) can answer;
				// a request Tailscale Serve vouches for as a user of the same tailnet also takes the tailnet rows
				// (TAILNET_ROUTES), but only a device that passes the login and switch checks (#2135, #2155)
				const remote =
					this.#publicOrigin !== undefined &&
					req.headers.get("host") === this.#publicOrigin.host;
				// everything after the remote list; `grant` is the proof a tailnet row of an allowed device needs
				const answer = (
					grant?: TailnetGrant,
				): Response | Promise<Response> | undefined => {
					const opened = this.#auth.launch(req);
					if (opened) return opened;
					const denied = this.#auth.check(req);
					if (denied) return errorResponse(denied);
					if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
						const host = req.headers.get("host");
						const origin =
							host === this.#publicOrigin?.host
								? this.#publicOrigin?.origin
								: `http://${host}`;
						if (req.headers.get("origin") !== origin)
							return errorResponse(
								apiError(
									403,
									"forbidden_origin",
									"Window events require their own page origin.",
								),
							);
						const path = new URL(req.url).pathname;
						const match = /^\/api\/projects\/([^/]+)\/events$/.exec(path);
						if (req.method !== "GET" || (path !== "/api/presence" && !match))
							return new Response(null, { status: 404 });
						let projectId: string | undefined;
						try {
							if (match?.[1]) {
								projectId = decodeURIComponent(match[1]);
								this.projects.get(projectId);
							}
						} catch {
							return new Response(null, { status: 404 });
						}
						const getFeed = () =>
							projectId
								? projectEventFeed(this.projects.get(projectId), remote)
								: presenceEventFeed(ctx, remote);
						if (server.upgrade(req, { data: { getFeed } })) return;
						return new Response(null, { status: 400 });
					}
					const thisComputer = isThisComputer(
						req,
						this.port,
						peer,
						this.#publicOrigin?.host,
					);
					if (pairing(req)) {
						if (!thisComputer)
							return errorResponse(
								apiError(
									403,
									"phone_management_local_only",
									"Manage phones on this computer.",
								),
							);
						return phone.manage(req);
					}
					if (tailnetManage(req)) {
						if (!thisComputer)
							return errorResponse(
								apiError(
									403,
									"tailnet_management_local_only",
									"Manage tailnet devices on this computer.",
								),
							);
						return this.tailnetDevices.manage(req);
					}
					// the page of a remote device asks whether it may show the AI 작업실; a request that is not on the
					// remote address has no tailnet proof to give, so it is answered without a lookup
					if (req.method === "GET" && tailnetStatus(req))
						return this.#tailnet.status(req, remote ? peer : undefined);
					return route(req, ctx, false, remote, thisComputer, grant);
				};
				if (!remote) return answer();
				const tailnet = tailnetRequest(req, peer);
				const outside = remoteRefusal(req, tailnet);
				if (outside) return errorResponse(outside);
				// a tailnet row takes the proof of a device (its login, the Mac's switch) before anything else runs (#2155)
				if (tailnet && tailnetOnly(req.method, new URL(req.url).pathname))
					return this.#tailnet
						.grant(req, peer)
						.then((who) =>
							"refusal" in who ? errorResponse(who.refusal) : answer(who.grant),
						);
				return answer();
			},
		});
		mkdirSync(dirname(this.socketPath), { recursive: true, mode: 0o700 });
		// We hold the data folder lock, so a socket file left here is from a daemon that died.
		if (existsSync(this.socketPath)) rmSync(this.socketPath, { force: true });
		// umask so the socket is never reachable by others, not even between bind and chmod.
		const umask = process.umask(0o177);
		try {
			this.#unix = Bun.serve({
				unix: this.socketPath,
				// As on the port: an answer can take longer than the 10 s Bun waits by itself (a voice preset's sample). A socket
				// server keeps this too, only Bun's types have it for a port alone; `server.timeout(req, 0)` does nothing there.
				...({ idleTimeout: 0 } as object),
				maxRequestBodySize: MAX_UPLOAD_BYTES,
				fetch: (req) =>
					pairing(req)
						? phone.manage(req)
						: tailnetManage(req)
							? this.tailnetDevices.manage(req)
							: route(req, ctx, true),
			});
		} finally {
			process.umask(umask);
		}
		chmodSync(this.socketPath, 0o600);
		atomicWriteFile(
			join(this.dataDir, "daemon.json"),
			`${JSON.stringify({ pid: process.pid, socket: this.socketPath, port: this.port, url: this.url, public_url: this.#publicOrigin?.origin ?? null, build_id: this.buildId, token: this.#token }, null, 2)}\n`,
			0o600,
		);
		// the mode this start runs with is what the next start that names nothing runs with (#1812)
		writeRemoteMode(
			this.dataDir,
			this.#publicOrigin
				? {
						public_url: this.#publicOrigin.origin,
						host: this.options.host ?? DEFAULT_HOST,
						port: this.options.port ?? 0,
					}
				: undefined,
		);
		this.schedules.start();
		void refreshOpenedProjectFacts(this.projects.list(), this.dataDir);
	}

	/** The files of requests that got no project (#2718): now, and again while the daemon runs. */
	#dropOldPromptFiles(): void {
		const drop = () => {
			try {
				dropOldPromptFiles(this.dataDir);
			} catch (error) {
				console.error("old files of requests could not be deleted", {
					error: safeDiagnostic(error),
				});
			}
		};
		drop();
		this.#promptFilesSweep = setInterval(drop, PROMPT_FILES_SWEEP_MS);
		this.#promptFilesSweep.unref();
	}

	/** The page this daemon serves is made for its own build (#2152). A failure is a log line: the old page is served. */
	#syncWeb(): void {
		if (this.options.webDir !== undefined || !this.options.syncWeb) return;
		try {
			this.options.syncWeb({
				git_sha: this.gitSha,
				source_stamp: this.sourceStamp,
			});
		} catch (error) {
			console.error("web bundle sync failed", {
				error: safeDiagnostic(error),
			});
		}
	}

	async stop(): Promise<void> {
		if (this.#stopped || !this.#ownsRuntime) return;
		this.#stopped = true;
		if (this.#projectListSignal) clearTimeout(this.#projectListSignal.timer);
		this.#phone?.stop();
		this.schedules.stop();
		this.channelSync.stop();
		clearTimeout(this.#picturesAtStart);
		clearInterval(this.#promptFilesSweep);
		this.publisher.cancelPendingTikTokBusiness();
		this.modelDownloads.stop();
		this.jobs.stop();
		await this.renderWorkerBridge?.stop();
		await this.renderWorker?.stop();
		this.posters.stop();
		this.voicePresetSamples.stop();
		this.referenceDiscovery.stop();
		for (const project of this.projects.list())
			this.#productionApprovals.cancel(project.id);
		try {
			await this.#agent?.dispose();
		} catch (error) {
			console.error(
				"could not dispose the project agent",
				safeDiagnostic(error),
			);
		}
		this.projects.closeAll();
		await this.#unix?.stop(true);
		await this.#http?.stop(true);
		rmSync(this.socketPath, { force: true });
		const info = join(this.dataDir, "daemon.json");
		if (existsSync(info)) rmSync(info, { force: true });
		releasePidLock(join(this.dataDir, "daemon.lock"));
		this.#workspaceLock.release();
	}
}
