import type { Json } from "@fishcut/core/kernel";
import type { DaemonActivity } from "@fishcut/core/protocol/build";
import type { KeyService, ModelListing } from "@fishcut/core/providers";
import type { Publisher } from "@fishcut/core/publishing";
import type { AudioSearchService } from "./audio-search.ts";
import type { DraftTrash } from "./draft-trash.ts";
import type { FolderGrants } from "./export/folder-grants.ts";
import type { GiphyProduction } from "./giphy-production.ts";
import type { JobQueue } from "./jobs.ts";
import type { ModelDownloadService } from "./model-downloads.ts";
import type { MyPresetStore } from "./my-presets.ts";
import type { PiAgentHost } from "./pi-agent.ts";
import type { PiProductionApprovals } from "./pi-production-approval.ts";
import type { ProjectEvent } from "./project.ts";
import type { ProjectAnalysisStore } from "./project-analysis.ts";
import type { ProjectDone } from "./project-done.ts";
import type { ProjectPosters } from "./project-posters.ts";
import type { ProjectVersions } from "./project-versions.ts";
import type { ProjectRegistry } from "./projects.ts";
import type { ProviderDiscoveryService } from "./provider-discovery.ts";
import type { ChannelSync } from "./publishing/channel-sync.ts";
import type { PostPictures } from "./publishing/post-pictures.ts";
import type { PublishScheduler } from "./publishing/publish-schedule.ts";
import type { ReferenceDiscoveryService } from "./reference-discovery.ts";
import type { RustRenderWorker } from "./render-engine.ts";
import type { UserReadingStore } from "./speech/user-readings.ts";
import type { VoicePresetSamples } from "./speech/voice-preset-samples.ts";
import type { VoicePresetStore } from "./speech/voice-presets.ts";
import type { VoicePreviewService } from "./speech/voice-previews.ts";
import type { VoiceStoreService } from "./speech/voice-store.ts";
import type { VisualSearchService } from "./visual-search.ts";
import type { WaveformCache } from "./waveform.ts";

/** Runtime dependencies shared by the HTTP route modules and their adapters. */
export interface RouteContext {
	readonly discovery?: ProviderDiscoveryService;
	readonly modelDownloads?: ModelDownloadService;
	readonly voiceStore?: VoiceStoreService;
	readonly audioSearch?: AudioSearchService;
	readonly voicePreviews?: VoicePreviewService;
	readonly visualSearch?: VisualSearchService;
	readonly giphy: GiphyProduction;
	readonly socketPath: string;
	readonly productionApprovals: PiProductionApprovals;
	readonly referenceDiscovery?: ReferenceDiscoveryService;
	readonly health: () => Json;
	readonly projects: ProjectRegistry;
	readonly agent: () => PiAgentHost;
	readonly agentRunning: (id: string) => boolean;
	readonly projectsRoot: () => string;
	readonly jobs: JobQueue;
	readonly publishing: Publisher;
	readonly done: ProjectDone;
	/** 분석 프로젝트 markers (#2541). */
	readonly analysis: ProjectAnalysisStore;
	readonly draftTrash: DraftTrash;
	readonly channelSync: ChannelSync;
	readonly postPictures: PostPictures;
	readonly schedules: PublishScheduler;
	readonly keys: KeyService;
	readonly myPresets: MyPresetStore;
	readonly voicePresets: VoicePresetStore;
	readonly voicePresetSamples: VoicePresetSamples;
	readonly userReadings: UserReadingStore;
	readonly describeCommands: () => Json;
	readonly shutdown: () => void;
	readonly launchUrl: () => string;
	readonly publicUrl: () => string | undefined;
	readonly webDir: string;
	readonly models: () => readonly ModelListing[];
	readonly folderGrants: FolderGrants;
	readonly waveforms: WaveformCache;
	/** Optional daemon-owned Rust frame cache. The browser falls back when absent or unavailable. */
	readonly renderWorker?: RustRenderWorker;
	readonly posters?: ProjectPosters;
	readonly versions?: ProjectVersions;
	readonly activity: () => DaemonActivity;
	/** One open page's stream; `phone` when a restart does not cut it short (`DaemonActivity.phones`). */
	readonly presence: (
		send: (event: ProjectEvent) => void,
		phone?: boolean,
	) => () => void;
	readonly build: () => Json;
}
