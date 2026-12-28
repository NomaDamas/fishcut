// TikTok API for Business grants belong to a single workspace and never replace
// the publishing channel's Login Kit credentials. Only the vault holds these values.

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { TikTokDiscoveryGrant } from "../discovery/tiktok-trends.ts";
import { ConnectionCache } from "./connection-cache.ts";
import type { Fetcher } from "./endpoints.ts";
import { factsText, type ServiceFacts } from "./failure.ts";
import { networkWord, serviceFacts } from "./http.ts";
import oauth from "./oauth.json" with { type: "json" };
import { AuthRelay, relayErrorCode, relayOrigin, relayUrl } from "./relay.ts";
import type { PublishingStore } from "./store.ts";
import { type Channel, PublishError } from "./types.ts";
import { KeychainVault, readCredentials, type SecretVault } from "./vault.ts";

export type TikTokBusinessMode = "accounts" | "discovery";
export type TikTokBusinessContext = {
	store: PublishingStore;
	vault: SecretVault;
	env: NodeJS.ProcessEnv;
	fetch?: Fetcher;
	now: () => number;
};
export type GrantDevice = { deviceKey: string; url: string };
type BaseGrant = GrantDevice & { accessToken: string; revokeToken: string };
type AccountsGrant = BaseGrant & {
	mode: "accounts";
	channelId: string;
	displayId: string;
	businessId: string;
	refreshToken: string;
	expiresAt: number;
	refreshExpiresAt: number;
};
type DiscoveryGrant = BaseGrant & { mode: "discovery"; advertiserId: string };
export type PendingDiscovery = BaseGrant & {
	mode: "discovery";
	advertiserIds: string[];
};
type Stored = DiscoveryGrant | AccountsGrant;
type Account = Channel & { account: { id: string } };

const OPEN_ID = /^[A-Za-z0-9_.-]{1,256}$/;
const ADVERTISER = /^[1-9]\d{0,19}$/;
const validSecret = (value: unknown): value is string =>
	typeof value === "string" && /^[\x21-\x7e]{1,16384}$/.test(value);
const badAnswer = () =>
	new PublishError(
		"bad_answer",
		"TikTok Business returned an incomplete authorization. Connect again.",
	);
const mismatch = () =>
	new PublishError(
		"identity_mismatch",
		"The TikTok account changed. Check the channel and connect TikTok Business again.",
	);
const reconnect = (service?: ServiceFacts) =>
	new PublishError(
		"token_rejected",
		`TikTok Business authorization expired or was refused${service ? ` (${factsText(service)})` : ""}. Reconnect TikTok Business.`,
		false,
		service ? { service } : undefined,
	);
/** The relay's answer as facts: its HTTP status and its own code. */
const relayFacts = (r: {
	status: number;
	body: Record<string, unknown>;
}): ServiceFacts =>
	serviceFacts(
		"Fishcut auth relay",
		{ status: r.status, headers: new Headers() },
		{ reason: relayErrorCode(r.body) || undefined },
	);
const expiry = (value: unknown, now: number): number => {
	if (
		typeof value !== "number" ||
		!Number.isSafeInteger(value) ||
		value < 1 ||
		!Number.isSafeInteger(now + 1000 * value)
	)
		throw badAnswer();
	return now + 1000 * value;
};
export function parseGrant(
	mode: TikTokBusinessMode,
	device: GrantDevice,
	body: Record<string, unknown>,
	now: number,
	channel?: Account,
): AccountsGrant | PendingDiscovery {
	const { access_token: accessToken, sealed_revoke_token: revokeToken } = body;
	if (
		body.mode !== mode ||
		!validSecret(accessToken) ||
		!validSecret(revokeToken)
	)
		throw badAnswer();
	const base = {
		deviceKey: device.deviceKey,
		url: device.url,
		accessToken,
		revokeToken,
	};
	if (mode === "discovery") {
		const ids = body.advertiser_ids;
		if (
			!Array.isArray(ids) ||
			!ids.length ||
			ids.some(
				(id) =>
					typeof id !== "string" || !ADVERTISER.test(id) || id === accessToken,
			)
		)
			throw badAnswer();
		return { ...base, mode, advertiserIds: [...new Set<string>(ids)] };
	}
	const {
		open_id: businessId,
		scope,
		sealed_refresh_token: refreshToken,
	} = body;
	if (
		!channel ||
		typeof businessId !== "string" ||
		!OPEN_ID.test(businessId) ||
		!validSecret(refreshToken)
	)
		throw badAnswer();
	const granted = new Set(
		typeof scope === "string" ? scope.split(",").map((s) => s.trim()) : [],
	);
	if (oauth.tiktokBusinessScopes.some((s) => !granted.has(s)))
		throw new PublishError(
			"scope_missing",
			"TikTok Business needs the account profile, username, videos and insights permissions.",
		);
	return {
		...base,
		mode,
		channelId: channel.id,
		displayId: channel.account.id,
		businessId,
		refreshToken,
		expiresAt: expiry(body.expires_in, now),
		refreshExpiresAt: expiry(body.refresh_token_expires_in, now),
	};
}

export class BusinessGrants {
	readonly #prefix: string;
	readonly #cache: ConnectionCache;
	readonly #noKeychain: boolean;
	constructor(private readonly ctx: TikTokBusinessContext) {
		this.#prefix =
			"fishcut-business:" +
			createHash("sha256").update(ctx.store.dir).digest("hex").slice(0, 24) +
			":";
		this.#noKeychain =
			process.platform !== "darwin" && ctx.vault instanceof KeychainVault;
		this.#cache = new ConnectionCache(
			async (k) =>
				this.#noKeychain
					? false
					: (ctx.vault.hasAsync?.(k) ?? ctx.vault.has(k)),
			ctx.now,
		);
	}
	#key(channel?: Channel) {
		return this.#prefix + (channel ? `accounts:${channel.id}` : "discovery");
	}
	// A distinct lock avoids holding up standard TikTok posts and serializes token
	// rotation, revocation, and credential replacement across daemon and CLI workers.
	lock<T>(channel: Channel | undefined, work: () => Promise<T>) {
		return this.ctx.store.withLock(
			channel ? `ttb-${channel.id}` : "ttb-discovery",
			work,
		);
	}
	has(channel?: Channel) {
		return !this.#noKeychain && this.ctx.vault.has(this.#key(channel));
	}

	channel(ref: string | undefined): Account {
		const channel = ref && this.ctx.store.findChannel(ref);
		if (!channel)
			throw new PublishError(
				"no_channel",
				"Select a connected TikTok publishing channel.",
			);
		if (channel.platform !== "tiktok" || !channel.account?.id)
			throw new PublishError(
				"bad_params",
				"Accounts requires a TikTok publishing channel.",
			);
		return channel as Account;
	}
	assertConnected(channel: Account) {
		const current = this.ctx.store.channel(channel.id);
		const creds = readCredentials(this.ctx.vault, channel.id);
		if (!current || creds?.platform !== "tiktok")
			throw new PublishError(
				"not_connected",
				"Connect the TikTok publishing channel first.",
			);
		if (
			current.platform !== "tiktok" ||
			current.connectedAt !== channel.connectedAt ||
			current.account?.id !== channel.account.id ||
			creds.channelId !== channel.account.id
		)
			throw mismatch();
	}

	#load(channel?: Channel): Stored | undefined {
		if (this.#noKeychain) return;
		const raw = this.ctx.vault.get(this.#key(channel));
		if (raw === undefined) return;
		try {
			const grant = JSON.parse(raw) as Stored;
			if (
				!grant ||
				!validSecret(grant.accessToken) ||
				!validSecret(grant.revokeToken) ||
				!validSecret(grant.deviceKey) ||
				typeof grant.url !== "string" ||
				relayOrigin(grant.url) !== grant.url
			)
				throw badAnswer();
			if (
				!channel &&
				grant.mode === "discovery" &&
				typeof grant.advertiserId === "string" &&
				ADVERTISER.test(grant.advertiserId)
			)
				return grant;
			if (
				channel &&
				grant.mode === "accounts" &&
				grant.channelId === channel.id &&
				grant.displayId === channel.account?.id &&
				typeof grant.businessId === "string" &&
				OPEN_ID.test(grant.businessId) &&
				validSecret(grant.refreshToken) &&
				Number.isSafeInteger(grant.expiresAt) &&
				Number.isSafeInteger(grant.refreshExpiresAt)
			)
				return grant;
		} catch {
			// damaged text and a wrong shape end the same way below; the text is a credential, so nothing of it is said
		}
		throw new PublishError(
			"vault_unavailable",
			"The stored TikTok Business grant is invalid or belongs to another channel. Remove the local grant and reconnect.",
		);
	}
	#save(grant: Stored, channel?: Channel) {
		const key = this.#key(channel);
		this.ctx.vault.set(key, JSON.stringify(grant));
		this.#cache.set(key, true);
	}
	saveNew(
		grant: AccountsGrant | PendingDiscovery,
		channel?: Account,
		advertiserId?: string,
	) {
		if (this.has(channel))
			throw new PublishError(
				"busy",
				"Disconnect the current TikTok Business grant before replacing it.",
			);
		if (grant.mode === "accounts") {
			if (
				!channel ||
				channel.account.id !== grant.displayId ||
				channel.id !== grant.channelId
			)
				throw mismatch();
			this.assertConnected(channel);
			this.#save(grant, channel);
		} else {
			if (
				channel ||
				!advertiserId ||
				!grant.advertiserIds.includes(advertiserId)
			)
				throw new PublishError(
					"bad_params",
					"Choose an advertiser ID from this authorization.",
				);
			const { advertiserIds: _ids, ...base } = grant;
			this.#save({ ...base, advertiserId });
		}
	}
	discoveryStatus() {
		// A credential that is damaged, or that a locked keychain holds back, is still there to remove. Never project its
		// contents into a status response.
		try {
			const g = this.#load();
			this.#cache.set(this.#key(), !!g);
			return g?.mode === "discovery"
				? { connected: true, advertiser_id: g.advertiserId }
				: { connected: false };
		} catch (error) {
			if (
				error instanceof PublishError &&
				(error.code === "vault_unavailable" ||
					error.code === "keychain_unavailable") &&
				this.has()
			)
				return { connected: true };
			throw error;
		}
	}
	readonly discovery: TikTokDiscoveryGrant = {
		// The UI polls this frequently. No secret read and no synchronous keychain subprocess.
		present: () =>
			this.ctx.vault.hasAsync
				? this.#cache.peek(this.#key()) === true
				: this.has(),
		read: () => {
			const g = this.#load();
			if (g?.mode === "discovery")
				return { advertiserId: g.advertiserId, accessToken: g.accessToken };
		},
	};
	#relay(grant: Stored) {
		if (relayUrl(this.ctx.env) !== grant.url)
			throw new PublishError(
				"relay_unreachable",
				"Restore the original TikTok Business relay address to manage this grant.",
			);
		return new AuthRelay(grant.url, this.ctx);
	}
	async #fresh(channel: Account, grant: AccountsGrant) {
		const now = this.ctx.now();
		if (grant.expiresAt > now + 60_000) return grant;
		if (grant.refreshExpiresAt <= now) throw reconnect();
		const r = await this.#relay(grant).post("tiktok-business", "refresh", {
			mode: "accounts",
			open_id: grant.businessId,
			sealed_refresh_token: grant.refreshToken,
			device_key: grant.deviceKey,
		});
		if (!r.ok) {
			if (relayErrorCode(r.body) === "scope_missing")
				throw new PublishError(
					"scope_missing",
					"TikTok Business permissions have changed.",
					false,
					{ service: relayFacts(r) },
				);
			throw reconnect(relayFacts(r));
		}
		const next = parseGrant("accounts", grant, r.body, now, channel);
		if (
			next.mode !== "accounts" ||
			next.businessId !== grant.businessId ||
			!isDeepStrictEqual(this.#load(channel), grant)
		)
			throw mismatch();
		this.assertConnected(channel);
		this.#save(next, channel);
		return next;
	}
	async metrics(channel: Channel) {
		if (!this.has(channel)) return;
		return this.lock(channel, async () => {
			const grant = this.#load(channel);
			if (grant?.mode !== "accounts" || !channel.account) throw mismatch();
			this.assertConnected(channel as Account);
			const g = await this.#fresh(channel as Account, grant);
			return { businessId: g.businessId, accessToken: g.accessToken };
		});
	}
	async disconnect(channel: Account | undefined, localOnly: boolean) {
		return this.lock(channel, async () => {
			if (!this.has(channel))
				throw new PublishError(
					"not_connected",
					"TikTok Business is not connected.",
				);
			if (!localOnly) {
				let grant = this.#load(channel);
				if (!grant) throw mismatch();
				if (grant.mode === "accounts" && channel)
					grant = await this.#fresh(channel, grant);
				const relay = this.#relay(grant);
				const unconfirmed = (why: string, service?: ServiceFacts) =>
					new PublishError(
						"revoke_uncertain",
						`Could not verify TikTok Business revocation (${why}). Check TikTok before trying again. Local credentials were retained.`,
						true,
						service ? { service } : undefined,
					);
				let r: Awaited<ReturnType<AuthRelay["post"]>>;
				try {
					r = await relay.post("tiktok-business", "revoke", {
						mode: grant.mode,
						access_token: grant.accessToken,
						sealed_revoke_token: grant.revokeToken,
						device_key: grant.deviceKey,
					});
				} catch (e) {
					if (
						e instanceof PublishError &&
						(e.code === "rate_limited" || e.code === "login_failed")
					)
						throw e;
					throw e instanceof PublishError
						? unconfirmed(e.message, e.failure?.service)
						: unconfirmed(networkWord(e));
				}
				const facts = relayFacts(r);
				if (!r.ok && r.status !== 408)
					throw new PublishError(
						"revoke_failed",
						`TikTok Business refused the revocation (${factsText(facts)}). Local credentials were retained.`,
						false,
						{ why: "refused", service: facts },
					);
				if (!r.ok || r.body.ok !== true)
					throw unconfirmed(factsText(facts), facts);
				if (!isDeepStrictEqual(this.#load(channel), grant))
					throw unconfirmed("the stored grant changed meanwhile");
			}
			try {
				this.ctx.vault.delete(this.#key(channel));
			} catch (error) {
				const why = networkWord(error);
				if (localOnly)
					throw new PublishError(
						"vault_unavailable",
						`Unlock the keychain and remove this local grant again (${why}).`,
					);
				// The service already confirmed revocation. Never suggest replaying it.
				throw new PublishError(
					"revoked_local_cleanup_failed",
					`TikTok Business revoked this grant. Unlock the keychain and remove the local credentials only (${why}).`,
				);
			}
			this.#cache.set(this.#key(channel), false);
			return { disconnected: true as const, revoked: !localOnly };
		});
	}
}
