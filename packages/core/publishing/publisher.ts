// The publishing service (glossary 게시): connects channels, disconnects them, reviews and uploads. The daemon holds one
// for the connection flows and the state; a worker process builds its own for one upload. It talks to the three service
// clients (youtube.ts, instagram.ts, tiktok.ts), the vault (vault.ts) and the store (store.ts). A token is read from the
// vault inside the one function that sends a request and goes nowhere else: not into a record, a log, an error or a
// result.
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { TikTokDiscoveryGrant } from "../discovery/tiktok-trends.ts";
import type { Json } from "../kernel/index.ts";
import { createKeyReader } from "../providers/keys.ts";
import {
	type ChannelSyncResult,
	isSyncWarning,
	type SyncError,
} from "./analysis.ts";
import { type AppClient, type AppState, appState, readApp } from "./apps.ts";
import { applyDefaultsPatch } from "./channel-defaults.ts";
import { ConnectionCache } from "./connection-cache.ts";
import { COPY_RESTORE_LABEL } from "./copy-labels.ts";
import { DRIVE_FOLDER_NAME, Drive } from "./drive.ts";
import type { Fetcher } from "./endpoints.ts";
import { exposureItems } from "./exposure-check.ts";
import {
	atStep,
	failureOf,
	type StoredFailure,
	storedFailure,
} from "./failure.ts";
import { GoogleOAuth } from "./google-oauth.ts";
import { networkWord, syncError } from "./http.ts";
import { type ChannelInsights, mergeInsights } from "./insights.ts";
import {
	Instagram,
	type InstagramAccount,
	pastedState,
	REEL_MAX_BYTES,
} from "./instagram.ts";
import { InstagramComments } from "./instagram-comments.ts";
import { listenOnce } from "./loopback.ts";
import { PostReviews, parsePostAction } from "./manage.ts";
import { parseVariants, templateName } from "./pinned.ts";
import type { AttachedSummary, PreservedSummary } from "./preserve.ts";
import { AuthRelay, RELAY_LOOPBACK_PATH } from "./relay.ts";
import {
	type MetricsCopyPart,
	type RestoreReport,
	readMetricsCopy,
	savedFromCopy,
} from "./restore.ts";
import {
	compose,
	type Delivery,
	deliveryOf,
	type FileInfo,
	type PublishRequest,
	review,
	sentPrivacy,
	youtubeCategory,
} from "./review.ts";
import { ScheduleStore } from "./schedule.ts";
import { type CopyEntry, PublishingStore } from "./store.ts";
import {
	type ChannelRead,
	failChannelRead,
	type MergeOutcome,
	mergeChannelRead,
	type RecordedPost,
	readInstagram,
	readTikTok,
	readYouTube,
} from "./sync.ts";
import { type ExtraAccess, type ExtraRead, readExtras } from "./sync-extra.ts";
import {
	TIKTOK_PROFILE_REFUSED,
	TIKTOK_PROFILE_SCOPE,
	TIKTOK_PROFILE_UNAVAILABLE,
	TikTok,
} from "./tiktok.ts";
import {
	TikTokBusinessAuth,
	type TikTokBusinessMode,
} from "./tiktok-business-auth.ts";
import {
	type AppSource,
	type Channel,
	type ChannelProfile,
	type Credentials,
	type DriveState,
	type GapReason,
	type MetricName,
	type MetricSnapshot,
	type Payload,
	type PinnedTemplate,
	type Platform,
	type PublishCopy,
	PublishError,
	type PublishRecord,
} from "./types.ts";
import {
	type DurationProbe,
	hashFile,
	withUploadSnapshot,
} from "./upload-file.ts";
import {
	deleteCredentials,
	deleteDriveCredentials,
	hasCredentials,
	hasDriveCredentials,
	KeychainVault,
	readCredentials,
	readDriveCredentials,
	type SecretVault,
	saveCredentials,
	saveDriveCredentials,
	tokenAccount,
} from "./vault.ts";
import {
	YOUTUBE_MANAGE_SCOPE,
	YOUTUBE_MONETARY_SCOPE,
	YouTube,
} from "./youtube.ts";

export { filePayload, hashFile, probeDuration } from "./upload-file.ts";

import { YouTubeExtra } from "./youtube-extra.ts";

export interface PublisherOptions {
	readonly dir: string;
	readonly vault?: SecretVault;
	readonly env?: NodeJS.ProcessEnv;
	readonly fetch?: Fetcher;
	readonly now?: () => number;
	/** Polls and waits of the services (tests make them instant). */
	readonly poll?: { interval: number; attempts: number };
	readonly wait?: (ms: number) => Promise<void>;
	readonly notReadyWait?: number;
	/** The program folder whose built-in app clients count (default PROGRAM_ROOT; apps.ts). */
	readonly programRoot?: string;
	/** Reads a video's length in seconds (default: the pinned ffprobe; tests give a fake file a length). */
	readonly probeDuration?: DurationProbe;
}

type SyncAccess =
	| {
			kind: "youtube";
			yt: YouTube;
			accessToken: string;
			accountId: string;
			/** The scopes the refresh answer reported (#1771); absent when it did not say. */
			scopes?: readonly string[];
	  }
	| {
			kind: "tiktok";
			tt: TikTok;
			accessToken: string;
			scopes: readonly string[];
	  }
	| {
			kind: "instagram";
			ig: Instagram;
			account: { igUserId: string; pageToken: string };
	  };

export interface ChannelView extends Channel {
	/** The token is in the vault (its value is not shown). */
	readonly connected: boolean;
	/** A connection that took back what an earlier disconnect of the same account preserved (glossary 보존, #1769). */
	readonly attached?: AttachedSummary;
	/** Preserved data of this account exists but could not be taken back (a code, never the data); it stays until its limit. */
	readonly attachError?: string;
}

/** What a connection connects: a publishing platform, or Google Drive (a storage connection, #1591). */
export type ConnectTarget = Platform | "drive";

/** The Google Drive connection as the screen and `publish status` show it: who, never a token. */
export interface DriveView {
	/** The token is in the vault. */
	readonly connected: boolean;
	readonly account?: DriveState["account"];
	readonly connectedAt?: string;
	/** The folder renders are put in. */
	readonly folder: string;
	/** A Google app client is set up, so a connection can start. */
	readonly configured: boolean;
}

export interface Connection {
	readonly id: string;
	readonly platform: ConnectTarget;
	readonly status: "waiting" | "choose" | "connected" | "failed";
	/** The address the person opens to say yes. */
	readonly authorizeUrl: string;
	/** Instagram with your own app: the person pastes the address the sign-in ended on (`completeInstagram`). */
	readonly paste?: boolean;
	readonly channel?: ChannelView;
	/** Google Drive: who the connection is for once it is connected. */
	readonly drive?: DriveState;
	/** Instagram with more than one account: the person picks one (no token in the list). */
	readonly choices?: readonly {
		igUserId: string;
		username: string;
		pageName: string;
	}[];
	readonly error?: StoredFailure;
}

interface Pending {
	connection: Connection;
	name?: string;
	accounts?: readonly InstagramAccount[];
	/** `relay`: the built-in app's sign-in came back through the auth relay to the one-time server (no paste). */
	instagram?: {
		state: string;
		client: Instagram;
		relay?: boolean;
		audio?: boolean;
		hashtags?: boolean;
	};
	close?: () => void;
}

const newId = (prefix: string) =>
	`${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

/** What a service said about an account, as the channel keeps it: an empty text is no description. */
function describedBy(text: string): ChannelProfile {
	const description = text.trim();
	return {
		description: description === "" ? null : description,
		fetchedAt: new Date().toISOString(),
	};
}

/**
 * What TikTok says about the account as the channel keeps it (#1871): the bio is the 채널 설명 like YouTube's and
 * Instagram's, the verified mark and the profile link ride beside it. Without the scope, or when TikTok refused the
 * fields, it says why. `lenient` (a first connection) turns any other failure into a reason too, so the bio can never
 * stop an account from connecting; a refresh passes the failure on.
 */
async function tiktokProfile(
	tt: TikTok,
	accessToken: string,
	scopes: readonly string[],
	lenient: boolean,
): Promise<ChannelProfile> {
	const fetchedAt = new Date().toISOString();
	let answer: Awaited<ReturnType<TikTok["accountProfile"]>>;
	try {
		answer = await tt.accountProfile(accessToken, scopes);
	} catch (error) {
		if (!lenient || !(error instanceof PublishError)) throw error;
		return { description: null, fetchedAt, unavailable: error.message };
	}
	if (answer === "scope_missing")
		return {
			description: null,
			fetchedAt,
			unavailable: TIKTOK_PROFILE_UNAVAILABLE,
		};
	if (answer.refused)
		return {
			description: null,
			fetchedAt,
			unavailable: TIKTOK_PROFILE_REFUSED,
		};
	return {
		...describedBy(answer.bio),
		...(answer.verified !== undefined ? { verified: answer.verified } : {}),
		...(answer.link ? { link: answer.link } : {}),
	};
}

interface UploadHooks {
	project: string;
	progress?: (fraction: number, message?: string) => void;
	signal?: AbortSignal;
}

export class Publisher {
	readonly store: PublishingStore;
	/** 게시 예약: the daemon is the only writer (apps/server/src/publishing/publish-schedule.ts). */
	readonly schedules: ScheduleStore;
	readonly vault: SecretVault;
	readonly #o: PublisherOptions;
	readonly #env: NodeJS.ProcessEnv;
	readonly #pending = new Map<string, Pending>();
	readonly #connected: ConnectionCache;
	readonly #business: TikTokBusinessAuth;
	readonly tiktokDiscoveryGrant: TikTokDiscoveryGrant;

	constructor(options: PublisherOptions) {
		this.#o = options;
		this.#env = options.env ?? process.env;
		this.store = new PublishingStore(options.dir);
		this.schedules = new ScheduleStore(options.dir);
		this.vault = options.vault ?? new KeychainVault(this.#env);
		this.#business = new TikTokBusinessAuth(
			{
				store: this.store,
				vault: this.vault,
				env: this.#env,
				fetch: options.fetch,
				now: options.now ?? Date.now,
			},
			async (channel) => {
				const access = await this.#syncAccess(channel);
				if (access.kind !== "tiktok" || !channel.account)
					throw new PublishError(
						"identity_mismatch",
						"Choose a TikTok channel.",
					);
				if (access.scopes.includes(TIKTOK_PROFILE_SCOPE))
					return {
						username: await access.tt.bindingUsername(
							access.accessToken,
							channel.account.id,
						),
					};
				const { videos } = await access.tt.videoList(access.accessToken, 20);
				if (!videos.length)
					throw new PublishError(
						"identity_mismatch",
						"No published video was available to match the two TikTok accounts.",
					);
				return { videoIds: videos.map((v) => v.id) };
			},
		);
		this.tiktokDiscoveryGrant = this.#business.grants.discovery;
		this.#connected = new ConnectionCache(async (id) => {
			const account = tokenAccount(id);
			return this.vault.hasAsync
				? this.vault.hasAsync(account)
				: this.vault.has(account);
		}, options.now);
	}

	/** The look interval of the services' processing polls: `FISHCUT_PUBLISH_POLL_MS` shortens it (tests); else the option; else the service's own. */
	#poll(attempts: number): { interval: number; attempts: number } | undefined {
		const ms = Number(this.#env.FISHCUT_PUBLISH_POLL_MS);
		if (
			this.#env.FISHCUT_PUBLISH_POLL_MS !== undefined &&
			Number.isFinite(ms) &&
			ms >= 0
		)
			return { interval: ms, attempts };
		return this.#o.poll;
	}

	#clientOptions(signal?: AbortSignal) {
		const request = this.#o.fetch ?? fetch;
		const fetcher = signal
			? (((input, init) => {
					signal.throwIfAborted();
					return request(input, {
						...init,
						signal: init?.signal
							? AbortSignal.any([signal, init.signal])
							: signal,
					});
				}) as Fetcher)
			: request;
		return {
			env: this.#env,
			fetch: fetcher,
			now: this.#o.now,
			wait: signal
				? async (ms: number) => {
						signal.throwIfAborted();
						if (this.#o.wait) await this.#o.wait(ms);
						else await delay(ms, undefined, { signal });
						signal.throwIfAborted();
					}
				: this.#o.wait,
		};
	}

	/** The app a call uses: `source` when a connection was made with it, else the one a new connection takes. */
	#app(
		platform: Platform,
		source?: AppSource,
		/** What an error calls the connection that needs the app ("youtube channel", "Google Drive connection"). */
		what = `${platform} channel`,
	): AppClient {
		const app = readApp(platform, this.#o.dir, {
			env: this.#env,
			keys: createKeyReader(this.#env),
			...(this.#o.programRoot ? { root: this.#o.programRoot } : {}),
			...(source ? { source } : {}),
		});
		if (app) return app;
		if (source === "built-in")
			throw new PublishError(
				"app_missing",
				platform === "youtube"
					? `this ${what} was connected with Fishcut's built-in app client, which this build does not have; connect it again`
					: `this ${platform} channel was connected through the Fishcut auth relay, which is turned off here (FISHCUT_AUTH_RELAY_URL=off); turn it on or connect the channel again`,
			);
		const s = this.#appState(platform);
		const missing = [
			...s.settings.filter((x) => !x.present).map((x) => x.name),
			...(s.secret.present || platform === "youtube" ? [] : [s.secret.name]),
		];
		if (source === "own")
			throw new PublishError(
				"app_missing",
				`this ${what} was connected with your own app client, which is no longer set up (missing: ${missing.join(", ")}); set it up again or connect it again`,
			);
		throw new PublishError(
			"app_missing",
			platform === "youtube"
				? `this build has no built-in YouTube app client (a source build); set up your own: \`publish app import-google --file <Google client JSON>\` (missing: ${missing.join(", ")}); see \`publish status\``
				: `the Fishcut auth relay is turned off (FISHCUT_AUTH_RELAY_URL=off) and your own ${platform} app is not set up (missing: ${missing.join(", ")}); see \`publish status\``,
		);
	}

	#appState(platform: Platform): AppState {
		return appState(platform, this.#o.dir, this.#env, this.#o.programRoot);
	}

	#youtube(source?: AppSource, signal?: AbortSignal) {
		const app = this.#app("youtube", source);
		const client = new YouTube(
			{
				clientId: app.settings.clientId as string,
				...(app.secret ? { clientSecret: app.secret } : {}),
			},
			this.#clientOptions(signal),
		);
		return { client, source: app.source };
	}
	/** The Google Drive client (#1591): the same Google app client as YouTube; `source` is the one the connection was made with. */
	#drive(source?: AppSource, signal?: AbortSignal) {
		const app = this.#app("youtube", source, "Google Drive connection");
		const client = new Drive(
			{
				clientId: app.settings.clientId as string,
				...(app.secret ? { clientSecret: app.secret } : {}),
			},
			this.#clientOptions(signal),
		);
		return { client, source: app.source };
	}
	/** A fresh access token for the Drive connection (the refresh token stays in the vault, read here only). */
	async #driveAccess(
		signal?: AbortSignal,
	): Promise<{ client: Drive; accessToken: string }> {
		const creds = readDriveCredentials(this.vault);
		if (!creds)
			throw new PublishError(
				"drive_not_connected",
				"Google Drive is not connected; connect it again (`publish connect drive`)",
			);
		const { client } = this.#drive(creds.app ?? "own", signal);
		try {
			const { accessToken } = await client.oauth.refreshAccess(
				creds.refreshToken,
			);
			return { client, accessToken };
		} catch (error) {
			if (error instanceof PublishError && error.code === "token_rejected")
				throw new PublishError(
					"token_rejected",
					"Google Drive: the connection ended (revoked or expired); connect Drive again (`publish connect drive`)",
					false,
					error.failure,
				);
			throw error;
		}
	}
	#relay(app: AppClient): AuthRelay | undefined {
		return app.relay
			? new AuthRelay(app.relay, {
					env: this.#env,
					...(this.#o.fetch ? { fetch: this.#o.fetch } : {}),
				})
			: undefined;
	}
	/**
	 * `relayAt`: the relay address a built-in connection was made with (`Credentials.relay.url`); its refreshes and revokes
	 * go there, not to whatever address this machine's settings name today.
	 */
	#tiktok(source?: AppSource, relayAt?: string, signal?: AbortSignal) {
		const app = this.#app("tiktok", source);
		const relay =
			app.relay && relayAt
				? this.#relay({ ...app, relay: relayAt })
				: this.#relay(app);
		return new TikTok(
			relay
				? { relay }
				: {
						clientKey: app.settings.clientKey as string,
						clientSecret: app.secret,
					},
			{
				...this.#clientOptions(signal),
				...(this.#poll(120)
					? { poll: this.#poll(120) as { interval: number; attempts: number } }
					: {}),
			},
		);
	}
	/**
	 * Refreshes a TikTok connection and keeps the new refresh token (TikTok replaces it) before anything else can fail.
	 * The app client that issued the token and the relay's device key stay with it: a refresh works only there.
	 */
	async #refreshTikTok(
		channelId: string,
		creds: Extract<Credentials, { platform: "tiktok" }>,
		signal?: AbortSignal,
	) {
		signal?.throwIfAborted();
		// TikTok may already have invalidated the old token when a cancel arrives.
		// Finish the exchange under the channel lock and store the replacement before honoring cancellation.
		const source = creds.app ?? "own";
		const relayAt = creds.relay?.url;
		const tt = this.#tiktok(source, relayAt);
		const fresh = await tt.refresh(creds.refreshToken, {
			openId: creds.channelId,
			relay: creds.relay,
		});
		if (fresh.openId !== creds.channelId)
			throw new PublishError(
				"identity_mismatch",
				"The refreshed token belongs to a different TikTok account. Reconnect the channel.",
			);
		// Reconnection and disconnect can finish while the provider is rotating a token.
		// Never overwrite a new grant or re-create a removed one with the stale response.
		if (!isDeepStrictEqual(readCredentials(this.vault, channelId), creds))
			throw new PublishError(
				"identity_mismatch",
				"The TikTok connection changed while refreshing. Review the selected channel again.",
			);
		saveCredentials(this.vault, channelId, {
			platform: "tiktok",
			channelId: creds.channelId,
			refreshToken: fresh.refreshToken,
			...(fresh.refreshExpiresAt
				? { refreshExpiresAt: fresh.refreshExpiresAt }
				: {}),
			...(creds.app ? { app: creds.app } : {}),
			...(creds.relay ? { relay: creds.relay } : {}),
		});
		signal?.throwIfAborted();
		return { tt: signal ? this.#tiktok(source, relayAt, signal) : tt, fresh };
	}
	#instagram(source?: AppSource, signal?: AbortSignal) {
		const app = this.#app("instagram", source);
		const relay = this.#relay(app);
		return new Instagram(
			relay
				? { relay }
				: {
						appId: app.settings.appId as string,
						configId: app.settings.configId as string,
						appSecret: app.secret,
					},
			{
				...this.#clientOptions(signal),
				...(this.#poll(60)
					? { poll: this.#poll(60) as { interval: number; attempts: number } }
					: {}),
				...(this.#o.notReadyWait !== undefined
					? { notReadyWait: this.#o.notReadyWait }
					: {}),
			},
		);
	}

	// ---- state

	channels(): ChannelView[] {
		return this.store.state().channels.map((c) => {
			const connected = hasCredentials(this.vault, c.id);
			// this read asked the keychain anyway: the connection cache learns the answer
			this.#connected.set(c.id, connected);
			return { ...c, connected };
		});
	}

	/**
	 * Whether the channel's token is in the keychain, from memory only: a read that runs every 2 seconds (the sync status)
	 * calls this, never `channels()`, because the keychain check runs a program. `undefined` is "not known yet": the answer
	 * is being asked for off this call, and the caller treats it as not connected until it arrives (`connection-cache.ts`).
	 */
	connectedNow(channelId: string): boolean | undefined {
		return this.#connected.peek(channelId);
	}

	/**
	 * `connectedNow` for a read that a person asks for once (the insights of a channel): the remembered answer, or when none
	 * is known the keychain's, asked asynchronously (one program for this one channel, never one per channel).
	 */
	connected(channelId: string): Promise<boolean> {
		return this.#connected.ensure(channelId);
	}

	/** Resolves when the connection checks that are running have ended (tests). */
	connectionChecksSettled(): Promise<void> {
		return this.#connected.settled();
	}

	/** Charge one explicitly opted-in channel only. Never fall through to a second
	 * account after a refusal, a missing permission or a quota limit. */
	async instagramHashtag(tag: string, signal: AbortSignal) {
		signal.throwIfAborted();
		for (const channel of this.store.state().channels) {
			if (channel.platform !== "instagram") continue;
			const creds = readCredentials(this.vault, channel.id);
			if (
				creds?.platform !== "instagram" ||
				!creds.hashtags ||
				!creds.userToken
			)
				continue;
			if (channel.account?.id !== creds.channelId)
				throw new PublishError(
					"identity_mismatch",
					"Instagram channel changed",
				);
			return this.#instagram(creds.app ?? "own").hashtagMedia(
				{
					igUserId: creds.channelId,
					userToken: creds.userToken,
				},
				tag,
				signal,
			);
		}
		throw new PublishError(
			"needs_reconnect",
			"Connect Instagram with hashtags enabled",
		);
	}

	/**
	 * The Instagram channel Business Discovery reads with: the first connected one (a person with several connected
	 * Instagram accounts reads with the oldest connection). Undefined when none is connected.
	 */
	instagramChannel(): ChannelView | undefined {
		// only Instagram channels reach the keychain (one `security` process each): with none saved, it is not touched
		for (const c of this.store.state().channels) {
			if (c.platform === "instagram" && hasCredentials(this.vault, c.id))
				return { ...c, connected: true };
		}
		return undefined;
	}

	/**
	 * One Business Discovery call for another account's recent media (glossary 팔로우 계정), with the stored Page token
	 * of `instagramChannel()`; the token never leaves this class. Throws `not_connected` when no Instagram channel is
	 * connected, `token_rejected` when Meta refuses the token, and the codes of `Instagram.businessDiscovery`.
	 */
	async businessDiscovery(
		username: string,
		signal?: AbortSignal,
	): Promise<Record<string, unknown>> {
		const channel = this.instagramChannel();
		const creds = channel ? readCredentials(this.vault, channel.id) : undefined;
		if (!channel || creds?.platform !== "instagram")
			throw new PublishError(
				"not_connected",
				"Instagram is not connected; connect it first (`publish connect instagram`)",
			);
		return this.#instagram(creds.app ?? "own").businessDiscovery(
			{ igUserId: creds.channelId, pageToken: creds.pageToken },
			username,
			signal ? { signal } : {},
		);
	}

	/** Whether Google Drive is connected (the token is in the vault): decides how an Instagram reel is sent. */
	driveConnected(): boolean {
		return hasDriveCredentials(this.vault);
	}

	driveView(): DriveView {
		const stored = this.store.state().drive;
		const connected = this.driveConnected();
		return {
			connected,
			...(connected && stored
				? { account: stored.account, connectedAt: stored.connectedAt }
				: {}),
			folder: DRIVE_FOLDER_NAME,
			configured: this.#appState("youtube").configured,
		};
	}

	apps(): AppState[] {
		return (["youtube", "instagram", "tiktok"] as const).map((p) =>
			this.#appState(p),
		);
	}

	// ---- connect

	startTikTokBusiness(mode: TikTokBusinessMode, channelRef?: string) {
		return this.#business.start(mode, channelRef);
	}
	tiktokBusinessConnection(id: string) {
		return this.#business.connection(id);
	}
	tiktokBusinessStatus() {
		return this.#business.status();
	}
	chooseTikTokAdvertiser(id: string, advertiserId: string) {
		return this.#business.choose(id, advertiserId);
	}
	cancelTikTokBusiness(id: string) {
		this.#business.cancel(id);
	}
	cancelPendingTikTokBusiness() {
		this.#business.stop();
	}
	disconnectTikTokBusiness(
		mode: TikTokBusinessMode,
		channelRef?: string,
		options?: { localOnly?: boolean },
	) {
		return this.#business.disconnect(mode, channelRef, options);
	}

	connection(id: string): Connection | undefined {
		return this.#pending.get(id)?.connection;
	}

	#set(id: string, patch: Partial<Connection>): void {
		const p = this.#pending.get(id);
		if (p) p.connection = { ...p.connection, ...patch };
	}

	#save(
		platform: Platform,
		account: { id: string; title: string },
		credentials: Credentials,
		name?: string,
		profile?: ChannelProfile,
	): ChannelView {
		const existing = this.store
			.state()
			.channels.find(
				(c) => c.platform === platform && c.account?.id === account.id,
			);
		const channelProfile = profile ?? existing?.profile;
		const channel: Channel = {
			id: existing?.id ?? newId("ch"),
			platform,
			name: existing?.name ?? name ?? account.title,
			account,
			...(channelProfile ? { profile: channelProfile } : {}),
			...(existing?.defaults ? { defaults: existing.defaults } : {}),
			...(existing?.exposureCheckedAt
				? { exposureCheckedAt: existing.exposureCheckedAt }
				: {}),
			createdAt: existing?.createdAt ?? new Date().toISOString(),
			connectedAt: new Date().toISOString(),
		};
		// the vault first: if the keychain refuses, no channel is left without its token
		saveCredentials(this.vault, channel.id, {
			...credentials,
			channelId: account.id,
		} as Credentials);
		this.#connected.set(channel.id, true);
		this.store.saveChannel(channel);
		// what an earlier disconnect of this account preserved comes back to this channel (#1769). A failure does not fail the
		// connection (the token is saved and the person is signed in): the preserved file stays, and the answer says so.
		let attached: AttachedSummary | undefined;
		let attachError: string | undefined;
		try {
			attached = this.store.attachPreserved(channel);
		} catch (error) {
			attachError =
				error instanceof PublishError ? error.code : networkWord(error);
		}
		return {
			...channel,
			connected: true,
			...(attached ? { attached } : {}),
			...(attachError ? { attachError } : {}),
		};
	}

	/**
	 * Starts a connection. A one-time server on 127.0.0.1 waits for the person's browser; the connection turns `connected`,
	 * `choose` (Instagram with several accounts) or `failed`. YouTube and TikTok come back from the service directly (TikTok's
	 * built-in app trades its code through the Fishcut auth relay, relay.ts); Instagram with the built-in app client comes
	 * back through the relay. Instagram with your own app: the person pastes the address the sign-in ended on
	 * (`completeInstagram`, `paste` on the connection).
	 */
	async startConnect(
		platform: Platform,
		options: {
			name?: string;
			directPost?: boolean;
			revenue?: boolean;
			manage?: boolean;
			audio?: boolean;
			hashtags?: boolean;
		} = {},
	): Promise<Connection> {
		if (options.manage && platform !== "youtube")
			throw new PublishError("bad_params", "manage requires a YouTube channel");
		if ((options.audio || options.hashtags) && platform !== "instagram")
			throw new PublishError(
				"bad_params",
				"audio and hashtags require an Instagram channel",
			);
		if (options.directPost && platform !== "tiktok")
			throw new PublishError(
				"bad_params",
				"direct_post requires a TikTok channel",
			);
		// the revenue permission is a YouTube choice (#1771); it is never part of the default sign-in
		if (options.revenue && platform !== "youtube")
			throw new PublishError(
				"bad_params",
				"the revenue permission is a YouTube option; connect YouTube with it",
			);
		const id = newId("conn");
		const ig = platform === "instagram" ? this.#instagram() : undefined;
		if (ig && !ig.relay) {
			const client = ig;
			const { authorizeUrl, state } = client.authorize();
			const connection: Connection = {
				id,
				platform,
				status: "waiting",
				authorizeUrl,
				paste: true,
			};
			this.#pending.set(id, {
				connection,
				...(options.name ? { name: options.name } : {}),
				instagram: {
					state,
					client,
					hashtags: options.hashtags === true,
					audio: options.audio === true,
				},
			});
			return connection;
		}
		const pending: Pending = {
			connection: { id, platform, status: "waiting", authorizeUrl: "" },
			...(options.name ? { name: options.name } : {}),
		};
		this.#pending.set(id, pending);
		const state = Buffer.from(
			crypto.getRandomValues(new Uint8Array(24)),
		).toString("base64url");
		const youtube = platform === "youtube" ? this.#youtube() : undefined;
		const yt = youtube?.client;
		const tt = platform === "tiktok" ? this.#tiktok() : undefined;
		// Instagram here is always the built-in app (your own one pastes, above): the relay trades Meta's code and answers
		// encrypted to this one-time key. TikTok's PKCE pair is TikTok's own for both apps (TikTok checks it).
		const relay = ig?.relay;
		const ecdh = relay ? await AuthRelay.keyPair() : undefined;
		const pkce = yt ? YouTube.pkce() : TikTok.pkce();
		if (ig)
			pending.instagram = {
				state,
				client: ig,
				relay: true,
				hashtags: options.hashtags === true,
				audio: options.audio === true,
			};
		const loop = listenOnce({
			path: relay
				? RELAY_LOOPBACK_PATH
				: platform === "youtube"
					? "/oauth/callback"
					: "/callback/",
			state,
			...(relay ? { result: "tokens" } : {}),
			onCode: async (code, redirectUri) => {
				if (yt) {
					const t = await yt.exchangeCode({
						code,
						verifier: pkce.verifier,
						redirectUri,
					});
					if (t.scopes) {
						for (const permission of [
							options.manage && YOUTUBE_MANAGE_SCOPE,
							options.revenue && YOUTUBE_MONETARY_SCOPE,
						]) {
							if (permission && !t.scopes.includes(permission))
								throw new PublishError(
									"scope_missing",
									`YouTube did not grant ${permission}. Connect again with that permission or turn the option off.`,
								);
						}
					}
					const who = await yt.identity(t.accessToken);
					const channel = this.#save(
						"youtube",
						{ id: who.channelId, title: who.title },
						{
							platform: "youtube",
							channelId: who.channelId,
							refreshToken: t.refreshToken,
							app: youtube?.source ?? "own",
						},
						pending.name,
						describedBy(who.description),
					);
					this.#set(id, { status: "connected", channel });
				} else if (tt) {
					// a new random key of this connection: the relay seals the refresh token to its hash (relay.ts), and
					// the key stays in the keychain with the sealed token
					const viaRelay = tt.relay !== undefined;
					const deviceKey = viaRelay
						? Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
								"base64url",
							)
						: "";
					const t = viaRelay
						? await tt.exchangeRelayCode({
								code,
								verifier: pkce.verifier,
								redirectUri,
								deviceKey,
							})
						: await tt.exchangeCode({
								code,
								verifier: pkce.verifier,
								redirectUri,
							});
					if (options.directPost && !t.scopes.includes("video.publish"))
						throw new PublishError(
							"scope_missing",
							"Direct Post needs video.publish. Approve the permission or connect for inbox drafts only.",
						);
					const who = await tt.identity(t.accessToken);
					if (who.openId !== t.openId)
						throw new PublishError(
							"identity_mismatch",
							"The TikTok authorization and profile belong to different accounts.",
						);
					const channel = this.#save(
						"tiktok",
						{ id: t.openId, title: who.title },
						{
							platform: "tiktok",
							channelId: t.openId,
							refreshToken: t.refreshToken,
							...(t.refreshExpiresAt
								? { refreshExpiresAt: t.refreshExpiresAt }
								: {}),
							app: viaRelay ? "built-in" : "own",
							...(viaRelay && tt.relay
								? { relay: { deviceKey, url: tt.relay.base } }
								: {}),
						},
						pending.name,
						await tiktokProfile(tt, t.accessToken, t.scopes, true),
					);
					this.#set(id, { status: "connected", channel });
				} else if (ig) {
					const answer = await AuthRelay.openTokens(
						(ecdh as { privateKey: CryptoKey }).privateKey,
						code,
						`instagram|${state}`,
					);
					const accounts = await ig.accountsFromRelay(answer);
					if (!accounts.length)
						throw new PublishError(
							"no_account",
							"no Instagram professional account is linked to a Page of this login",
						);
					pending.accounts = accounts;
					if (accounts.length === 1)
						await this.#saveInstagram(
							id,
							pending,
							accounts[0] as InstagramAccount,
						);
					else this.#choose(id, accounts);
				}
			},
		});
		pending.close = loop.close;
		const authorizeUrl = relay
			? relay.authorizeUrl("instagram", {
					loopback: loop.redirectUri,
					state,
					ecdh: ecdh?.publicKey as string,
				})
			: yt
				? yt.authorizeUrl({
						redirectUri: loop.redirectUri,
						state,
						challenge: pkce.challenge,
						...(options.revenue ? { revenue: true } : {}),
						...(options.manage ? { manage: true } : {}),
					})
				: (tt as TikTok).authorizeUrl({
						redirectUri: loop.redirectUri,
						state,
						challenge: pkce.challenge,
						directPost: options.directPost === true,
					});
		this.#set(id, { authorizeUrl });
		loop.done.catch((error) => this.#failed(id, error));
		return pending.connection;
	}

	#failed(id: string, error: unknown): void {
		const e =
			error instanceof PublishError
				? error
				: new PublishError(
						"login_failed",
						`the connection failed on this computer (${networkWord(error)})`,
						false,
						{ why: "local" },
					);
		this.#set(id, { status: "failed", error: storedFailure(e, "sign_in") });
	}

	/**
	 * Starts the Google Drive connection (#1591): the same sign-in as YouTube's (a one-time server on 127.0.0.1, PKCE, the
	 * Google app client) with the scope `drive.file`. The token goes to the vault, the account to the state file; the
	 * connection turns `connected` or `failed` like a channel's. A new sign-in replaces an earlier Drive connection.
	 */
	async startConnectDrive(): Promise<Connection> {
		const id = newId("conn");
		const { client, source } = this.#drive();
		const pending: Pending = {
			connection: {
				id,
				platform: "drive",
				status: "waiting",
				authorizeUrl: "",
			},
		};
		this.#pending.set(id, pending);
		const state = Buffer.from(
			crypto.getRandomValues(new Uint8Array(24)),
		).toString("base64url");
		const pkce = GoogleOAuth.pkce();
		const loop = listenOnce({
			path: "/oauth/callback",
			state,
			onCode: async (code, redirectUri) => {
				const t = await client.exchangeCode({
					code,
					verifier: pkce.verifier,
					redirectUri,
				});
				const account = await client.identity(t.accessToken);
				// the vault first: if the keychain refuses, no account is shown without its token
				saveDriveCredentials(this.vault, {
					refreshToken: t.refreshToken,
					app: source,
				});
				const drive: DriveState = {
					account,
					connectedAt: new Date().toISOString(),
				};
				this.store.saveDrive(drive);
				this.#set(id, { status: "connected", drive });
			},
		});
		pending.close = loop.close;
		this.#set(id, {
			authorizeUrl: client.oauth.authorizeUrl({
				redirectUri: loop.redirectUri,
				state,
				challenge: pkce.challenge,
			}),
		});
		loop.done.catch((error) => this.#failed(id, error));
		return pending.connection;
	}

	/**
	 * Forgets the Drive connection: the token is deleted here and the account removed from the state. Google's revoke
	 * endpoint is not called: Google documents revocation per token but not whether it ends the grant a YouTube
	 * connection of the same account and app client also holds, and a Drive disconnect must not end a YouTube channel
	 * (#1591). Files already in the Drive folder stay; the person removes Fishcut's access in the Google account.
	 */
	disconnectDrive(): { disconnected: boolean; note: string } {
		const was = this.driveConnected();
		deleteDriveCredentials(this.vault);
		this.store.saveDrive(undefined);
		return {
			disconnected: was,
			note: "the token was deleted here; Google was not asked to end the access (that could end a YouTube connection of the same account). Remove Fishcut under Google account > Security > Third-party access to end it there. The files in the Drive folder stay.",
		};
	}

	#choose(id: string, accounts: readonly InstagramAccount[]): void {
		this.#set(id, {
			status: "choose",
			choices: accounts.map((a) => ({
				igUserId: a.igUserId,
				username: a.username,
				pageName: a.pageName,
			})),
		});
	}

	async #saveInstagram(
		id: string,
		p: Pending,
		chosen: InstagramAccount,
	): Promise<void> {
		const client = p.instagram?.client as Instagram;
		const who = await client.identity(chosen.pageToken, chosen.igUserId);
		const channel = this.#save(
			"instagram",
			{ id: chosen.igUserId, title: chosen.username || chosen.pageName },
			{
				platform: "instagram",
				channelId: chosen.igUserId,
				pageId: chosen.pageId,
				pageToken: chosen.pageToken,
				...((p.instagram?.audio || p.instagram?.hashtags) && chosen.userToken
					? {
							userToken: chosen.userToken,
							...(p.instagram.audio ? { audio: true } : {}),
							...(p.instagram.hashtags ? { hashtags: true } : {}),
						}
					: {}),
				app: p.instagram?.relay ? "built-in" : "own",
			},
			p.name,
			describedBy(who.biography),
		);
		delete p.accounts;
		this.#set(id, { status: "connected", channel });
	}

	/**
	 * Instagram: finishes a connection. Your own app: the pasted sign-in address; with several accounts the person picks
	 * one with `igUserId`. With `sameSignIn` the paste must be the whole address and carry the state of this connection's
	 * sign-in, on every call (also when picking an account): the state is only in the address the person's browser opened,
	 * so a caller that never saw that address cannot complete. A paste that fails this check leaves the connection waiting
	 * (it is refused, not failed). The built-in app (through the auth relay): the sign-in already came back to the one-time
	 * server with its state, so only the pick is left and `pasted` is not read; the accounts to pick from are the person's
	 * own, so a replayed window cookie can choose among them but never bind another account.
	 */
	async completeInstagram(
		id: string,
		pasted: string,
		igUserId?: string,
		options: { sameSignIn?: boolean } = {},
	): Promise<Connection> {
		const p = this.#pending.get(id);
		if (!p?.instagram)
			throw new PublishError(
				"no_connection",
				"no Instagram connection is waiting under that id",
			);
		const relay = p.instagram.relay === true;
		if (relay && !p.accounts)
			throw new PublishError(
				"not_ready",
				"the sign-in has not come back yet; say yes in the browser first",
			);
		if (
			!relay &&
			options.sameSignIn &&
			pastedState(pasted) !== p.instagram.state
		)
			throw new PublishError(
				"not_this_sign_in",
				"paste the whole address the sign-in ended on, from the sign-in this connection opened (a bare token goes through `publish complete` in a terminal)",
			);
		try {
			if (!p.accounts) {
				const accounts = await p.instagram.client.accountsFromLogin(
					pasted,
					p.instagram.state,
				);
				if (!accounts.length)
					throw new PublishError(
						"no_account",
						"no Instagram professional account is linked to a Page of this login",
					);
				p.accounts = accounts;
			}
			const chosen = igUserId
				? p.accounts.find((a) => a.igUserId === igUserId)
				: p.accounts.length === 1
					? p.accounts[0]
					: undefined;
			if (!chosen) {
				if (igUserId)
					throw new PublishError(
						"bad_params",
						"that Instagram account is not in the list of this login",
					);
				this.#choose(id, p.accounts);
				return p.connection;
			}
			await this.#saveInstagram(id, p, chosen);
			return p.connection;
		} catch (error) {
			const e =
				error instanceof PublishError
					? error
					: new PublishError(
							"login_failed",
							`the connection failed on this computer (${networkWord(error)})`,
							false,
							{ why: "local" },
						);
			this.#set(id, { status: "failed", error: storedFailure(e, "sign_in") });
			throw e;
		}
	}

	/** Stops waiting for a connection (its one-time server closes); nothing is saved. */
	cancelConnect(id: string): void {
		const p = this.#pending.get(id);
		if (!p) return;
		p.close?.();
		this.#pending.delete(id);
	}

	/**
	 * Applies the 30-day rule to stored YouTube data (#1233) and deletes preserved data past its limit (#1769); the daemon
	 * runs it at start and before it reads the state.
	 */
	expireStoredData(now = (this.#o.now ?? Date.now)()): void {
		this.store.expireYouTubeData(now);
		this.store.expirePreserved(now);
	}

	/**
	 * Merges one channel's rows of a 지표 사본 (the text of `GET /api/publishing/metrics`) into a channel (glossary 복구, #1769).
	 * The copy's channel (`from`) and the target must be on the same service and the same account unless `otherAccount` says
	 * the person knows better (a TikTok open_id can differ between app clients); a copy that does not say which account its
	 * channel is cannot be checked and needs the same word. With `dryRun` nothing is written.
	 */
	restoreChannelData(
		ref: string,
		copyText: string,
		options: { from: string; dryRun?: boolean; otherAccount?: boolean },
	): RestoreReport {
		const channel = this.store.findChannel(ref);
		if (!channel) throw new PublishError("no_channel", `no channel "${ref}"`);
		const part: MetricsCopyPart = readMetricsCopy(copyText, options.from);
		if (part.platform !== null && part.platform !== channel.platform)
			throw new PublishError(
				"platform_mismatch",
				`the copy's channel ${options.from} is on ${part.platform} and ${channel.name} is on ${channel.platform}`,
			);
		const source = part.accountId;
		const target = channel.account?.id ?? null;
		if (!options.otherAccount && (source === null || source !== target))
			throw new PublishError(
				"account_mismatch",
				`the copy's channel ${options.from} is on account ${source ?? "(not named in the copy)"} and ${channel.name} is on account ${target ?? "(none)"}; run with other_account only if they are the same person's account`,
			);
		const counts = this.store.restoreChannelData(
			channel,
			savedFromCopy(part, channel.id),
			{ dryRun: options.dryRun === true },
		);
		return {
			dry_run: options.dryRun === true,
			from: options.from,
			channel: channel.id,
			platform: channel.platform,
			source_account: source,
			target_account: target,
			videos: {
				matched: counts.videosMatched,
				added: counts.videosAdded,
				other_platform: counts.videosOtherPlatform,
			},
			observations_added: counts.observationsAdded,
			retention_added: counts.retentionAdded,
			followers_added: counts.followersAdded,
			records: {
				restored: counts.recordsRestored,
				skipped: counts.recordsSkipped,
				other_platform: counts.recordsOtherPlatform,
			},
			record_observations_added: counts.recordObservationsAdded,
		};
	}

	/**
	 * Ends the authorization at the service as far as the service allows, deletes the token, preserves the channel's stored
	 * data under its account for the preserve limit (glossary 보존, #1769), then removes the channel. The data is written to
	 * the preserved file before anything is deleted, so a failure to write leaves the channel in the state (no token) and the
	 * disconnect can be run again. A stored file that cannot be read never stops it: the part is left out and named in
	 * `skipped`.
	 */
	async disconnect(ref: string): Promise<{
		channel: string;
		revoked: boolean;
		note?: string;
		preserved?: PreservedSummary;
		/** Parts of the channel's stored data that could not be read and were left out or left in place (`PreserveResult`). */
		skipped?: readonly string[];
	}> {
		const channel = this.store.findChannel(ref);
		if (!channel) throw new PublishError("no_channel", `no channel "${ref}"`);
		if (channel.platform === "tiktok")
			return this.#business.withoutGrant(channel, () =>
				this.#disconnectChannel(channel),
			);
		return this.#disconnectChannel(channel);
	}

	async #disconnectChannel(channel: Channel) {
		const creds = readCredentials(this.vault, channel.id);
		let revoked = false;
		let note: string | undefined;
		let revokeError: string | undefined;
		try {
			if (creds?.platform === "youtube")
				revoked = await this.#youtube(creds.app ?? "own").client.revoke(
					creds.refreshToken,
				);
			else if (creds?.platform === "tiktok") {
				revoked = await this.#tiktok(
					creds.app ?? "own",
					creds.relay?.url,
				).disconnect(creds.refreshToken, {
					openId: creds.channelId,
					...(creds.relay ? { relay: creds.relay } : {}),
				});
			} else if (creds?.platform === "instagram")
				note =
					"To revoke Instagram access at Meta, remove the app in Facebook's settings.";
		} catch (error) {
			revoked = false;
			revokeError =
				error instanceof PublishError ? error.message : networkWord(error);
		}
		if (creds && !revoked && creds.platform !== "instagram")
			note = `the service could not confirm the revocation${revokeError ? ` (${revokeError})` : ""}; the token was still deleted here`;
		deleteCredentials(this.vault, channel.id);
		this.#connected.forget(channel.id);
		// a schedule still waiting for this channel can never send: it ends `canceled` with the reason (the person sees why)
		for (const s of this.schedules.list())
			if (s.channelId === channel.id && s.status === "scheduled")
				this.schedules.save({
					...s,
					status: "canceled",
					updatedAt: new Date().toISOString(),
					error: {
						code: "channel_removed",
						message: "the channel was disconnected before the time came",
					},
				});
		const { preserved, skipped } = this.store.preserveChannelData(channel);
		this.store.removeChannel(channel.id);
		return {
			channel: channel.id,
			revoked,
			...(note ? { note } : {}),
			...(preserved ? { preserved } : {}),
			...(skipped.length ? { skipped } : {}),
		};
	}

	/**
	 * Asks the service again what it says about the channel's account (glossary 채널 설명) and keeps it. YouTube and
	 * Instagram answer from the token the channel already has; TikTok refreshes its token first (under the channel's lock) and
	 * reads the bio, the verified mark and the profile link when the connection was granted `user.info.profile`, else its
	 * profile says why it is empty. A token that answers for another account is refused, as at an upload.
	 */
	async refreshProfile(ref: string): Promise<ChannelView> {
		const channel = this.store.findChannel(ref);
		if (!channel) throw new PublishError("no_channel", `no channel "${ref}"`);
		let creds = readCredentials(this.vault, channel.id);
		if (!creds || creds.platform !== channel.platform)
			throw new PublishError(
				"not_connected",
				"the channel is not connected; connect it again",
			);
		if (channel.account && channel.account.id !== creds.channelId)
			throw new PublishError(
				"identity_mismatch",
				"the token belongs to another account; connect again",
			);
		let profile: ChannelProfile;
		if (creds.platform === "youtube") {
			const yt = this.#youtube(creds.app ?? "own").client;
			const { accessToken } = await yt.refreshAccess(creds.refreshToken);
			const who = await yt.identity(accessToken);
			if (who.channelId !== creds.channelId)
				throw new PublishError(
					"identity_mismatch",
					"the token answers for another YouTube channel; connect again",
				);
			profile = describedBy(who.description);
		} else if (creds.platform === "instagram") {
			const who = await this.#instagram(creds.app ?? "own").identity(
				creds.pageToken,
				creds.channelId,
			);
			profile = describedBy(who.biography);
		} else {
			// TikTok replaces the refresh token on every refresh: the refresh and the read go under the channel's lock as an
			// upload's do, and the credentials this refresh saved are the ones the check below compares against
			const read = await this.store.withLock(channel.id, async () => {
				const stored = readCredentials(this.vault, channel.id);
				if (stored?.platform !== "tiktok")
					throw new PublishError(
						"not_connected",
						"the channel is not connected; connect it again",
					);
				const { tt, fresh } = await this.#refreshTikTok(channel.id, stored);
				if (fresh.openId !== stored.channelId)
					throw new PublishError(
						"identity_mismatch",
						"the token answers for another TikTok account; connect again",
					);
				return {
					profile: await tiktokProfile(
						tt,
						fresh.accessToken,
						fresh.scopes,
						false,
					),
					creds: readCredentials(this.vault, channel.id),
				};
			});
			profile = read.profile;
			creds = read.creds ?? creds;
		}
		// A failed disconnect can leave the channel row after deleting its token. A reconnect can replace the token within the same millisecond.
		const current = this.store.channel(channel.id);
		if (
			!current ||
			current.connectedAt !== channel.connectedAt ||
			current.platform !== creds.platform ||
			current.account?.id !== channel.account?.id ||
			!isDeepStrictEqual(readCredentials(this.vault, channel.id), creds)
		)
			throw new PublishError(
				"not_connected",
				"the connection changed while reading the description; refresh it again",
			);
		const next: Channel = { ...current, profile };
		this.store.saveChannel(next);
		return { ...next, connected: true };
	}

	// Manage a post only on the authenticated channel named at review. A GET cannot
	// be turned into a mutation by selecting another action in its query string.
	readonly #postReviews = new PostReviews();
	async manage(
		ref: string,
		mode: "get" | "review" | "apply",
		params: unknown,
		approval?: unknown,
	): Promise<Json> {
		const channel = this.store.findChannel(ref);
		if (!channel)
			throw new PublishError("no_channel", "No such publishing channel");
		const now = (this.#o.now ?? Date.now)();
		const action = parsePostAction(channel, params, mode === "get", now);
		if (mode === "review")
			return { review: this.#postReviews.prepare(channel, action, now) };
		if (mode === "apply")
			this.#postReviews.consume(channel, action, approval, now);
		return this.store.withLock(channel.id, async (): Promise<Json> => {
			const creds = readCredentials(this.vault, channel.id);
			const active = this.store.channel(channel.id);
			if (
				!creds ||
				!active ||
				active.connectedAt !== channel.connectedAt ||
				channel.account?.id !== creds.channelId ||
				active.account?.id !== creds.channelId ||
				creds.platform !== channel.platform
			)
				throw new PublishError(
					"not_connected",
					"Check the connection and review again",
				);
			if (creds.platform === "youtube" && action.platform === "youtube") {
				const yt = this.#youtube(creds.app ?? "own").client;
				const { accessToken, scopes } = await yt.refreshAccess(
					creds.refreshToken,
				);
				if ((await yt.identity(accessToken)).channelId !== creds.channelId)
					throw new PublishError(
						"identity_mismatch",
						"The YouTube connection changed",
					);
				const result = await yt.manage(
					accessToken,
					creds.channelId,
					action.params,
					scopes,
				);
				if (
					action.params.action === "schedule_set" ||
					action.params.action === "schedule_cancel"
				) {
					try {
						for (const record of this.store.records()) {
							if (
								record.channelId !== channel.id ||
								record.postId !== action.params.video_id ||
								record.status !== "complete"
							)
								continue;
							const { publishAt: _previous, ...base } = record;
							this.store.saveRecord(
								action.params.action === "schedule_set"
									? { ...base, publishAt: action.params.publish_at }
									: base,
							);
						}
					} catch (error) {
						return {
							result: {
								...result,
								record_warning: `YouTube confirmed the change but the local schedule could not be updated (${error instanceof PublishError ? error.code : networkWord(error)})`,
							},
						};
					}
				}
				return { result };
			}
			if (creds.platform === "instagram" && action.platform === "instagram") {
				const ig = this.#instagram(creds.app ?? "own");
				const account = {
					igUserId: creds.channelId,
					pageToken: creds.pageToken,
				};
				const op = action.params;
				if (op.action === "audio_search")
					return {
						result: {
							audio: (await ig.searchAudio(
								{
									igUserId: creds.channelId,
									...(creds.audio && creds.userToken
										? { userToken: creds.userToken }
										: {}),
								},
								op.query,
							)) as unknown as Json,
						},
					};
				if (op.action === "comments_list")
					return {
						result: {
							comments: (await ig.listComments(
								account,
								op.media_id,
							)) as unknown as Json,
						},
					};
				return {
					result: (await ig.manageComment(account, op)) as unknown as Json,
				};
			}
			if (creds.platform === "tiktok" && action.platform === "tiktok") {
				const { tt, fresh } = await this.#refreshTikTok(channel.id, creds);
				if (fresh.openId !== creds.channelId)
					throw new PublishError(
						"identity_mismatch",
						"The TikTok connection changed",
					);
				return {
					result: (await tt.directPostCreator(fresh)) as unknown as Json,
				};
			}
			throw new PublishError("identity_mismatch", "The channel changed");
		});
	}

	// ---- review and upload

	async review(
		request: PublishRequest,
		path: string,
		options: { scheduled?: boolean } = {},
	) {
		const file = await hashFile(path, this.#o.probeDuration);
		const drive = this.driveConnected();
		if (
			request.channel.platform === "tiktok" &&
			(request.tiktok?.mode === "direct" || options.scheduled)
		) {
			const access = await this.#syncAccess(request.channel);
			if (access.kind !== "tiktok")
				throw new PublishError("identity_mismatch", "Expected TikTok");
			const creator = await access.tt.preflight(
				access,
				request.tiktok ?? { mode: "inbox" },
				file.durationSeconds,
			);
			return {
				file,
				review: review(request, file, {
					drive,
					...(creator ? { creator } : {}),
				}),
			};
		}
		return {
			file,
			review: review(request, file, {
				drive,
				now: (this.#o.now ?? Date.now)(),
			}),
		};
	}

	/**
	 * Sends the file after the person's approval. Returns the record (status `complete`, `uncertain` or `failed`); throws a
	 * PublishError only when nothing was sent. Never repeats an upload that may have gone through.
	 */
	async upload(
		request: PublishRequest,
		path: string,
		approval: string,
		hooks: UploadHooks = { project: "" },
	): Promise<PublishRecord> {
		if (hooks.signal?.aborted) throw new PublishError("canceled", "canceled");
		return withUploadSnapshot(
			path,
			this.#o.probeDuration,
			(file, data) =>
				this.#uploadSnapshot(request, file, data, approval, hooks),
			hooks.signal,
		).catch((error) => {
			if (hooks.signal?.aborted && !(error instanceof PublishError))
				throw new PublishError("canceled", "canceled");
			throw error;
		});
	}

	async #uploadSnapshot(
		request: PublishRequest,
		file: FileInfo,
		data: Payload,
		approval: string,
		hooks: UploadHooks,
	): Promise<PublishRecord> {
		if (hooks.signal?.aborted) throw new PublishError("canceled", "canceled");
		const channel = request.channel;
		const drive = this.driveConnected();
		const reviewed = review(request, file, {
			drive,
			now: (this.#o.now ?? Date.now)(),
		});
		if (reviewed.problems.length)
			throw new PublishError(
				"bad_params",
				`not sent: ${reviewed.problems.join("; ")}`,
			);
		if (approval !== reviewed.hash)
			throw new PublishError(
				"approval_mismatch",
				"not sent: the approval does not match this exact review (a word, setting or the file changed); review again",
			);
		if (!hasCredentials(this.vault, channel.id))
			throw new PublishError(
				"not_connected",
				"not sent: the channel is not connected (no token in the keychain); connect it again",
			);
		if (!this.store.claim(channel.id, file.sha256))
			throw this.#duplicate(channel.id, file.sha256);
		const record: PublishRecord = {
			id: newId("pub"),
			project: hooks.project,
			channelId: channel.id,
			platform: channel.platform,
			filename: file.name,
			sha256: file.sha256,
			bytes: file.bytes,
			title: compose(request).title,
			privacy: sentPrivacy(request),
			status: "uploading",
			approval,
			createdAt: new Date().toISOString(),
		};
		this.store.saveRecord({ ...record, pid: process.pid });
		const finish = (
			patch: Partial<PublishRecord>,
			keepClaim: boolean,
		): PublishRecord => {
			const done = { ...record, ...patch } as PublishRecord;
			this.store.saveRecord(done);
			if (!keepClaim) this.store.release(channel.id, file.sha256);
			return done;
		};
		let sent = false;
		let transferStarted = false;
		try {
			const report = (n: number, message: string) =>
				hooks.progress?.(
					Math.min(0.95, 0.05 + 0.9 * (n / Math.max(1, file.bytes))),
					message,
				);
			const result = await this.store.withLock(
				channel.id,
				() => {
					hooks.signal?.throwIfAborted();
					return this.#send(
						request,
						data,
						file,
						deliveryOf(channel.platform, { drive }),
						(n) => {
							sent = true;
							report(n, `sent ${n} of ${file.bytes} bytes`);
						},
						// the copy going into Drive is not a send to the channel: it does not make the publish uncertain
						(n) => report(n, `put ${n} of ${file.bytes} bytes in Google Drive`),
						() => {
							hooks.signal?.throwIfAborted();
							transferStarted = true;
						},
						hooks.signal,
					);
				},
				hooks.signal,
			);
			hooks.progress?.(1, "done");
			return finish({ status: "complete", ...result }, true);
		} catch (error) {
			const e = hooks.signal?.aborted
				? new PublishError(
						"canceled",
						transferStarted
							? "canceled while the video was being sent; the post may exist, check the service"
							: "canceled; nothing was published",
						transferStarted,
					)
				: error instanceof PublishError
					? error
					: new PublishError(
							sent ? "upload_uncertain" : "unexpected",
							`${
								sent
									? "the upload broke after sending began; check the service"
									: "the upload stopped before sending anything"
							} (${networkWord(error)})`,
							sent,
							{ why: "local", step: sent ? "transfer" : "check" },
						);
			// a post may exist unless the failure proves there is none: the call site says so (`published: "no"`), the service
			// refused the file (`upload_failed`), or nothing had been sent
			const maybe =
				e.uncertain ||
				(sent && e.code !== "upload_failed" && e.failure?.published !== "no");
			const failure = failureOf(
				// a cancel says nothing about the step it stopped
				e,
				{
					step: transferStarted ? "transfer" : "connection",
					published: maybe ? "unknown" : "no",
				},
			);
			const kept: StoredFailure = {
				code: e.code,
				// a job's error is one line of text: the verdict stands in it too
				message:
					maybe || /nothing was|not sent/i.test(e.message)
						? e.message
						: `${e.message}; nothing was published`,
				failure: maybe
					? { ...failure, published: "unknown", retry: "after_check" }
					: failure,
			};
			finish({ status: maybe ? "uncertain" : "failed", error: kept }, maybe);
			// nothing was sent: the caller learns the reason; something may exist: the record says so and the job still ends
			if (!maybe) {
				e.message = kept.message;
				e.failure = kept.failure;
				e.recordId = record.id;
				throw e;
			}
			return { ...record, status: "uncertain", error: kept };
		}
	}

	/**
	 * The refusal of a render this channel already has a claim for: which record holds it, its status, and why it blocks. The
	 * claim alone decides; a record that cannot be found or read only changes the words.
	 */
	#duplicate(channelId: string, sha256: string): PublishError {
		let holder: PublishRecord | undefined;
		let unreadable = false;
		try {
			holder = this.store
				.records()
				.filter(
					(r) =>
						r.channelId === channelId &&
						r.sha256 === sha256 &&
						r.status !== "failed",
				)
				.at(-1);
		} catch {
			// one damaged record file stops the list: the refusal stands and says that the records could not be read
			unreadable = true;
		}
		const published =
			holder?.status === "complete" ? ("yes" as const) : ("unknown" as const);
		const why = holder
			? `publish record ${holder.id} (${holder.status}, ${holder.createdAt}) ${
					holder.status === "complete"
						? "already sent this render to this channel"
						: holder.status === "uploading"
							? "is sending this render to this channel now"
							: "may have sent this render to this channel: look at the channel on the service first"
				}`
			: `this render is marked as sent (or maybe sent) to this channel, but ${
					unreadable
						? "the publish records could not be read"
						: "no publish record says how it ended"
				}: look at the channel on the service first`;
		const e = new PublishError("duplicate", `not sent: ${why}`, false, {
			step: "check",
			why: "local",
			published,
		});
		if (holder) e.recordId = holder.id;
		return e;
	}

	// ---- pinned comment templates and channel settings (#1867)

	pinnedTemplates(): readonly PinnedTemplate[] {
		return this.store.pinnedTemplates();
	}

	/** Creates a template or replaces the one of that name (all its variants). Throws `bad_params` and saves nothing on a wrong name or text. */
	setPinnedTemplate(
		name: unknown,
		variants: unknown,
	): { saved: PinnedTemplate; created: boolean } {
		const saved: PinnedTemplate = {
			name: templateName(name),
			variants: parseVariants(variants),
		};
		return { saved, ...this.store.savePinnedTemplate(saved) };
	}

	/** Removes a template and every channel's own text for it; `copies` counts the saved words that still name it. */
	removePinnedTemplate(name: unknown): {
		removed: boolean;
		channels: number;
		copies: number;
	} {
		return this.store.removePinnedTemplate(templateName(name));
	}

	/**
	 * Changes a channel's settings (`Channel.defaults`, glossary 채널 기본값) with a merge-style patch (`applyDefaultsPatch`):
	 * strict on every field, a field left out stays, `null` clears. Works for a channel whose token is gone too: the settings
	 * hold no token. `voicePresets` are the ids `voice_preset` may name. Throws `no_channel` or `bad_params` and writes nothing.
	 */
	setChannelDefaults(
		ref: string,
		patch: unknown,
		voicePresets?: readonly string[],
	): Channel {
		const channel = this.store.findChannel(ref);
		if (!channel)
			throw new PublishError(
				"no_channel",
				`no channel "${ref}" (\`publish channels\`)`,
			);
		const templates = this.store.pinnedTemplates();
		const saved = this.store.updateChannelDefaults(channel.id, (current) =>
			applyDefaultsPatch(current, patch, templates, voicePresets),
		);
		if (!saved)
			throw new PublishError("no_channel", `the channel "${ref}" is gone`);
		return saved;
	}

	/**
	 * Keeps that the person went through the channel's exposure settings now (glossary 노출 점검, #2203). Fishcut cannot read the
	 * settings, so this is the person's word and nothing is asked of the service. A service without a check is `bad_params`.
	 */
	checkExposure(ref: string): Channel {
		const channel = this.store.findChannel(ref);
		if (!channel)
			throw new PublishError(
				"no_channel",
				`no channel "${ref}" (\`publish channels\`)`,
			);
		if (exposureItems(channel.platform).length === 0)
			throw new PublishError(
				"bad_params",
				`there is no exposure check for ${channel.platform}`,
			);
		const saved = this.store.saveExposureCheck(
			channel.id,
			new Date().toISOString(),
		);
		if (!saved)
			throw new PublishError("no_channel", `the channel "${ref}" is gone`);
		return saved;
	}

	// ---- saved words

	/** The project's words and every step they went through. */
	copyOf(project: string): {
		copy: PublishCopy | null;
		history: readonly CopyEntry[];
	} {
		return {
			copy: this.store.state().copies[project] ?? null,
			history: this.store.copyHistory(project),
		};
	}

	/**
	 * Saves the words as one history step labelled with what the person changed. Restoring an older step is a step too,
	 * so the history only grows and nothing a person typed is lost.
	 */
	saveCopy(
		project: string,
		copy: PublishCopy,
		label: string,
	): { changed: boolean } {
		return this.store.saveCopy(project, copy, label);
	}

	restoreCopy(project: string, index: number): { changed: boolean } {
		const entry = this.store.copyHistory(project)[index];
		if (!entry)
			throw new PublishError(
				"no_step",
				`there is no step ${index} in this project's history of words`,
			);
		return this.store.saveCopy(project, entry.copy, COPY_RESTORE_LABEL);
	}

	// ---- metrics

	/**
	 * Fetches the numbers of a finished publish (glossary 게시 지표) and keeps them as one snapshot. The numbers a service
	 * does not give are named in `gaps` with the reason; a token the service refuses throws `token_rejected`.
	 */
	async fetchMetrics(
		recordId: string,
		signal?: AbortSignal,
	): Promise<MetricSnapshot> {
		const record = this.store.records().find((r) => r.id === recordId);
		if (!record)
			throw new PublishError(
				"no_record",
				`no publish record "${recordId}" (\`publish records\`)`,
			);
		if (record.status !== "complete")
			throw new PublishError(
				"not_published",
				`the publish is ${record.status}: there is nothing to read numbers of`,
			);
		const channel = this.store.channel(record.channelId);
		if (!channel)
			throw new PublishError(
				"no_channel",
				"the channel of this record was removed",
			);
		const values: MetricSnapshot["values"] = {};
		const gaps: { metric: MetricName | "all"; reason: GapReason }[] = [];
		const give = (v: Record<string, number | undefined>) => {
			for (const [k, n] of Object.entries(v))
				if (n !== undefined) (values as Record<string, number>)[k] = n;
		};
		await this.store.withLock(
			channel.id,
			async () => {
				const creds = readCredentials(this.vault, channel.id);
				if (!creds)
					throw new PublishError(
						"not_connected",
						"the channel is not connected (no token in the keychain); connect it again",
					);
				if (creds.platform === "youtube") {
					if (!record.postId)
						return void gaps.push({ metric: "all", reason: "no_post_id" });
					const yt = this.#youtube(creds.app ?? "own", signal).client;
					const { accessToken } = await yt.refreshAccess(creds.refreshToken);
					const stats = await yt.statistics(accessToken, record.postId);
					if (stats === "gone")
						return void gaps.push({ metric: "all", reason: "not_available" });
					give(stats);
					const kept = await yt.retention(
						accessToken,
						record.postId,
						new Date(record.createdAt),
					);
					if (typeof kept === "string")
						for (const metric of [
							"retentionPercent",
							"avgWatchSeconds",
						] as const)
							gaps.push({ metric, reason: kept });
					else give(kept);
					for (const metric of ["shares", "saves", "reach"] as const)
						gaps.push({ metric, reason: "not_available" });
				} else if (creds.platform === "instagram") {
					if (!record.postId)
						return void gaps.push({ metric: "all", reason: "no_post_id" });
					const r = await this.#instagram(creds.app ?? "own", signal).insights(
						{ pageToken: creds.pageToken },
						record.postId,
					);
					give(r.values);
					for (const g of r.gaps)
						gaps.push({ metric: g.metric as MetricName, reason: g.reason });
					gaps.push({ metric: "retentionPercent", reason: "not_available" });
				} else {
					if (!record.postId)
						return void gaps.push({ metric: "all", reason: "no_post_id" });
					const { tt, fresh } = await this.#refreshTikTok(
						channel.id,
						creds,
						signal,
					);
					const stats = await tt.videoStats(fresh.accessToken, record.postId);
					if (stats === "scope_missing")
						gaps.push({ metric: "all", reason: "scope_missing" });
					else if (stats === "gone")
						gaps.push({ metric: "all", reason: "not_available" });
					else give(stats);
					for (const metric of [
						"saves",
						"reach",
						"retentionPercent",
						"avgWatchSeconds",
					] as const)
						gaps.push({ metric, reason: "not_available" });
				}
			},
			signal,
		);
		signal?.throwIfAborted();
		const snapshot: MetricSnapshot = {
			recordId,
			platform: record.platform,
			fetchedAt: new Date().toISOString(),
			values,
			gaps,
		};
		this.store.saveSnapshot(snapshot);
		return snapshot;
	}

	// ---- sync (#1674)

	/**
	 * What a sync needs to call the service: a fresh access token. Read under the channel's lock, as an upload does:
	 * a TikTok refresh replaces the stored refresh token, and two users of the connection must not use the old one.
	 * The lock is let go before the reads, so an upload that starts meanwhile is not held up by a long sync.
	 */
	#syncAccess(channel: Channel): Promise<SyncAccess> {
		return this.store.withLock(channel.id, async (): Promise<SyncAccess> => {
			const creds = readCredentials(this.vault, channel.id);
			if (!creds || creds.platform !== channel.platform)
				throw new PublishError(
					"not_connected",
					"the channel is not connected (no token in the keychain); connect it again",
				);
			if (creds.platform === "youtube") {
				const yt = this.#youtube(creds.app ?? "own").client;
				const { accessToken, scopes } = await yt.refreshAccess(
					creds.refreshToken,
				);
				return {
					kind: "youtube",
					yt,
					accessToken,
					accountId: creds.channelId,
					...(scopes ? { scopes } : {}),
				};
			}
			if (creds.platform === "tiktok") {
				const { tt, fresh } = await this.#refreshTikTok(channel.id, creds);
				if (fresh.openId !== creds.channelId)
					throw new PublishError(
						"identity_mismatch",
						"the token answers for another TikTok account; connect again",
					);
				return {
					kind: "tiktok",
					tt,
					accessToken: fresh.accessToken,
					scopes: fresh.scopes,
				};
			}
			return {
				kind: "instagram",
				ig: this.#instagram(creds.app ?? "own"),
				account: { igUserId: creds.channelId, pageToken: creds.pageToken },
			};
		});
	}

	/**
	 * Reads one channel again and merges it into the channel analysis (glossary 동기화, #1674): the video list, each
	 * video's numbers as a new observation, the follower count and, for YouTube, the retention curves (sync.ts says which
	 * requests each service gets). `manual`: a person started it, so every video gets an observation (the daemon's timer
	 * observes an old video about once a day).
	 *
	 * Never throws for a service's refusal: that is the result (`failed`, with the code) and the stored data stays. It
	 * throws only `no_channel`. A sync of a channel whose connection another job is using ends `skipped` after the lock's
	 * short wait. The merge and the write are one step (`updateChannelAnalysis`) after all reads, so a disconnect or the
	 * 30-day rule that ran during the reads is not undone. The caller owns "one sync per channel at a time".
	 */
	async syncChannel(
		ref: string,
		options: { manual: boolean },
	): Promise<ChannelSyncResult> {
		const channel = this.store.findChannel(ref);
		if (!channel)
			throw new PublishError(
				"no_channel",
				`no channel "${ref}" (\`publish channels\`)`,
			);
		const now = (this.#o.now ?? Date.now)();
		const ctx = {
			channelId: channel.id,
			platform: channel.platform,
			now,
			manual: options.manual,
		};
		const base = {
			channelId: channel.id,
			platform: channel.platform,
			name: channel.name,
			attemptedAt: new Date(now).toISOString(),
		};
		const none = { listed: 0, added: 0, observed: 0 };
		try {
			const access = await this.#syncAccess(channel);
			const prev = this.store
				.channelAnalysis()
				?.channels.find((c) => c.channelId === channel.id);
			// the insights file (#1770) tells which blocks are due. One that cannot be read is no reason to skip the sync, but
			// the reports that only fill it are not asked: without it every report is due, and each sync would send them all
			// again for a file that cannot take them
			let prevInsights: ChannelInsights | undefined;
			let tables = true;
			let unreadable: SyncError | undefined;
			/** What this sync read but could not write to the detail file. */
			const lost: SyncError[] = [];
			try {
				prevInsights = this.store.channelInsights(channel.id);
			} catch (error) {
				// the tables wait for a readable file; the sync says so below
				tables = false;
				unreadable = syncError("insights_file", error);
			}
			const main =
				access.kind === "youtube"
					? await readYouTube({
							yt: access.yt,
							accessToken: access.accessToken,
							accountId: access.accountId,
							...(prev ? { prev } : {}),
							...(prevInsights ? { prevInsights } : {}),
							tables,
							now,
							manual: options.manual,
						})
					: access.kind === "tiktok"
						? await readTikTok({
								...access,
								business: {
									...this.#clientOptions(),
									channelId: channel.id,
									grant: () => this.#business.grants.metrics(channel),
								},
								now,
								tables,
							})
						: await readInstagram({
								ig: access.ig,
								account: access.account,
								now,
								manual: options.manual,
								...(prev ? { prev } : {}),
								...(prevInsights ? { prevInsights } : {}),
								tables,
							});
			// the list itself was refused (TikTok without `video.list`): the same as any other failure of the whole sync, so the
			// stored data stays and the channel's `errors` say `sync` with the reason
			if (!main.videosRead)
				throw new PublishError(
					main.errors.find((e) => e.scope === "videos")?.reason ??
						"scope_missing",
					"the connection cannot read this channel's videos; connect it again with the permission granted",
				);
			// what needs a permission beyond the list (#1771): each part fails on its own into `errors`, never into the sync
			const extras = await this.#readExtras(
				channel,
				access,
				main,
				now,
				options.manual,
				tables,
			);
			const read: ChannelRead = extras.errors.length
				? { ...main, errors: [...main.errors, ...extras.errors] }
				: main;
			// The series and breakdowns go to the channel's own file first (#1770), so that a file that cannot be read or
			// written is one more entry of the channel's `errors` and shows in the status, not only in this answer. The file
			// takes nothing when the channel is gone, as the analysis below.
			const fileErrors: SyncError[] = [];
			if (!tables)
				fileErrors.push(
					unreadable ?? {
						scope: "insights_file",
						reason: "storage_unavailable",
					},
				);
			else if (read.insights?.length)
				try {
					const writes = read.insights;
					this.store.updateChannelInsights(channel.id, (current) =>
						mergeInsights(current, channel.id, channel.platform, writes),
					);
				} catch (error) {
					fileErrors.push({
						...syncError("insights_file", error),
						reason: "storage_unavailable",
					});
				}
			const stored = fileErrors.length
				? { ...read, errors: [...read.errors, ...fileErrors] }
				: read;
			const done: { outcome?: MergeOutcome } = {};
			const recorded = this.#recordedPosts(channel);
			this.store.updateChannelAnalysis(channel.id, (current) => {
				done.outcome = mergeChannelRead(current, stored, {
					...ctx,
					recorded,
				});
				return done.outcome.row;
			});
			if (extras.change)
				try {
					this.store.updateChannelDetail(channel.id, extras.change);
				} catch (error) {
					// the list is merged; the detail file could not be written: this answer says so and the next sync reads it again
					lost.push({
						...syncError("insights_file", error),
						reason: "storage_unavailable",
					});
				}
			if (!done.outcome)
				return {
					...base,
					...none,
					status: "skipped",
					errors: [],
					error: {
						code: "no_channel",
						message:
							"the channel was disconnected while it was read; nothing was kept",
					},
				};
			const errors = [...stored.errors, ...lost];
			return {
				...base,
				listed: read.listedIds.length,
				added: done.outcome.added,
				observed: done.outcome.observed,
				status: errors.some(isSyncWarning) ? "partial" : "synced",
				errors,
			};
		} catch (error) {
			const e =
				error instanceof PublishError
					? error
					: new PublishError(
							"unexpected",
							`the sync stopped unexpectedly on this computer (${networkWord(error)}; its text is not shown: it could hold a secret)`,
							false,
							{ why: "local" },
						);
			// a token the service refuses, or none left in the keychain: what was known about the connection is stale
			if (e.code === "token_rejected" || e.code === "not_connected")
				this.#connected.forget(channel.id);
			// another job is using the connection: nothing was asked and nothing is recorded, so the next try is not delayed
			if (e.code === "busy")
				return {
					...base,
					...none,
					status: "skipped",
					errors: [],
					error: { code: e.code, message: e.message },
				};
			try {
				this.store.updateChannelAnalysis(channel.id, (current) =>
					failChannelRead(current, e.code, ctx, e.failure?.service),
				);
			} catch {
				// the reason is in the answer; the stored files are not readable now
			}
			return {
				...base,
				...none,
				status: "failed",
				errors: [syncError("sync", e)],
				error: storedFailure(e, "read"),
			};
		}
	}

	/**
	 * The channel's posts that publish records say went out and that its list should name: on YouTube every one (the list
	 * is the owner's), elsewhere the public ones.
	 */
	#recordedPosts(channel: Channel): RecordedPost[] {
		let records: PublishRecord[];
		try {
			records = this.store.records();
		} catch {
			// a damaged record file does not fail the sync; these posts are judged once it reads again
			return [];
		}
		return records.flatMap((r) =>
			r.channelId === channel.id &&
			r.status === "complete" &&
			r.postId &&
			(channel.platform === "youtube" || r.privacy === "public")
				? [{ postId: r.postId, sentAt: r.publishAt ?? r.createdAt }]
				: [],
		);
	}

	/**
	 * The reads that need a permission beyond the video list (#1771, sync-extra.ts), after the ordinary read. It never
	 * throws: a part that fails is an entry of `errors`, and an insights file that cannot be read is the sync's own
	 * `insights_file` entry (#1770), not a failed sync.
	 */
	async #readExtras(
		channel: Channel,
		access: SyncAccess,
		read: ChannelRead,
		now: number,
		manual: boolean,
		/** False when the channel's insights file cannot be read: the sync says so once (`insights_file`), and these parts wait for a file they can use. */
		tables: boolean,
	): Promise<ExtraRead> {
		if (!tables) return { errors: [] };
		const extraAccess: ExtraAccess =
			access.kind === "youtube"
				? {
						kind: "youtube",
						accessToken: access.accessToken,
						...(access.scopes ? { scopes: access.scopes } : {}),
					}
				: access.kind === "instagram"
					? { kind: "instagram", account: access.account }
					: { kind: "tiktok" };
		try {
			return await readExtras({
				access: extraAccess,
				clients: {
					youtube: new YouTubeExtra(this.#clientOptions()),
					comments: new InstagramComments(this.#clientOptions()),
				},
				channelId: channel.id,
				...(channel.connectedAt ? { connectedAt: channel.connectedAt } : {}),
				read,
				prev: this.store.channelDetail(channel.id),
				now,
				manual,
			});
		} catch (error) {
			const cause = {
				...syncError("", error),
				...(error instanceof PublishError
					? {}
					: { reason: "storage_unavailable" }),
			};
			const scopes =
				access.kind === "youtube"
					? ["reach"]
					: access.kind === "instagram"
						? ["comments"]
						: [];
			return { errors: scopes.map((scope) => ({ ...cause, scope })) };
		}
	}

	async #send(
		request: PublishRequest,
		data: Payload,
		file: FileInfo,
		delivery: Delivery | null,
		/** Bytes reached the channel's service: from here on a failure may have left a post. */
		onProgress: (n: number) => void,
		/** Bytes reached Google Drive (progress only; nothing is at the channel yet). */
		onDriveProgress: (n: number) => void,
		startTransfer: () => void,
		signal?: AbortSignal,
	): Promise<Partial<PublishRecord>> {
		const channel = request.channel;
		const creds = readCredentials(this.vault, channel.id);
		if (!creds || creds.platform !== channel.platform)
			throw new PublishError(
				"not_connected",
				"the channel is not connected; connect it again",
			);
		const words = compose(request);
		if (creds.platform === "youtube") {
			const yt = this.#youtube(creds.app ?? "own", signal).client;
			const { accessToken } = await yt.refreshAccess(creds.refreshToken);
			const who = await yt.identity(accessToken);
			if (who.channelId !== creds.channelId)
				throw new PublishError(
					"identity_mismatch",
					"the token answers for another YouTube channel; connect again",
				);
			if (
				request.publishAt &&
				Date.parse(request.publishAt) <= (this.#o.now ?? Date.now)()
			)
				throw new PublishError(
					"bad_params",
					"The YouTube publication time passed while waiting; nothing was sent",
				);
			const r = await yt.upload(
				accessToken,
				{
					title: words.title,
					description: words.description,
					tags: words.tags,
					categoryId: youtubeCategory(channel),
					privacyStatus: request.privacy,
					madeForKids: request.madeForKids,
					containsSyntheticMedia: request.containsSyntheticMedia,
					...(request.publishAt
						? { publishAt: new Date(request.publishAt).toISOString() }
						: {}),
				},
				data,
				onProgress,
				startTransfer,
			);
			return {
				postId: r.videoId,
				...(request.publishAt
					? { publishAt: new Date(request.publishAt).toISOString() }
					: {}),
				url: `https://www.youtube.com/watch?v=${r.videoId}`,
			};
		}
		if (creds.platform === "instagram" && delivery === "drive") {
			if (file.bytes > REEL_MAX_BYTES)
				throw new PublishError(
					"upload_not_started",
					"Instagram upload: the file is over 300 MB; nothing was sent",
				);
			const { drive, fileId } = await atStep("drive", async () => {
				const { client, accessToken } = await this.#driveAccess(signal);
				const folderId = await client.ensureFolder(accessToken);
				// the same render already in the folder is not put there again (and not shared again before it is checked)
				const found =
					(await client.findBySha256(
						accessToken,
						folderId,
						file.sha256,
						file.bytes,
					)) ??
					(await client.upload(
						accessToken,
						{ folderId, name: file.name, sha256: file.sha256 },
						data,
						onDriveProgress,
					));
				// the permission comes before the container: Instagram fetches the address as soon as the container exists
				await client.shareAnyone(accessToken, found);
				return { drive: client, fileId: found };
			});
			const r = await this.#instagram(creds.app ?? "own", signal).uploadFromUrl(
				{ igUserId: creds.channelId, pageToken: creds.pageToken },
				words.caption,
				drive.directUrl(fileId),
				() => onProgress(file.bytes),
				{
					...(request.isAiGenerated ? { isAiGenerated: true } : {}),
					...(request.instagram ? { instagram: request.instagram } : {}),
				},
				startTransfer,
			);
			return {
				driveFileId: fileId,
				...(r.mediaId ? { postId: r.mediaId } : {}),
				...(r.permalink ? { url: r.permalink } : {}),
				...(r.warning ? { warning: r.warning } : {}),
			};
		}
		if (creds.platform === "instagram") {
			const r = await this.#instagram(creds.app ?? "own", signal).upload(
				{ igUserId: creds.channelId, pageToken: creds.pageToken },
				words.caption,
				data,
				onProgress,
				{
					...(request.isAiGenerated ? { isAiGenerated: true } : {}),
					...(request.instagram ? { instagram: request.instagram } : {}),
				},
				startTransfer,
			);
			return {
				...(r.mediaId ? { postId: r.mediaId } : {}),
				...(r.permalink ? { url: r.permalink } : {}),
				...(r.warning ? { warning: r.warning } : {}),
			};
		}
		const { tt, fresh } = await this.#refreshTikTok(channel.id, creds, signal);
		if (fresh.openId !== creds.channelId)
			throw new PublishError(
				"identity_mismatch",
				"the token answers for another TikTok account; connect again",
			);
		const mode = request.tiktok ?? { mode: "inbox" as const };
		await tt.preflight(fresh, mode, file.durationSeconds);
		const r =
			mode.mode === "direct"
				? await tt.directPost(
						fresh.accessToken,
						{
							title: words.caption,
							settings: {
								...mode.settings,
								...(request.isAiGenerated ? { isAiGenerated: true } : {}),
							},
						},
						data,
						onProgress,
						startTransfer,
					)
				: await tt.inbox(fresh.accessToken, data, onProgress, startTransfer);
		return {
			publishId: r.publishId,
			...(r.postId ? { postId: r.postId } : {}),
		};
	}
}
