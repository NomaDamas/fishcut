// What publishing (glossary 게시) keeps and passes around. No type here holds a token: a token lives in the keychain
// (vault.ts) and only the code that sends a request reads it.
import type { PublishFailure, StoredFailure } from "./failure.ts";

export const PLATFORMS = ["youtube", "instagram", "tiktok"] as const;
export type Platform = (typeof PLATFORMS)[number];
export const PLATFORM_LABEL: Record<Platform, string> = {
	youtube: "YouTube",
	instagram: "Instagram",
	tiktok: "TikTok",
};
export const isPlatform = (value: unknown): value is Platform =>
	typeof value === "string" && (PLATFORMS as readonly string[]).includes(value);

/**
 * What the service itself says about the account (glossary 채널 설명): the YouTube channel description, the Instagram
 * biography. The words are the service's, kept as they came; they are not the common words of `defaults.description`
 * that Fishcut adds to every video. `description` is null when the service gave none or could not be asked, and
 * `unavailable` then says why (TikTok's bio needs a scope the connection does not have).
 * TikTok's profile also carries the verified mark and the address of the profile page (#1871), which the channel settings
 * show and nothing else uses; a service that gives neither leaves them out.
 */
export interface ChannelProfile {
	readonly description: string | null;
	/** ISO time the service was asked. */
	readonly fetchedAt: string;
	readonly unavailable?: string;
	/** TikTok `is_verified`; absent when the service did not say. */
	readonly verified?: boolean;
	/** TikTok `profile_web_link`, an `https:` address; absent when the service gave none. */
	readonly link?: string;
}

/** One account on one service, as the state file keeps it (glossary 게시 채널). */
export interface Channel {
	readonly id: string;
	readonly platform: Platform;
	/** The name the person calls it. */
	readonly name: string;
	/** The account on the service (a YouTube channel, an Instagram user, a TikTok open_id) and how it is shown. */
	readonly account?: { readonly id: string; readonly title: string };
	/** What the service says about the account; refreshed from the service (`publish profile`). */
	readonly profile?: ChannelProfile;
	/**
	 * The channel's own settings (glossary 채널 기본값): words that follow every video of this channel (the common description
	 * and tags; YouTube's category and privacy), which pinned comment text it uses (`pinnedVariant`, `pinnedOverrides`) and
	 * the voice that reads its videos (`voicePreset`).
	 */
	readonly defaults?: ChannelDefaults;
	/** ISO time the person last said they went through the service's exposure settings (glossary 노출 점검, exposure-check.ts). */
	readonly exposureCheckedAt?: string;
	readonly createdAt: string;
	/** When the channel's token was last saved; the token itself is only in the keychain. */
	readonly connectedAt?: string;
}

/** What `Channel.defaults` holds (`publish defaults`, `channel-defaults.ts`). */
export interface ChannelDefaults {
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly categoryId?: string;
	readonly privacyStatus?: Privacy;
	/**
	 * Which variant of a pinned comment template this channel uses (glossary 고정 댓글 판, for example `ko` or `en`). The
	 * person picks it for each channel; nothing infers it from the video's language (docs/decisions.md 2026-11-19).
	 */
	readonly pinnedVariant?: string;
	/** Per pinned comment template name: this channel's own text, used instead of the template's variant. */
	readonly pinnedOverrides?: Readonly<Record<string, string>>;
	/**
	 * The channel's 기본 목소리 (glossary, #2290): the id of a voice preset, a shared one or a 내 목소리 프리셋. It reads the
	 * narration of a video that goes to this channel (`PublishingStore.videoChannel`).
	 */
	readonly voicePreset?: string;
}

export type Privacy = "private" | "unlisted" | "public";
export const PRIVACY: readonly Privacy[] = ["private", "unlisted", "public"];

/**
 * A named pinned comment (glossary 고정 댓글 템플릿), saved once in the publishing state: one text for each variant key
 * (glossary 고정 댓글 판). A channel picks the variant it uses; a video names the template.
 */
export interface PinnedTemplate {
	readonly name: string;
	readonly variants: Readonly<Record<string, string>>;
}

/** The words of one video (glossary 게시 글). */
export interface PublishCopy {
	readonly title: string;
	readonly description: string;
	readonly tags: readonly string[];
	/** Words the person wrote for this video. When not empty they win over `pinnedTemplate`. */
	readonly pinnedComment: string;
	/** The name of a pinned comment template to use when `pinnedComment` is empty (resolved per channel, `pinned.ts`). */
	readonly pinnedTemplate?: string;
	/** What one service says differently: a field left out falls back to the common words. */
	readonly overrides?: Partial<
		Record<
			Platform,
			{ title?: string; description?: string; tags?: readonly string[] }
		>
	>;
}

export type RecordStatus = "uploading" | "complete" | "failed" | "uncertain";

/** The result of one publish (glossary 게시 기록). */
export interface PublishRecord {
	readonly id: string;
	readonly project: string;
	readonly channelId: string;
	readonly platform: Platform;
	/** What was sent: the file's name and sha256, so the same file is not sent twice to one channel. */
	readonly filename: string;
	readonly sha256: string;
	readonly bytes: number;
	readonly title: string;
	readonly privacy: Privacy;
	readonly status: RecordStatus;
	/** The post's id on its service. */
	readonly postId?: string;
	/** Last confirmed YouTube publication time, UTC. The service controls actual visibility. */
	readonly publishAt?: string;
	/** TikTok: the id of the publish (a draft in the inbox has no post id until the person posts it). */
	readonly publishId?: string;
	readonly url?: string;
	/** Instagram sent through Google Drive: the file in the 게시 폴더 (the publish backup). */
	readonly driveFileId?: string;
	/** Why it did not complete: a code, words and (since #2223) the structured failure; never a token. */
	readonly error?: StoredFailure;
	/** A `complete` publish the service carried out only in part, or whose link could not be read (#2223). */
	readonly warning?: StoredFailure;
	/** The review hash the person approved (review.ts). */
	readonly approval: string;
	readonly createdAt: string;
}

/** Which app client a connection uses (glossary 내장 앱 클라이언트, 내 앱 클라이언트; apps.ts). */
export type AppSource = "built-in" | "own";

/**
 * The credentials a connection saves in the keychain (JSON, base64url in the item). `app` is the app client that issued the
 * token: a refresh works only with that client. Credentials saved before #1120 have none and were made with the own app.
 */
export type Credentials =
	| {
			platform: "youtube";
			channelId: string;
			refreshToken: string;
			app?: AppSource;
	  }
	| {
			platform: "instagram";
			channelId: string;
			pageId: string;
			pageToken: string;
			/** The User token stays in the vault. Authorizations for these features are independent. */
			userToken?: string;
			audio?: boolean;
			hashtags?: boolean;
			app?: AppSource;
	  }
	| {
			platform: "tiktok";
			channelId: string;
			/**
			 * Your own app: TikTok's refresh token. The built-in app: the relay's sealed refresh token (glossary 연결 묶음),
			 * which only the relay opens, and only with this channel's open_id and `relay.deviceKey`.
			 */
			refreshToken: string;
			refreshExpiresAt?: string;
			app?: AppSource;
			/** Built-in app only: the device key the relay sealed this connection's refresh token to. */
			relay?: RelayDevice;
	  };

/**
 * One TikTok connection through the auth relay: the random device key its refresh token is sealed to, and the relay
 * address it was made with (refreshes and revokes go only there). Both stay in the keychain with the sealed token.
 */
export interface RelayDevice {
	readonly deviceKey: string;
	readonly url?: string;
}

/**
 * What the Google Drive connection saves in the keychain (#1591). Drive is a storage connection, not a publishing channel:
 * one per machine, under its own vault item (`DRIVE_ACCOUNT`). `app` is the app client that issued the token (a refresh
 * works only with that client), as for a channel.
 */
export interface DriveCredentials {
	refreshToken: string;
	app?: AppSource;
}

/** The Drive connection as the state file and the screen show it: who it is, never the token. */
export interface DriveState {
	readonly account: { readonly email: string; readonly name: string };
	readonly connectedAt: string;
}

/** A file the providers send in pieces: how big it is and how to read a range of it. */
export interface Payload {
	readonly size: number;
	read(offset: number, length: number): Promise<Uint8Array>;
}

/**
 * An error whose text is safe to show: it never carries a token or a secret, and none of the service's own words except a
 * refusal's type and status sentence that passed `rejectionWords` (http.ts, #1591).
 */
export class PublishError extends Error {
	constructor(
		readonly code: string,
		message: string,
		/** True when the post may exist on the service (a retry could make a second one). */
		readonly uncertain = false,
		/** What the call site knows about the failure (failure.ts, #2223); `failureOf` fills the rest from the code. */
		public failure?: Partial<PublishFailure>,
		/** The publish record that holds this failure, or that blocks the upload (`duplicate`). */
		public recordId?: string,
	) {
		super(message);
		this.name = "PublishError";
	}
}

/** The numbers the services give about a published video; a service gives the ones its API has (see `gaps`). */
export const METRIC_NAMES = [
	"views",
	"likes",
	"comments",
	"shares",
	"saves",
	"reach",
	"avgWatchSeconds",
	"retentionPercent",
	/** TikTok Business: viewers who finished the video, as a percentage. */
	"completionPercent",
	// the numbers a channel analysis sync reads beyond those (#1770), each only where its service has it:
	/** YouTube `engagedViews`: the count that keeps the old way of counting a Short's view. */
	"engagedViews",
	/** YouTube `estimatedMinutesWatched`. */
	"watchMinutes",
	"subscribersGained",
	"subscribersLost",
	/** Instagram `total_interactions` (likes, saves, comments and shares, net). */
	"totalInteractions",
	"reposts",
	/** Instagram `ig_reels_video_view_total_time` or TikTok Business `total_time_watched`, in seconds. */
	"watchTotalSeconds",
	/** Instagram `reels_skip_rate` as Instagram gives it. */
	"skipRate",
	/** Instagram and TikTok Business: accounts that followed after seeing the post. */
	"follows",
	"profileVisits",
	/**
	 * YouTube `views` of the Analytics report that gave `engagedViews`, kept for their ratio (초반 넘김) and shown nowhere
	 * else: `views` is the public count, which moves at once while that report lags by days.
	 */
	"reportedViews",
] as const;
export type MetricName = (typeof METRIC_NAMES)[number];
export type GapReason =
	| "scope_missing"
	| "not_available"
	| "api_disabled"
	| "no_post_id"
	/** The service asked to slow down, so this number was not asked for (the channel analysis sync, #1674). */
	| "rate_limited"
	/** The request for it got no answer, or the service failed (#2223): the number may exist, another read can have it. */
	| "no_answer"
	| "service_error";

/** One fetch of a record's numbers (glossary 게시 지표). Snapshots are kept, so the change over time can be read. */
export interface MetricSnapshot {
	readonly recordId: string;
	readonly platform: Platform;
	readonly fetchedAt: string;
	readonly values: Partial<Record<MetricName, number>>;
	/** Numbers the service did not give, and why (a missing scope is fixed by connecting again). */
	readonly gaps: readonly { metric: MetricName | "all"; reason: GapReason }[];
}
