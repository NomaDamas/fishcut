// The daemon's HTTP API as the page sees it. The page is served by the daemon itself, so every request goes to
// the same origin. Local mode carries the window session cookie from the launch URL, while an explicitly configured
// Tailscale Origin is admitted directly (apps/server README, "보안"). No token ever reaches the page. Failures carry
// the daemon's machine-readable error body (#683).
import type {
	ClaudeCodeStatus,
	PiAgentCatalog,
	PiAgentProvider,
	PiAgentSignIn,
	PiAgentState,
	PiAgentSteerMode,
	PiConversationSummary,
	PiPermissionAnswer,
	PiPermissionMode,
	PiProjectActivity,
	PiThinkingLevel,
} from "@fishcut/core/agent";
import type { SolidRasterPlan } from "@fishcut/core/compositor";
import type { VideoDocument } from "@fishcut/core/document";
import type { ExternalAgentState } from "@fishcut/core/external-agents";
import type { Json } from "@fishcut/core/kernel";
import type { TextTable } from "@fishcut/core/planner";
import type { BundleOmission, PostCaptions } from "@fishcut/core/project";
import type {
	CreateProjectAnswer,
	CreateProjectBody,
	ErrorBody,
	ProjectOriginFields,
} from "@fishcut/core/protocol";
import type {
	KeyRow,
	ModelSummary,
	ProviderDiscovery,
	SelectedOptions,
	Voice,
} from "@fishcut/core/providers";
import type { Stage3dKit } from "@fishcut/core/providers/visual/stage3d-kit-schema";
import type { VoiceFrom } from "@fishcut/core/providers/voice-record";
import type {
	ChannelDefaults,
	PublishSchedule,
	TikTokBusinessConnection,
	TikTokBusinessStatus,
} from "@fishcut/core/publishing";
import type { StoredFailure } from "@fishcut/core/publishing/failure";
import {
	type ChannelSyncAnswer,
	type ChannelSyncState,
	CURVES_NEWEST,
	type GapReason,
	type MetricName,
	type PublishingMetricsRead,
} from "@fishcut/core/publishing/metrics-read";
import { jobErrorMessage } from "@/shared/lib/error-message.ts";
import { call, DaemonError, post } from "./daemon-transport.ts";

function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

function decodeBase64(value: string): Uint8Array {
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

export { DaemonError, unanswered } from "./daemon-transport.ts";

/** The build the daemon loaded (the presence stream's `hello`). */
export interface DaemonBuild {
	build_id: string;
	git_sha: string;
	source_stamp: string;
	started_at: string;
	/** The program folder the daemon runs from; absent from a daemon older than #1812. */
	program_root?: string;
	/** How hints name the CLI (shared/lib/cli-hint.ts); absent from a daemon older than #2351. */
	cli?: { name: string; menu: string | null };
}

export interface HistoryEntrySummary {
	id: string;
	actor: string;
	label: string;
	group: string | null;
	commands: string[];
}

/**
 * What a prompt is about, as the screen shows it: a video picked on 지표 (#2658), by a post of it and the range of the
 * numbers, or a post attached on 레퍼런스 찾기 (#2660), by its id in 둘러보기.
 */
export type PromptAbout =
	| {
			post: string;
			/** Absent: every channel. */
			channel?: string | undefined;
			/** Absent: all time. */
			days?: number | undefined;
	  }
	| { reference: string };

/**
 * 완료 / 진행 중 (#2083): the daemon works it out from the project's 게시 기록 and the person's own value. `by` says
 * why a project is done (a complete publish record, or the person's 완료로 옮기기); `override` is the person's value
 * (null: none).
 */
export interface ProjectDone {
	done: boolean;
	by: "published" | "person" | null;
	override: "done" | "active" | null;
}

/** `sources` (출처) and `analysis` (분석 프로젝트) come with `ProjectOriginFields` (#2541); an older daemon sends neither. */
export interface ProjectSummary extends ProjectOriginFields {
	base_revision?: string;
	id: string;
	name: string;
	path: string;
	/** The default output directory on the daemon's machine. Older responses omit it. */
	output_path?: string;
	/** The folder for files imported for publishing. */
	publish_dir?: string;
	/** The same folder as people read it: the home folder as `~` (#1012). */
	display_path?: string;
	/** When a client last opened this project, an ISO time (#1733); absent from older daemons. */
	opened_at?: string;
	/** When a person last opened it in the app, an ISO time (#2656); absent when none did, and from older daemons. */
	app_opened_at?: string;
	/** The frame the document was made with (null: an empty document), and its title lines once placed (#1012). */
	frame?: string | null;
	/** The script style it was started with (doc.style), null when unknown (#774). */
	style?: string | null;
	title?: string[] | null;
	/**
	 * Where the daemon serves the project's poster, one real frame of its document (프로젝트 포스터, #1957). The query
	 * changes with every committed state. Absent from older daemons: the card keeps its frame poster or blueprint cover.
	 */
	poster_url?: string;
	document_path: string;
	revision: number;
	saved_revision: number;
	last_save_error: string | null;
	can_undo: boolean;
	can_redo: boolean;
	undo: HistoryEntrySummary[];
	redo: HistoryEntrySummary[];
	/** The open gesture (a drag in progress somewhere), or null. */
	gesture: { id: string; actor: string; label: string } | null;
	/** 완료 / 진행 중 (#2083). Absent from older daemons: the project counts as in progress and the menu cannot move it. */
	done?: ProjectDone;
	/** How many 영상 버전 (#2205) the video has: CapCut drafts it is linked to that are there now. Absent from older daemons. */
	versions?: number;
	/**
	 * The ids of those versions, the last changed first, and the id of the version this project is: a CapCut draft
	 * project (#2216) or a project imported from a draft (#2250). Absent from older daemons.
	 */
	version_ids?: string[];
	version_id?: string;
	/** A draft project whose draft is outside the CapCut drafts folder: a working copy, not a video (#2250). */
	work_copy?: true;
	/** A video with an empty document (made in CapCut): the version its card shows and opens (#2250). */
	newest_version?: string;
	/** A CapCut draft project (#1534): its edits are judged before they reach the draft. Absent from older daemons. */
	draft_project?: boolean;
	/**
	 * 초안 삭제 (#2084), a draft project only: whether a complete publish record names the project (the draft may be
	 * moved to the Trash), and when it went there (ISO; null while it did not or was put back). Absent from older daemons.
	 */
	capcut_trash?: { published: boolean; trashed_at: string | null };
}

export interface RenderCacheKey {
	document_revision: string;
	plan_hash: string;
	frame: number;
	source_fingerprint: string;
	font_fingerprint: string;
	lut_fingerprint: string;
	clip_fingerprint: string;
	effect_fingerprint: string;
	keyframe_fingerprint: string;
	global_settings_fingerprint: string;
	coverage_fingerprint: string;
	draw_width: number;
	draw_height: number;
	fps: string;
	color_mode: string;
	alpha_mode: string;
	renderer_version: string;
	backend: string;
}

export interface RenderCacheRequest {
	op: "reserve" | "publish" | "cancel";
	key: RenderCacheKey;
	payload?: Uint8Array;
}

export interface RenderSolidResponse {
	enabled: boolean;
	status: string;
	cache_hit: boolean;
	payload: Uint8Array | null;
}

export interface RenderCacheResponse {
	enabled: boolean;
	status: string;
	cache_hit: boolean;
	payload: Uint8Array | null;
}

/** One 영상 버전 (#2205): a CapCut draft the video is linked to (`GET .../versions`, apps/server/src/project-versions.ts). */
export interface ProjectVersion {
	id: string;
	name: string;
	path: string;
	/** When the draft was last written (ISO). */
	changed_at: string;
	/** CapCut's own cover, or a frame Fishcut draws when the draft has no cover of its own. */
	picture: "cover" | "drawn";
	/** Served like a project's poster (`daemon.poster`). */
	picture_url: string;
}

/** What the daemon answers to "would the draft be moved to the Trash now" (`GET .../capcut-trash`, #2084). */
export type CapcutTrashCheck =
	| { can: true; draft: string }
	| { can: false; code: string; message: string };

/** One value a refused case would put only in fishcut.json (the judgement's own list, #1534). */
export interface DraftRefusedField {
	owner: "track" | "segment" | "asset";
	id: string;
	/** The field's own name as the document has it (`exposure`, `muted`), without a `props.` or `keyframes.` path. */
	field: string;
	/** The refused value is the field's keyframes, not its plain value. */
	keyframes?: boolean;
}

/** The daemon's judgement of one case of `judgeDraft`: what the real apply of those commands would answer. */
export interface DraftVerdict {
	/** Set only where the real apply would answer 409 `draft_*`. */
	refused?: {
		code: string;
		message: string;
		fields?: DraftRefusedField[];
		/** `{segments, reimport}` when 조각 outside the CapCut draft block the edit (#1561). */
		details?: { segments?: string[]; reimport?: string };
	};
	/** The document itself rejects the commands (the real apply's 422); nothing to do with the draft. */
	error?: { code: string; message: string };
	warnings: string[];
}

export interface DraftJudgeAnswer {
	/** The committed revision the daemon judged against. */
	revision: number;
	verdicts: { [key: string]: DraftVerdict };
}

/** A command as the daemon takes it (`packages/core/commands`). */
export interface CommandJson {
	type: string;
	params: { [key: string]: Json };
}

export interface CommandError {
	index: number;
	type: string;
	path: string;
	code: string;
	message: string;
}

export interface ApplyAnswer {
	revision: number;
	changed_ids: string[];
	entry: HistoryEntrySummary | null;
}

export interface ImportAnswer {
	/** Workspace phone imports register the asset in the same request. */
	asset_id?: string;
	path: string;
	/** `reference` only when the file was sent with `as: "reference"` (glossary 레퍼런스). */
	kind: "video" | "image" | "audio" | "reference";
	asset: { [key: string]: Json };
	default_duration_us: number | null;
}

/** `checkStyle` of packages/core/templates as the daemon answers it. */
export interface StyleReport {
	ok: boolean;
	style: string;
	frame: string;
	duration_us: number;
	checks: {
		id: string;
		level: "error" | "warn";
		ok: boolean;
		message: string;
		value?: number | string;
		limit?: number | string;
	}[];
	checklist: { item: string; check: string | null }[];
}

/**
 * The 지표 page's read model (GET /api/publishing/metrics). The type is the core's own, so a metric key or a field the
 * daemon does not send does not compile here.
 */
export type MetricsAnswer = PublishingMetricsRead;
/** What GET /api/publishing/captions answers (#2865): the post's caption lines, or why there are none. */
export type PostCaptionsAnswer = { ok: true; post: string } & PostCaptions;
export type { CaptionLine, PostCaptions } from "@fishcut/core/project";
export type {
	ChannelAnalysisRead,
	ChannelMetricsRead,
	ChannelSyncAnswer,
	ChannelSyncResult,
	ChannelSyncState,
	ChannelSyncStatus,
	MetricsObservation,
	MetricsVideoRead,
	SyncError,
} from "@fishcut/core/publishing/metrics-read";
export {
	type ChannelMetricVideo,
	channelMetricVideos,
} from "@fishcut/core/publishing/metrics-read";

/** One fetch of a finished publish's numbers; a number a service does not give is a `gap` with its reason. */
export interface PublishSnapshot {
	recordId: string;
	platform: string;
	fetchedAt: string;
	values: Partial<Record<MetricName, number>>;
	gaps: { metric: MetricName | "all"; reason: GapReason }[];
}

export interface PublishCopyState {
	copy: {
		title: string;
		description: string;
		tags: string[];
		pinnedComment: string;
	} | null;
	history: {
		at: string;
		label: string;
		copy: NonNullable<PublishCopyState["copy"]>;
	}[];
}

export interface PublishConnection {
	id: string;
	/** A platform, or "drive" (Google Drive, a storage connection). */
	platform: string;
	status: "waiting" | "choose" | "connected" | "failed";
	/** Only on the socket: over the port the daemon opens the sign-in in the browser itself and keeps the address. */
	authorizeUrl?: string;
	/** Instagram with your own app: the person pastes the address the sign-in ended on. */
	paste?: boolean;
	choices?: { igUserId: string; username: string; pageName: string }[];
	error?: StoredFailure;
}

/** The desktop opens the consent page. No authorization URL is exposed over HTTP. */
export type BusinessConnection = Omit<TikTokBusinessConnection, "authorizeUrl">;
const business = "/api/publishing/tiktok-business";
const businessConnection = (id: string) =>
	`${business}/connections/${encodeURIComponent(id)}`;

export interface ExportCodecAvailability {
	id: string;
	available: boolean;
	reason: string | null;
}

export interface JobRecord {
	id: string;
	type: string;
	project_id: string;
	status: "queued" | "running" | "done" | "failed" | "canceled";
	progress: number;
	message: string | null;
	result: { [key: string]: Json } | null;
	error: string | null;
	/** Why it failed, in parts (#2222). Absent from older daemons. */
	failure?: ErrorBody | null;
}

/** A job's status in the screen's words: the one table every progress line and failure line reads (#1681). */
const JOB_STATUS_TEXT: Record<JobRecord["status"], string> = {
	queued: "대기 중",
	running: "진행 중",
	done: "끝남",
	failed: "실패",
	canceled: "취소됨",
};

export const jobStatusText = (status: JobRecord["status"]): string =>
	JOB_STATUS_TEXT[status] ?? "상태 모름";

export type { ModelSummary };

/** `POST /api/bundles/import`: the new project's hash, library sounds taken back, files still missing by sha256. */
export interface BundleImport {
	document_hash: string;
	files: number;
	restored: { asset_id: string; library_id: string; path: string }[];
	missing: (BundleOmission & { relink: string })[];
}

/** A sound of the shared audio library (`GET /api/library/audio/:id`). */
export interface LibrarySound {
	id: string;
	/** False when no library index on this machine names the id. */
	listed: boolean;
	kind: string;
	name: string;
	/** False when the index lists it but this machine does not have the file. */
	available: boolean;
	file_name: string;
	/** Where the file is served when available. */
	url: string | null;
}

/** A 기본 소리 of the video's frame (`GET /api/projects/:id/default-sounds`): what the job would lay. */
export interface FrameSound {
	/** Its library id. */
	id: string;
	name: string;
	artist: string;
	/** On this machine; else the job fetches it first. */
	available: boolean;
	/** How large the file to fetch is; null when it is here. */
	bytes: number | null;
}

/** The frame's default music and title card sound; null for one the frame does not have. */
export interface DefaultSounds {
	bgm: FrameSound | null;
	card_sfx: FrameSound | null;
}

/** A search source of 사진과 영상 검색 (`GET /api/visual-search/sources`); keys by name and presence only. */
export interface VisualSource {
	id: string;
	label: string;
	description: string;
	/** Works with no key: the source the panel starts on. */
	default: boolean;
	key_required: boolean;
	key_present: boolean;
	key_names: string[];
	/** Where a person makes a key, or null for a source with no key at all. */
	signup_url: string | null;
	terms_url: string;
	/** The source's home page, linked next to its results. */
	home_url: string;
	/** Its terms ask for its logo next to its results (Coverr): the page loads it from the daemon. */
	brand_logo: boolean;
	kinds: VisualKind[];
}

export type VisualKind = "photo" | "illustration" | "video";

/** One result of 사진과 영상 검색: the daemon's preview paths, never the source's file addresses. */
export interface VisualItem {
	source: string;
	id: string;
	title: string;
	author: string;
	author_url: string | null;
	license_group: string;
	license_id: string;
	license_label: string;
	license_url: string;
	/** `required`: the 출처 표기 line goes into the description when this is used. */
	license_credit: "required" | "optional";
	/** False only for the Coverr API: never in a post that earns money. */
	license_commercial: boolean;
	/** What the credit line states after the license (CC BY-SA, NASA, Coverr API), or null. */
	license_condition: string | null;
	attribution_text: string;
	source_url: string;
	media: "image" | "video";
	kind: VisualKind;
	width: number | null;
	height: number | null;
	duration_ms: number | null;
	/** The still, a daemon path. */
	preview: string;
	/** A video's small moving preview, a daemon path, or null. */
	preview_video: string | null;
}

export interface VisualSearchAnswer {
	source: string;
	items: VisualItem[];
	page: number;
	page_count: number | null;
	total: number | null;
	dropped: number;
	licenses: string[];
}

/** A row of the 오디오 tool's library list (`GET /api/library/audio`). */
export interface LibraryListing {
	id: string;
	/** `bgm` (음악) or `sfx` (효과음). */
	kind: "bgm" | "sfx";
	name: string;
	artist: string;
	duration_us: number;
	use_for: string[];
	tier: string;
	/** False when the index lists it but this machine does not have the file. */
	available: boolean;
}

/**
 * How the daemon spells the shared audio pack's install command (#2278): `fishcut library install` when it runs from
 * fishcut.app, `./fishcut library install` from a checkout. `menu` is the app menu item that makes the terminal command
 * (null in a checkout). The screen shows both as they are.
 */
export interface LibraryInstallHint {
	command: string;
	menu: string | null;
}

/** The 오디오 tool's library list with the install hint (`GET /api/library/audio`). */
export interface LibraryList {
	sounds: LibraryListing[];
	/** Missing from a daemon older than #2278 (a build the banner already names); the screen then names no command. */
	install?: LibraryInstallHint;
}

/** A 소리 검색 source (`GET /api/audio-search/sources`). */
export interface AudioSearchSourceRow {
	id: string;
	label: string;
	/** Works with no key. */
	default: boolean;
	key_required: boolean;
	key_present: boolean;
	key_names: string[];
	terms_url: string;
	/** Its terms ask for its logo next to its results (Coverr): the page loads it from the daemon. */
	brand_logo: boolean;
}

/** One 소리 검색 result as the daemon shows it: no source file address, the daemon's preview path instead. */
export interface AudioSearchHit {
	source: string;
	id: string;
	title: string;
	author: string;
	duration_ms: number | null;
	/** A family of the allowed licenses (`cc0`, `pd`, `by`, `by-sa`, `site`, `nc`). */
	license_group: string;
	license_id: string;
	license_label: string;
	/** `required`: a post must carry this file's credit line (CC BY, CC BY-SA, ...). */
	license_credit: "required" | "optional";
	/** false: only for posts that make no money (Coverr's API videos). */
	license_commercial: boolean;
	/** What the credit line states after the license (CC BY-SA's share-alike condition), or null. */
	license_condition: string | null;
	source_url: string;
	via: string | null;
	kind: "sfx" | "bgm" | null;
	/** `/api/audio-search/preview/:source/:id`, same origin. */
	preview: string;
}

export interface AudioSearchPage {
	source: string;
	items: AudioSearchHit[];
	page: number;
	page_count: number | null;
	total: number | null;
}

/** 기본 소리 묶음 (`GET /api/library/starter`). */
export interface StarterStatus {
	answer: "installed" | "declined" | null;
	total: number;
	installed: number;
	sfx: number;
	bgm: number;
}

/** A font the document's text uses: the file the daemon picked, to register under exactly this weight. */
/** `GET .../media/:asset/peaks`: one byte per bucket (base64), 0..255 = 0..1 of full scale. */
export type PeaksAnswer =
	| { ready: false; retry_ms: number }
	| {
			ready: true;
			sha256: string;
			peaks_per_second: number;
			duration_us: number;
			peaks: string;
	  };

export interface FontInfo {
	family: string;
	weight: number;
	url: string;
}

/**
 * `GET <poster_url>` (프로젝트 포스터, #1957): the JPEG when it is drawn, "pending" while the daemon draws it (202: ask
 * again after `retryMs`), "none" when the daemon says there is nothing to show (200 `poster: false`: an empty document,
 * a blank frame, files the renderer cannot read, a failed draw): the card shows its frame poster or blueprint cover
 * then. Any other answer (401, 404, 500, a broken body) throws, so a picture already shown stays.
 */
export type PosterAnswer =
	| { state: "ready"; blob: Blob }
	| { state: "pending"; retryMs: number }
	| { state: "none" };

async function poster(
	url: string,
	signal?: AbortSignal,
): Promise<PosterAnswer> {
	const res = await fetch(url, {
		credentials: "same-origin",
		// `poster_url` contains the daemon instance and document revision. A ready
		// response is therefore immutable for this URL and can be reused by cards
		// that are remounted while navigating the start window.
		cache: "force-cache",
		...(signal ? { signal } : {}),
	});
	if (res.status === 202) {
		const body = (await res.json().catch(() => ({}))) as {
			retry_ms?: number;
		};
		return { state: "pending", retryMs: body.retry_ms ?? 1000 };
	}
	const type = res.headers.get("content-type") ?? "";
	if (res.status === 200 && type.startsWith("image/"))
		return { state: "ready", blob: await res.blob() };
	if (res.status === 200 && type.includes("json")) {
		const body = (await res.json().catch(() => null)) as {
			poster?: unknown;
		} | null;
		if (body?.poster === false) return { state: "none" };
	}
	throw new Error(
		`poster: unexpected answer ${res.status} (${type || "no type"})`,
	);
}

export interface CommittedEvent {
	revision: number;
	saved: boolean;
	reason: string;
	changed_ids: string[];
	entry: HistoryEntrySummary | null;
}

/** A model service's account sign-in (#2590). */
export interface AgentSignInAnswer {
	ok: true;
	sign_in: PiAgentSignIn | null;
}

export interface KeysAnswer {
	keys: KeyRow[];
	keychain_service: string;
	/** The row the call was about (save, remove, check). */
	key?: KeyRow;
}

const project = (id: string) => `/api/projects/${encodeURIComponent(id)}`;

/** Glossary 내 읽기 사전: a reading the person set for every video (`/api/readings`, kept in the daemon's data folder). */
export interface UserReading {
	written: string;
	language: string;
	spoken: string;
}

/** Glossary 내 프리셋: a text style preset the person saved, kept in the daemon's data folder (`/api/text-styles`). */
export interface MyPreset {
	id: string;
	label: string;
	saved_at: string;
	props: { [field: string]: Json };
}

/** Glossary 목소리 프리셋: a shared one (`voice-presets.json`, has `source`) or one of mine (`/api/voice-presets`, has `saved_at`). */
export interface VoicePresetRow {
	id: string;
	label: string;
	language: string;
	model: string;
	voice?: string;
	voice_mode?: string;
	rate: number;
	instruct?: string;
	/** Shared presets only: where the decision is written. */
	source?: string;
	/** 내 목소리 프리셋 only. */
	saved_at?: string;
}

/** What `POST /api/voice-presets` takes; a `rate` left out is the model's shared rate, else the language estimate. */
export interface VoicePresetBody {
	label: string;
	language: string;
	model: string;
	voice?: string;
	voice_mode?: string;
	rate?: number;
	instruct?: string;
}

/** A channel a video can go to (glossary 올릴 채널, #2290). */
export interface VideoChannel {
	id: string;
	platform: string;
	name: string;
	/** Its 기본 목소리: a voice preset's id. */
	voice_preset: string | null;
}

export interface VideoChannelAnswer {
	/** One was picked for this video, or it was said to go to none. */
	picked: boolean;
	channel: string | null;
	/** Nothing is picked yet: the one to show first. */
	suggested: string | null;
	channels: VideoChannel[];
}

/** Which voice would read a narration, and why (glossary 목소리를 고르는 순서). */
export interface NarrationVoiceAnswer {
	language: string;
	voice_from: VoiceFrom;
	preset: { id: string; label: string } | null;
	model: string;
	voice: Voice;
	rate: number;
	paid: boolean;
	channel: {
		id: string;
		/** Why its 기본 목소리 does not read. */
		unused: "unset" | "named" | "language" | null;
	} | null;
}

export interface ModelDownload {
	id: string;
	provider: string;
	model: string;
	status: "queued" | "running" | "done" | "failed" | "canceled";
	progress: number;
	message: string | null;
	error: string | null;
	created_at: string;
	finished_at: string | null;
}

// The daemon coalesces by provider AND credential revision. A page cannot key safely by provider alone:
// API-key settings may change while a prior metadata request is pending.
// Requests from several panels can still ask the same catalog at once. Share only the in-flight promise, so a later
// settings change starts a fresh request as soon as the current one settles.
const catalogInFlight = new Map<string, Promise<unknown>>();

function coalesceCatalog<T>(
	key: string,
	request: () => Promise<T>,
): Promise<T> {
	const running = catalogInFlight.get(key) as Promise<T> | undefined;
	if (running) return running;
	const next = request();
	catalogInFlight.set(key, next);
	const clear = () => {
		if (catalogInFlight.get(key) === next) catalogInFlight.delete(key);
	};
	next.then(clear, clear);
	return next;
}

/** Wait for a shared catalog read, then issue one fresh read for every caller waiting on the same settings change. */
function refreshCatalog<T>(key: string, request: () => Promise<T>): Promise<T> {
	const running = catalogInFlight.get(key) as Promise<T> | undefined;
	return running
		? running.then(() => coalesceCatalog(key, request))
		: coalesceCatalog(key, request);
}

const readProviders = () =>
	call<{ providers: ProviderDiscovery[] }>("/api/providers", {
		// Provider readiness changes after settings and local server probes. Never reuse a browser-cached list.
		cache: "no-store",
	}).then((r) => r.providers);

const readModels = (query: string) =>
	call<{ models: ModelSummary[] }>(`/api/models${query}`, {
		cache: "no-store",
	}).then((r) => r.models);

function ensureProvider(id: string): Promise<ProviderDiscovery> {
	return call<{ provider: ProviderDiscovery }>(
		`/api/providers/${encodeURIComponent(id)}`,
		{ cache: "no-store" },
	).then((r) => r.provider);
}

function providers(): Promise<ProviderDiscovery[]> {
	return coalesceCatalog("providers", readProviders);
}

function refreshProviders(): Promise<ProviderDiscovery[]> {
	return refreshCatalog("providers", readProviders);
}

function models(capability?: string): Promise<ModelSummary[]> {
	const query = capability
		? `?capability=${encodeURIComponent(capability)}`
		: "";
	return coalesceCatalog(`models:${capability ?? "*"}`, () =>
		readModels(query),
	);
}

function refreshModels(capability?: string): Promise<ModelSummary[]> {
	const query = capability
		? `?capability=${encodeURIComponent(capability)}`
		: "";
	return refreshCatalog(`models:${capability ?? "*"}`, () => readModels(query));
}

function agentPath(id: string | undefined): string {
	return id === undefined ? "/api/agent/workspace" : `${project(id)}/agent`;
}

export function agentConversationQuery(conversation?: string): string {
	return conversation
		? `?conversation=${encodeURIComponent(conversation)}`
		: "";
}
function workspaceProjects(
	options?: Pick<RequestInit, "cache" | "redirect" | "signal">,
) {
	return call<{ projects: ProjectSummary[]; ai_enabled?: boolean }>(
		"/api/projects",
		options,
	);
}

/** Whether the device this page runs on may use the AI 작업실 on the remote address (`GET /api/tailnet/device`, #2155). */
export type TailnetDeviceState =
	| "allowed"
	| "device_off"
	| "login_mismatch"
	| "no_identity"
	| "unverified";

/** A device of the tailnet that reached the remote address, as the Mac lists it (`GET /api/tailnet-devices`). */
export interface TailnetDeviceRow {
	id: string;
	name: string;
	first_seen: string;
	last_seen: string;
	ai_enabled: boolean;
}

export interface SkillSummary {
	name: string;
	description: string;
	enabled: boolean;
	bundled: boolean;
	frame?: string;
	styles: string[];
	/** Script style id to the address of the example poster in the skill's own folder (absent on an older daemon). */
	posters?: Record<string, string>;
}
export interface SkillManagement {
	skills: SkillSummary[];
	diagnostics: {
		name: string;
		message: string;
		notice?: boolean;
		restorable?: true;
	}[];
}
export interface SkillDetail {
	name: string;
	content: string;
	folder: string;
	files: string[];
	textStyles: string[];
}

export const daemon = {
	skillManagement: (signal?: AbortSignal) =>
		call<SkillManagement>("/api/skills/manage", {
			cache: "no-store",
			...(signal ? { signal } : {}),
		}),
	skillDetail: (name: string, signal?: AbortSignal) =>
		call<SkillDetail>(`/api/skills/detail?${new URLSearchParams({ name })}`, {
			cache: "no-store",
			...(signal ? { signal } : {}),
		}),
	skillTemplates: (signal: AbortSignal) =>
		call<{
			skill_templates?: import("@fishcut/core/templates").SkillTemplateData;
			skill_revision?: string;
		}>("/api/templates?skills=1", { cache: "no-store", signal }),
	workspaceProjects,
	tailnetDeviceState: (signal?: AbortSignal) =>
		call<{ state: TailnetDeviceState; device?: { name: string } }>(
			"/api/tailnet/device",
			{ cache: "no-store", ...(signal ? { signal } : {}) },
		),
	tailnetDevices: () =>
		call<{ devices: TailnetDeviceRow[] }>("/api/tailnet-devices", {
			cache: "no-store",
		}),
	setTailnetDeviceAi: (id: string, enabled: boolean) =>
		call<{ ok: true }>(`/api/tailnet-devices/${encodeURIComponent(id)}`, {
			method: "PUT",
			body: JSON.stringify({ ai_enabled: enabled }),
		}),
	/** Which outside agents read Fishcut's skill (#2591). The daemon reads the links and changes none. */
	externalAgents: () =>
		call<{ agents: ExternalAgentState[] }>("/api/external-agents", {
			cache: "no-store",
		}),
	/** `/health`: the daemon's build (with `cli`, shared/lib/cli-hint.ts), where it listens and what it is doing. */
	health: () =>
		call<{ public_url: string | null; cli?: unknown }>("/health", {
			cache: "no-store",
		}),
	workspacePublicUrl: () =>
		call<{ public_url: string | null }>("/health").then(
			(health) => health.public_url,
		),
	/** The workspace's paired phones. The daemon also pairs one project (CLI `phone pair --project`); the screen does not (#2166). */
	listPhones: () =>
		call<{
			devices: { id: string; name: string; ai_enabled?: boolean }[];
			pending_expires_at: string | null;
		}>("/api/phone-pairing"),
	createPhoneLink: () =>
		post<{ url: string; expires_at: string }>("/api/phone-pairing", {}),
	setWorkspacePhoneAi: (device: string, enabled: boolean) =>
		call<{ ok: true }>(
			`/api/phone-pairing/workspace/devices/${encodeURIComponent(device)}`,
			{ method: "PUT", body: JSON.stringify({ ai_enabled: enabled }) },
		),
	revokePhone: (device: string) =>
		call<{ ok: true }>(
			`/api/phone-pairing/workspace/devices/${encodeURIComponent(device)}`,
			{
				method: "DELETE",
			},
		),
	redeemWorkspacePhone: (key: string, name: string) =>
		call<{ ok: true }>("/api/phone-pairing/redeem", {
			method: "POST",
			body: JSON.stringify({ key, name }),
			redirect: "error",
		}),
	redeemPhone: (id: string, key: string, name: string) =>
		post<{ project_id: string }>(`${project(id)}/phone-pairing/redeem`, {
			key,
			name,
		}),
	ensureProvider,
	poster,
	/** 내 읽기 사전: the readings set for every video. */
	userReadings: () =>
		call<{ entries: UserReading[] }>("/api/readings").then((r) => r.entries),
	/** Sets a reading of 내 읽기 사전 (spoken absent: removes it); the answer is the whole list. */
	setUserReading: (body: {
		written: string;
		language: string;
		spoken?: string;
	}) =>
		post<{ entries: UserReading[] }>("/api/readings", { ...body }).then(
			(r) => r.entries,
		),
	/** 내 프리셋, oldest first. */
	myPresets: () =>
		call<{ presets: MyPreset[] }>("/api/text-styles").then((r) => r.presets),
	/** Saves a text's look as a 내 프리셋. */
	saveMyPreset: (label: string, props: { [field: string]: Json }) =>
		post<{ preset: MyPreset }>("/api/text-styles", { label, props }).then(
			(r) => r.preset,
		),
	removeMyPreset: (id: string) =>
		call<{ presets: MyPreset[] }>(
			`/api/text-styles/${encodeURIComponent(id)}`,
			{ method: "DELETE" },
		).then((r) => r.presets),
	/** 목소리 프리셋: the shared ones and mine (mine oldest first). */
	voicePresets: () =>
		call<{ shared: VoicePresetRow[]; mine: VoicePresetRow[] }>(
			"/api/voice-presets",
		),
	/** Saves 내 목소리 프리셋 with an id the daemon makes. */
	saveVoicePreset: (body: VoicePresetBody) =>
		post<{ preset: VoicePresetRow }>("/api/voice-presets", { ...body }).then(
			(r) => r.preset,
		),
	removeVoicePreset: (id: string) =>
		call<{ mine: VoicePresetRow[] }>(
			`/api/voice-presets/${encodeURIComponent(id)}`,
			{ method: "DELETE" },
		).then((r) => r.mine),
	/** 시험 듣기 of a local model's preset: a fixed line of its language, read at the first ask. */
	voicePresetSampleUrl: (id: string) =>
		`/api/voice-presets/${encodeURIComponent(id)}/sample`,
	videoChannel: (id: string) =>
		call<VideoChannelAnswer>(`${project(id)}/publishing/channel`),
	/** Picks the channel a video goes to by its id; null: it goes to none. */
	pickVideoChannel: (id: string, channel: string | null) =>
		post<VideoChannelAnswer>(`${project(id)}/publishing/channel`, { channel }),
	/** Who reads when no voice is named for this video. `channel`: the one asked about, "" for none. */
	narrationVoice: (
		id: string,
		ask: { style: string; language: string; channel: string },
	) =>
		call<NarrationVoiceAnswer>(
			`${project(id)}/speech/voice?${new URLSearchParams(ask)}`,
		),
	/** A channel's 기본 목소리: a voice preset's id, or null for none. */
	setChannelVoice: (channel: string, preset: string | null) =>
		post<object>(
			`/api/publishing/channels/${encodeURIComponent(channel)}/defaults`,
			{ voice_preset: preset },
		),
	providers,
	refreshProviders,
	refreshModels,
	startModelDownload: (provider: string, model: string) =>
		post<{ download: ModelDownload }>(
			`/api/providers/${encodeURIComponent(provider)}/models/${encodeURIComponent(model)}/download`,
			{},
		).then((r) => r.download),
	modelDownload: (id: string) =>
		call<{ download: ModelDownload }>(
			`/api/model-downloads/${encodeURIComponent(id)}`,
		).then((r) => r.download),
	cancelModelDownload: (id: string) =>
		post<{ download: ModelDownload }>(
			`/api/model-downloads/${encodeURIComponent(id)}/cancel`,
			{},
		).then((r) => r.download),
	registerVoice: (input: {
		name: string;
		language: string;
		text: string;
		audio: Blob;
	}) => {
		const form = new FormData();
		form.set("name", input.name);
		form.set("language", input.language);
		form.set("text", input.text);
		form.set("audio", input.audio, "recording.webm");
		return call<{ voice: { id: string; duration_us: number } }>("/api/voices", {
			method: "POST",
			body: form,
		}).then((r) => r.voice);
	},
	refreshProvider: (id: string) =>
		call<{ provider: ProviderDiscovery }>(
			`/api/providers/${encodeURIComponent(id)}/refresh`,
			{ method: "POST" },
		).then((r) => r.provider),
	configureProvider: (id: string, model_paths: Record<string, string>) =>
		call<{ provider: ProviderDiscovery }>(
			`/api/providers/${encodeURIComponent(id)}/config`,
			{ method: "PUT", body: JSON.stringify({ model_paths }) },
		).then((r) => r.provider),
	selectProviderModel: (
		provider: string,
		id: string,
		options: SelectedOptions,
	) =>
		call<{ model: ModelSummary }>(
			`/api/providers/${encodeURIComponent(provider)}/models/select`,
			{ method: "POST", body: JSON.stringify({ id, options }) },
		).then((r) => r.model),
	/** The 3D kit's modules (module.json as written) for the 3D cut fields (#837). */
	stage3dKit: () =>
		call<{ kit: Stage3dKit }>("/api/stage3d/kit").then((r) => r.kit),
	models,
	/** The API keys (glossary 연결 확인): name, state, source and the last free check of each; never a value. Saving and
	 * removing a key are not here: the daemon takes them on its socket only (CLI `keys set`, or the desktop bridge). */
	keys: () => call<KeysAnswer>("/api/keys"),
	/** One free call to the provider; the answer's `key.last` holds the result. */
	checkKey: (name: string) =>
		call<KeysAnswer>(`/api/keys/${encodeURIComponent(name)}/check`, {
			method: "POST",
		}),
	/** The same for every saved key that has a free check. */
	checkKeys: () => call<KeysAnswer>("/api/keys/check", { method: "POST" }),
	tikTokBusinessStatus: () => call<TikTokBusinessStatus>(business),
	startTikTokBusiness: (
		target: { mode: "accounts"; channel: string } | { mode: "discovery" },
	) =>
		post<{ connection: BusinessConnection; opened: boolean }>(
			`${business}/connect`,
			target,
		).then((res) => res.connection),
	tikTokBusinessConnection: (id: string) =>
		call<{ connection: BusinessConnection }>(businessConnection(id)).then(
			(res) => res.connection,
		),
	chooseTikTokAdvertiser: (id: string, advertiser: string) =>
		post<{ connection: BusinessConnection }>(
			`${businessConnection(id)}/choose`,
			{ advertiser_id: advertiser },
		).then((res) => res.connection),
	/** Publishing (glossary 게시): channels, the apps' names and presence, and the publish records; never a token or a secret. */
	publishing: () =>
		call<{
			channels: {
				id: string;
				platform: string;
				name: string;
				connected: boolean;
				defaults?: ChannelDefaults;
				/** When the person last went through the exposure settings (glossary 노출 점검). */
				exposureCheckedAt?: string;
				account?: { id: string; title: string };
				/** What the service says about the account (glossary 채널 설명); TikTok also gives the verified mark and the profile link (#1871). */
				profile?: {
					description: string | null;
					fetchedAt: string;
					unavailable?: string;
					verified?: boolean;
					link?: string;
				};
			}[];
			apps: {
				platform: string;
				/** A new connection can start (own app set up, or a built-in one in this build). */
				configured: boolean;
				/** The app client a new connection uses (glossary 내장 앱 클라이언트, 내 앱 클라이언트). */
				source: "built-in" | "own" | null;
				builtIn: boolean;
				own: boolean;
				/** Instagram and TikTok: the auth relay of the built-in app client. */
				relay: string | null;
				settings: { name: string; present: boolean }[];
				secret: { name: string; present: boolean; source: string | null };
			}[];
			records: {
				id: string;
				postId?: string;
				publishAt?: string;
				channelId: string;
				platform: string;
				status: string;
				title: string;
				url?: string;
				/** Why it failed or is uncertain; `failure` is absent in a record written before #2223. */
				error?: StoredFailure;
				/** What did not come with a post that was made. */
				warning?: StoredFailure;
			}[];
			/** Google Drive (glossary Drive 연결): who it is and whether a connection can start; never a token. */
			drive: {
				connected: boolean;
				account?: { email: string; name: string };
				connectedAt?: string;
				/** The folder renders are put in. */
				folder: string;
				/** A Google app client is set up, so a connection can start. */
				configured: boolean;
			};
			/** The kept numbers of each finished publish, oldest snapshot first (glossary 게시 지표). */
			metrics: { [recordId: string]: PublishSnapshot[] };
			keychain_service: string;
		}>("/api/publishing"),
	/** Keeps that the person went through the channel's exposure settings now (glossary 노출 점검, #2203). */
	checkExposure: (channel: string) =>
		post<{ checked_at: string }>(
			`/api/publishing/channels/${encodeURIComponent(channel)}/exposure-check`,
			{},
		),
	publishPreviewUrl: (id: string, sha256: string) =>
		`${project(id)}/publishing/preview?sha256=${encodeURIComponent(sha256)}`,
	publishSchedules: () =>
		call<{
			schedules: PublishSchedule[];
			sleep_hold: boolean;
			sleep_hold_error?: string;
		}>("/api/publishing/schedules"),
	createPublishSchedule: (
		id: string,
		params: Record<string, Json>,
		at: string,
	) =>
		post<{ schedule: PublishSchedule }>(`${project(id)}/publishing/schedules`, {
			params,
			at,
		}).then((r) => r.schedule),
	cancelPublishSchedule: (id: string) =>
		post<{ schedule: PublishSchedule }>(
			`/api/publishing/schedules/${encodeURIComponent(id)}/cancel`,
			{},
		).then((r) => r.schedule),
	publishManageRead: <T>(
		channel: string,
		action: string,
		params: Record<string, string> = {},
	) =>
		call<{ result: T }>(
			`/api/publishing/manage?${new URLSearchParams({ ...params, channel, action })}`,
		).then((r) => r.result),
	publishManageReview: (channel: string, params: Record<string, Json>) =>
		post<{ review: { hash: string; lines: string[] } }>(
			"/api/publishing/manage/review",
			{ channel, params },
		),
	publishManageApply: (
		channel: string,
		params: Record<string, Json>,
		approval: string,
	) =>
		post<{ result: Record<string, unknown> }>("/api/publishing/manage/apply", {
			channel,
			params,
			approval,
		}),
	/** With each video's newest curve only: the older ones are most of the answer and nothing draws them. */
	metrics: () =>
		call<MetricsAnswer>(`/api/publishing/metrics?curves=${CURVES_NEWEST}`),
	/** The captions of the project a post was published from, with their seconds (#2865); this computer only. */
	postCaptions: (postId: string) =>
		call<PostCaptionsAnswer>(
			`/api/publishing/captions?${new URLSearchParams({ post: postId })}`,
		),
	/** Every channel's sync state from the stored files (glossary 동기화, #1674): no service is called. */
	channelSyncStatus: () => call<ChannelSyncState>("/api/publishing/sync"),
	/**
	 * Syncs one channel (a press is the person's ask), or without a channel every channel, one after the other. The answer
	 * comes when the reads are done.
	 */
	syncChannels: (channel?: string) =>
		post<ChannelSyncAnswer>("/api/publishing/sync", channel ? { channel } : {}),
	/** The project's saved words and every step they went through (one step per edit). */
	publishCopy: (id: string) =>
		call<PublishCopyState>(`${project(id)}/publishing/copy`),
	/** Saves the words; the daemon makes one history step per change (`restore` goes back to an older step, as a new step). */
	savePublishCopy: (
		id: string,
		change:
			| {
					title?: string;
					description?: string;
					tags?: string[];
					pinned_comment?: string;
			  }
			| { restore: number },
	) =>
		post<PublishCopyState & { changed: boolean }>(
			`${project(id)}/publishing/copy`,
			change,
		),
	/** Starts a connection: the address the person opens to say yes (a person's step, never done by the page). */
	startConnection: (
		platform: string,
		name?: string,
		options?: {
			revenue?: boolean;
			manage?: boolean;
			direct_post?: boolean;
			audio?: boolean;
			hashtags?: boolean;
		},
	) =>
		post<{ connection: PublishConnection }>("/api/publishing/connect", {
			...options,
			platform,
			...(name ? { name } : {}),
		}).then((r) => r.connection),
	connection: (id: string) =>
		call<{ connection: PublishConnection }>(
			`/api/publishing/connections/${encodeURIComponent(id)}`,
		).then((r) => r.connection),
	/** Instagram: the address the sign-in ended on, pasted by the person. */
	completeInstagram: (id: string, pasted: string, igUserId?: string) =>
		post<{ connection: PublishConnection }>(
			`/api/publishing/connections/${encodeURIComponent(id)}/complete`,
			{
				...(pasted ? { pasted } : {}),
				...(igUserId ? { ig_user_id: igUserId } : {}),
			},
		).then((r) => r.connection),
	/** Every music and sound effect of the shared library (empty without a library index), and how to install its files. */
	librarySounds: () => call<LibraryList>("/api/library/audio"),
	/** 미리듣기: where the daemon serves a service voice's free sample (the daemon fetches and keeps it; 403 without the key). */
	voicePreviewUrl: (provider: string, voice: string) =>
		`/api/providers/${encodeURIComponent(provider)}/voices/${encodeURIComponent(voice)}/preview`,
	/** Where a library sound's file is served (for listening; 404 when this machine does not have it). */
	/** 사진과 영상 검색's sources with their key state (names and presence only). */
	visualSources: () =>
		call<{ sources: VisualSource[] }>("/api/visual-search/sources").then(
			(r) => r.sources,
		),
	/** One page of 사진과 영상 검색; the daemon calls the source, the page never does. */
	visualSearch: (p: {
		q: string;
		source: string;
		kind: VisualKind;
		orientation: "portrait" | "landscape" | "any";
		licenses?: string[];
		page?: number;
	}) => {
		const q = new URLSearchParams({
			q: p.q,
			source: p.source,
			kind: p.kind,
			orientation: p.orientation,
		});
		if (p.licenses) q.set("licenses", p.licenses.join(","));
		if (p.page) q.set("page", String(p.page));
		return call<VisualSearchAnswer>(`/api/visual-search?${q}`);
	},
	librarySoundUrl: (id: string) =>
		`/api/library/audio/${encodeURIComponent(id)}/file`,
	librarySound: (id: string) =>
		call<LibrarySound>(`/api/library/audio/${encodeURIComponent(id)}`),
	/** The library file as a File the import route takes (null when this machine does not have it). */
	async libraryFile(sound: LibrarySound): Promise<File | null> {
		if (!sound.url) return null;
		const res = await fetch(sound.url, { credentials: "same-origin" });
		if (!res.ok) return null;
		return new File([await res.blob()], sound.file_name);
	},
	audioSearchSources: () =>
		call<{ sources: AudioSearchSourceRow[] }>("/api/audio-search/sources").then(
			(r) => r.sources,
		),
	/** 소리 검색: the daemon asks the source; the page never calls it. */
	audioSearch: (q: {
		q: string;
		source: string;
		kind: "sfx" | "bgm" | "any";
		/** Left out: every allowed license (the daemon's default). */
		licenses?: readonly string[];
		page?: number;
	}) =>
		call<AudioSearchPage>(
			`/api/audio-search?${new URLSearchParams({
				q: q.q,
				source: q.source,
				kind: q.kind,
				...(q.licenses ? { licenses: q.licenses.join(",") } : {}),
				page: String(q.page ?? 1),
			})}`,
		),
	starterStatus: () => call<StarterStatus>("/api/library/starter"),
	declineStarter: () =>
		post<StarterStatus>("/api/library/starter", { answer: "declined" }),
	listProjects: (
		options?: Pick<RequestInit, "cache" | "redirect" | "signal">,
	) => workspaceProjects(options).then((r) => r.projects),
	openProject: (path: string, options: { create?: boolean; name?: string }) =>
		post<{ opened: boolean; project: ProjectSummary }>("/api/projects/open", {
			path,
			...(options.create ? { create: true } : {}),
			...(options.name ? { name: options.name } : {}),
		}),
	/** Opens the project that published `post` (#2658); one the person took off the list comes back to it. */
	openPostProject: (postId: string) =>
		post<{ opened: boolean; project: ProjectSummary }>("/api/projects/open", {
			post: postId,
		}),
	/**
	 * 새 판 of the project that published `post` (#2658), with the conversation about the video carried into the new
	 * project's own. `moved` is false when there was nothing to carry, or with a `reason` when it could not be.
	 */
	createEdition: (request: {
		post: string;
		conversation?: string;
		without_draft_changes?: true;
	}) =>
		post<{
			project: ProjectSummary;
			conversation?: { moved: boolean; reason?: string };
		}>("/api/projects/edition", request),
	/** A new project in a folder the daemon picks (#1017): `<projects-dir>/<yymmdd>-<slug>`, or `<yymmdd>-<hhmm>` without a name (#1733); the answer has its path. */
	createProject: (options: { name?: string } = {}) =>
		post<{ opened: boolean; project: ProjectSummary }>("/api/projects/open", {
			create: true,
			...(options.name ? { name: options.name } : {}),
		}),
	/** The 분석 프로젝트 of a video link (#2541): a new one, or the one this video already has. Not on the remote address. */
	openAnalysis: (url: string) =>
		post<CreateProjectAnswer & { project: ProjectSummary }>("/api/projects", {
			analysis: { url },
		} satisfies CreateProjectBody),
	/** A new video by its name alone (the daemon names one without it): what a tailnet device may ask (#2717). */
	makeProject: (name: string | undefined, request_id: string) =>
		post<{ project: ProjectSummary }>("/api/projects", {
			...(name ? { name } : {}),
			request_id,
		}),
	/** 이름 바꾸기: the document's name, one entry of its history. The daemon refuses an empty one. */
	renameProject: (id: string, name: string): Promise<ApplyAnswer> =>
		daemon.apply(
			id,
			{ type: "document.set_name", params: { name } } as CommandJson,
			"이름 바꾸기",
		),
	/** Take the project out of the daemon's list (#1733): its folder and files stay; open the folder again to bring it back. */
	closeProject: (id: string) =>
		post<{ closed: string }>(`${project(id)}/close`, {}),
	/**
	 * 완료로 옮기기 (`done`), 진행 중으로 되돌리기 (`active`), or the person's value dropped (`auto`, the publish records
	 * decide again) (#2083). The same call the CLI's `done` sends.
	 */
	setProjectDone: (id: string, state: "done" | "active" | "auto") =>
		post<{ project: ProjectSummary }>(`${project(id)}/done`, { state }),
	/** The 영상 버전 of a project (#2205), the last changed first. */
	projectVersions: (id: string) =>
		call<{ versions: ProjectVersion[] }>(`${project(id)}/versions`).then(
			(r) => r.versions,
		),
	/** Opens one version's CapCut draft as its draft project (#2216) and returns that project, for the editor. */
	openProjectVersion: (id: string, version: string) =>
		post<{ project: ProjectSummary }>(
			`${project(id)}/versions/${encodeURIComponent(version)}/open`,
			{},
		).then((r) => r.project),
	/** Whether the project's CapCut draft would be moved to the Trash now, and if not the first reason (#2084). Reads only. */
	capcutTrashCheck: (id: string) =>
		call<{ trash: CapcutTrashCheck }>(`${project(id)}/capcut-trash`),
	/** 초안 삭제 (#2084): moves the project's CapCut draft folder to the Trash. One confirmed call per draft; the daemon refuses while CapCut runs. */
	trashCapcutDraft: (id: string) =>
		post<{
			trashed: { draft: string; trashed_at: string };
			project: ProjectSummary;
		}>(`${project(id)}/capcut-trash`, { confirm: true }),
	getProject: (id: string) =>
		call<{ project: ProjectSummary; doc: VideoDocument; ai_enabled?: boolean }>(
			project(id),
		),
	agentConversations: (id?: string) =>
		call<{ ok: true; conversations: PiConversationSummary[] }>(
			id ? `${project(id)}/agent/conversations` : "/api/agent/conversations",
		),
	/** What Pi does now in the open projects (#2520): cheap to ask again and again, nothing is read from disk. */
	agentActivity: () =>
		call<{ ok: true; activity: PiProjectActivity[] }>("/api/agent/activity", {
			cache: "no-store",
		}),
	newAgentConversation: (id: string | undefined) =>
		post<{ ok: true; agent: PiAgentState }>(
			`${agentPath(id)}/conversations`,
			{},
		),
	getAgent: (id: string | undefined, conversation?: string) =>
		call<{ ok: true; agent: PiAgentState }>(
			`${agentPath(id)}${agentConversationQuery(conversation)}`,
		),
	/** The person's answer to one paid step the project's Pi asked for. */
	answerApproval: (
		projectId: string,
		id: string,
		approved: boolean,
		conversation?: string,
	) =>
		post<{ ok: true }>(
			`${project(projectId)}/agent/approval${conversation ? `?conversation=${encodeURIComponent(conversation)}` : ""}`,
			{ id, approved },
		),
	/** Makes and installs the template of a 구성 제안 (#2542); the project's summary then names the skill. */
	makeTemplateSkill: (projectId: string, id: string, conversation?: string) =>
		post<{ ok: true; agent: PiAgentState }>(
			`${project(projectId)}/agent/template${agentConversationQuery(conversation)}`,
			{ id },
		),
	/** The person's answer to one permission request, of a project's conversation or of one without a project (#2572). */
	answerPermission: (
		projectId: string | undefined,
		id: string,
		decision: PiPermissionAnswer,
		conversation?: string,
	) =>
		post<{ ok: true }>(
			`${agentPath(projectId)}/approval${agentConversationQuery(conversation)}`,
			{ id, decision },
		),
	/** The person's answer to the script or the draft on its card (#2791). */
	answerStageApproval: (
		projectId: string,
		id: string,
		approved: boolean,
		conversation?: string,
	) =>
		post<{ ok: true }>(
			`${agentPath(projectId)}/approval${agentConversationQuery(conversation)}`,
			{ id, stage_approved: approved },
		),
	/** 권한 모드 of one conversation; YOLO also runs the permission requests that wait in it (#2572). */
	setPermissionMode: (
		projectId: string | undefined,
		mode: PiPermissionMode,
		conversation?: string,
	) =>
		call<{ ok: true; agent: PiAgentState }>(
			`${agentPath(projectId)}/permission-mode${agentConversationQuery(conversation)}`,
			{ method: "PUT", body: JSON.stringify({ mode }) },
		),
	/** The 권한 모드 new conversations start in. */
	setDefaultPermissionMode: (mode: PiPermissionMode) =>
		call<{ ok: true; default_permission_mode: PiPermissionMode }>(
			"/api/agent/permission-mode",
			{ method: "PUT", body: JSON.stringify({ mode }) },
		),
	agentModels: () => call<{ ok: true } & PiAgentCatalog>("/api/agent/models"),
	agentProviders: () =>
		call<{ ok: true; providers: PiAgentProvider[] }>("/api/agent/providers"),
	/** How ready this computer's Claude Code is (#2826). The daemon looks at the program each time. */
	claudeCode: () =>
		call<{ ok: true; claude_code: ClaudeCodeStatus }>(
			"/api/agent/claude-code",
			{ cache: "no-store" },
		),
	/**
	 * Starts an account sign-in for a model service (#2590). The daemon opens the browser itself and keeps the address:
	 * the page reads how it goes with `agentSignIn`.
	 */
	startAgentSignIn: (provider: string) =>
		post<AgentSignInAnswer>("/api/agent/sign-in", { provider }),
	/** The last sign-in, also after it ended; null when there was none. */
	agentSignIn: () =>
		call<AgentSignInAnswer>("/api/agent/sign-in", { cache: "no-store" }),
	cancelAgentSignIn: () =>
		call<AgentSignInAnswer>("/api/agent/sign-in", { method: "DELETE" }),
	setAgentDefaultModel: (model: string | null) =>
		call<{ ok: true } & PiAgentCatalog>("/api/agent/models/default", {
			method: "PUT",
			body: JSON.stringify({ model }),
		}),
	setAgentDefaultThinking: (thinking_level: PiThinkingLevel | null) =>
		call<{ ok: true } & PiAgentCatalog>("/api/agent/thinking/default", {
			method: "PUT",
			body: JSON.stringify({ thinking_level }),
		}),
	promptAgent: (
		id: string | undefined,
		text: string,
		model?: string | null,
		conversation?: string,
		thinkingLevel?: PiThinkingLevel | null,
		/** Nobody answers a permission request of this turn (#2572): what would ask is declined at once. */
		unattended?: boolean,
		/** What the words are about (#2658, #2660); only a conversation without a project takes one. */
		about?: PromptAbout,
	) =>
		post<{ ok: true; agent: PiAgentState }>(
			`${agentPath(id)}/prompt${agentConversationQuery(conversation)}`,
			{
				text,
				...(model === undefined ? {} : { model }),
				...(thinkingLevel === undefined
					? {}
					: { thinking_level: thinkingLevel }),
				...(unattended ? { unattended } : {}),
				...about,
			},
		),
	steerAgent: (
		id: string | undefined,
		text: string,
		mode?: PiAgentSteerMode,
		conversation?: string,
	) =>
		post<{ ok: true; agent: PiAgentState }>(
			`${agentPath(id)}/steer${agentConversationQuery(conversation)}`,
			{
				text,
				...(mode === undefined ? {} : { mode }),
			},
		),
	cancelAgent: (id: string | undefined, conversation?: string) =>
		post<{ ok: true; agent: PiAgentState }>(
			`${agentPath(id)}/cancel${agentConversationQuery(conversation)}`,
			{},
		),
	textLayout: (id: string) =>
		call<{
			revision: number;
			families: string[];
			library_families: string[];
			table: TextTable;
			fonts: FontInfo[];
		}>(`${project(id)}/text-layout`),
	/** Put an online font (glossary 온라인 글꼴) in the project by catalogue id and served weight; a cache hit after the first time. */
	importFont: (id: string, input: { source_id: string; weight: number }) =>
		post<{
			font: {
				source_id: string;
				family: string;
				weight: number;
				downloaded: boolean;
			};
			families: string[];
		}>(`${project(id)}/fonts/import`, input),
	/** 그림체 프리셋 (glossary, #1616): the picker's list, in the registry's order; no prompt text. */
	imageStyles: () =>
		call<{
			styles: {
				id: string;
				label: string;
				label_en: string;
				palette: string | null;
				swatches: string[];
				preview_url: string | null;
			}[];
		}>("/api/image-styles").then((r) => r.styles),
	/** A colour lookup (필터, LUT) file from this Mac's CapCut files, by its path under CapCut's User Data folder. */
	lutUrl: (path: string) =>
		`/api/capcut-luts/file?path=${encodeURIComponent(path)}`,
	importLut: (id: string, cube: string) =>
		post<{ path: string }>(`${project(id)}/luts/import`, { cube }),
	projectLutUrl: (id: string, path: string) =>
		`${project(id)}/luts/file?path=${encodeURIComponent(path)}`,
	mediaUrl: (id: string, assetId: string) =>
		`${project(id)}/media/${encodeURIComponent(assetId)}`,
	renderCache: async (
		request: RenderCacheRequest,
	): Promise<RenderCacheResponse> => {
		const answer = await post<{
			enabled: boolean;
			status: string;
			cache_hit: boolean;
			payload: string | null;
		}>("/api/render/cache", {
			op: request.op,
			key: request.key as unknown as Json,
			...(request.payload ? { payload: encodeBase64(request.payload) } : {}),
		});
		return {
			...answer,
			payload: answer.payload ? decodeBase64(answer.payload) : null,
		};
	},
	renderSolid: async (plan: SolidRasterPlan): Promise<RenderSolidResponse> => {
		const answer = await post<{
			enabled: boolean;
			status: string;
			cache_hit: boolean;
			payload: string | null;
		}>("/api/render/cache", {
			op: "render_solid",
			raster_plan: plan as unknown as Json,
		});
		return {
			...answer,
			payload: answer.payload ? decodeBase64(answer.payload) : null,
		};
	},
	/** The audio of a 시험 듣기 (`speech.sample`'s `sample` name): a file under the data folder, not an asset. */
	speechSampleUrl: (id: string, name: string) =>
		`${project(id)}/speech-samples/${encodeURIComponent(name)}`,
	/** Waveform peaks of an asset that sounds (#1005); `ready: false` while the daemon still decodes it. */
	peaks: (id: string, assetId: string, waitMs?: number) =>
		call<PeaksAnswer>(
			`${project(id)}/media/${encodeURIComponent(assetId)}/peaks${waitMs === undefined ? "" : `?wait=${waitMs}`}`,
		),
	eventsUrl: (id: string) => `${project(id)}/events`,
	/** One stream per open window (#1014): the daemon counts it as activity; its `hello` is the daemon's build. */
	presenceUrl: "/api/presence",
	apply: (
		id: string,
		commands: CommandJson | CommandJson[],
		label: string,
		options: { group?: string; amendEntry?: string } = {},
	) =>
		post<ApplyAnswer>(`${project(id)}/apply`, {
			commands: commands as unknown as Json,
			label,
			...(options.group ? { group: options.group } : {}),
			...(options.amendEntry ? { amend_entry: options.amendEntry } : {}),
		}),
	/**
	 * A dry run of `commands` with the text layout of its result: the document the batch would make, not kept and not
	 * in the history, and the table and fonts to draw it with (a card's 미리 보기).
	 */
	dryRun: (id: string, commands: CommandJson | CommandJson[]) =>
		post<{ doc: VideoDocument; table: TextTable; fonts: FontInfo[] }>(
			`${project(id)}/apply`,
			{
				commands: commands as unknown as Json,
				label: "미리 보기",
				dry_run: true,
				text_layout: true,
			},
		),
	/**
	 * What a CapCut draft project would answer to each case of commands, judged against its committed draft without
	 * writing (`POST .../draft/judge`, #1534): the screen asks it for the controls on screen before they are pressed.
	 */
	judgeDraft: (id: string, cases: { [key: string]: CommandJson[] }) =>
		post<DraftJudgeAnswer>(`${project(id)}/draft/judge`, {
			cases: cases as unknown as Json,
		}),
	/** `base` is the `base_revision` the page read the history at: a newer edit is not undone in its place (409). */
	undo: (id: string, base?: string) =>
		post<{ undone: HistoryEntrySummary[]; revision: number }>(
			`${project(id)}/undo`,
			base ? { base_revision: base } : {},
		),
	redo: (id: string, base?: string) =>
		post<{ redone: HistoryEntrySummary[]; revision: number }>(
			`${project(id)}/redo`,
			base ? { base_revision: base } : {},
		),
	/** A CapCut draft project starts over from its draft as it is now (the way out of `draft_changed`, #1376). */
	reimportDraft: (id: string) =>
		post<{ revision: number }>(`${project(id)}/draft/reimport`, {}),
	gestureBegin: (id: string, label: string) =>
		post<{ gesture_id: string }>(`${project(id)}/gesture/begin`, { label }),
	gestureUpdate: (
		id: string,
		gestureId: string,
		commands: CommandJson | CommandJson[],
	) =>
		post<{ accepted: boolean; changed_ids: string[]; errors: CommandError[] }>(
			`${project(id)}/gesture/update`,
			{ gesture_id: gestureId, commands: commands as unknown as Json },
		),
	gestureCommit: (id: string, gestureId: string) =>
		post<{ entry: HistoryEntrySummary | null; revision: number }>(
			`${project(id)}/gesture/commit`,
			{ gesture_id: gestureId },
		),
	gestureCancel: (id: string, gestureId: string) =>
		post<{ canceled: boolean }>(`${project(id)}/gesture/cancel`, {
			gesture_id: gestureId,
		}),
	/** Upload a file into the project; `as: "reference"` takes a video and describes it as a reference asset. */
	importMedia: (
		id: string,
		file: File,
		as?: "reference",
		signal?: AbortSignal,
	) =>
		call<ImportAnswer>(
			`${project(id)}/import?name=${encodeURIComponent(file.name)}${as ? `&as=${as}` : ""}`,
			{
				method: "POST",
				body: file,
				headers: { "content-type": "application/octet-stream" },
				...(signal && { signal }),
			},
		),
	/** A photo or video for the video a conversation will make (#2718); the ID of the asset it becomes there. */
	sendRequestFile: (conversation: string, file: File, signal: AbortSignal) =>
		call<{ attachment: { asset_id: string } }>(
			`/api/agent/workspace/attachments?conversation=${encodeURIComponent(conversation)}&name=${encodeURIComponent(file.name)}`,
			{
				method: "POST",
				body: file,
				headers: { "content-type": "application/octet-stream" },
				signal,
			},
		).then((r) => r.attachment.asset_id),
	startJob: (id: string, type: string, params: { [key: string]: Json }) =>
		post<{ job: JobRecord }>(`${project(id)}/jobs`, { type, params }).then(
			(r) => r.job,
		),
	/** Which export codecs this machine's ffmpeg can make (the export dialog's codec list, #1145). */
	exportOptions: () =>
		call<{ codecs: ExportCodecAvailability[] }>("/api/export/options").then(
			(r) => r.codecs,
		),
	/** Open a bundle file the person picked as a new project in the projects folder (#673). */
	importBundle: (file: File) =>
		call<{ opened: boolean; project: ProjectSummary; bundle: BundleImport }>(
			"/api/bundles/import",
			{
				method: "POST",
				body: file,
				headers: { "content-type": "application/octet-stream" },
			},
		),
	defaultSounds: (id: string) =>
		call<DefaultSounds>(`${project(id)}/default-sounds`),
	styleCheck: (id: string, style: string) =>
		call<{ revision: number; report: StyleReport }>(
			`${project(id)}/style-check?style=${encodeURIComponent(style)}`,
		).then((r) => r.report),
	cancelJob: (jobId: string) =>
		post<{ job: JobRecord }>(
			`/api/jobs/${encodeURIComponent(jobId)}/cancel`,
			{},
		).then((r) => r.job),
	job: (jobId: string, waitSec = 0) =>
		call<{ job: JobRecord }>(
			`/api/jobs/${encodeURIComponent(jobId)}${waitSec ? `?wait=${waitSec}` : ""}`,
		).then((r) => r.job),
};

/**
 * Start a job and follow it until it ends (1 s long polls), reporting each state to `onProgress`. Throws when the
 * job does not end `done`.
 */
export async function runJob(
	projectId: string,
	type: string,
	params: Parameters<typeof daemon.startJob>[2],
	onProgress: (j: JobRecord) => void,
): Promise<JobRecord> {
	let job = await daemon.startJob(projectId, type, params);
	while (job.status === "queued" || job.status === "running") {
		onProgress(job);
		job = await daemon.job(job.id, 1);
	}
	onProgress(job);
	if (job.status !== "done") {
		const raw = job.error as unknown;
		if (
			raw &&
			typeof raw === "object" &&
			typeof (raw as { code?: unknown }).code === "string" &&
			typeof (raw as { message?: unknown }).message === "string"
		) {
			const candidate = raw as Partial<ErrorBody>;
			const body: ErrorBody = {
				code: candidate.code as string,
				message: candidate.message as string,
				retryable: candidate.retryable === true,
				next_command:
					typeof candidate.next_command === "string"
						? candidate.next_command
						: null,
				next_argv: Array.isArray(candidate.next_argv)
					? candidate.next_argv.filter(
							(value): value is string => typeof value === "string",
						)
					: null,
				...(candidate.details === undefined
					? {}
					: { details: candidate.details }),
			};
			throw new DaemonError(500, body);
		}
		// the daemon's text of a cancel is the English "cancelled": the status word says it
		const detail =
			job.status !== "canceled" && typeof raw === "string"
				? (jobErrorMessage({ error: raw.trim(), failure: job.failure }) ?? "")
				: "";
		throw new DaemonError(500, {
			code: `job_${job.status}`,
			message: detail
				? `작업 ${jobStatusText(job.status)}: ${detail}`
				: `작업 ${jobStatusText(job.status)}`,
			retryable: job.failure?.retryable === true,
			next_command: null,
			next_argv: null,
			...(job.failure
				? {
						details: { failure_code: job.failure.code, failure: job.failure },
					}
				: {}),
		});
	}
	return job;
}
