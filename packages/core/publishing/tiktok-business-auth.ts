// One-time browser connections to TikTok API for Business. The ordinary TikTok
// connection still owns publishing and the set of videos eligible for analytics.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { truthy } from "../kernel/index.ts";
import { type StoredFailure, storedFailure } from "./failure.ts";
import { networkWord } from "./http.ts";
import { listenOnce } from "./loopback.ts";
import { AuthRelay, RELAY_LOOPBACK_PATH, relayUrl } from "./relay.ts";
import { verifyTikTokBusinessAccount } from "./tiktok-business.ts";
import {
	BusinessGrants,
	type PendingDiscovery,
	parseGrant,
	type TikTokBusinessContext,
	type TikTokBusinessMode,
} from "./tiktok-business-grants.ts";
import { type Channel, PublishError } from "./types.ts";

export type { TikTokBusinessMode } from "./tiktok-business-grants.ts";

export type TikTokBusinessConnection = {
	id: string;
	mode: TikTokBusinessMode;
	channel_id?: string;
	authorizeUrl: string;
	status: "waiting" | "choose" | "connected" | "failed";
	advertiser_ids?: string[];
	advertiser_id?: string;
	error?: StoredFailure;
};
export type TikTokBusinessStatus = {
	available: boolean;
	accounts: { channel_id: string; connected: boolean }[];
	discovery: { connected: boolean; advertiser_id?: string };
};

type Pending = {
	view: TikTokBusinessConnection;
	close?: () => void;
	expires: number;
	timer?: ReturnType<typeof setTimeout>;
	discovery?: PendingDiscovery;
};
type Identity = { username: string } | { videoIds: readonly string[] };
const TTL = 5 * 60_000;
const relayFailures = new Map([
	[
		"no_advertiser",
		"TikTok did not return an authorized advertiser. Discovery requires access to an existing ad account. Your publishing connection is unchanged.",
	],
	[
		"scope_missing",
		"TikTok did not grant all required Business permissions. Check the requested access before reconnecting.",
	],
	[
		"business_request_rejected",
		"TikTok rejected the Business token request. The app operator should check the Business app configuration.",
	],
	[
		"rate_limited",
		"TikTok limited requests. Wait before starting another connection.",
	],
	[
		"not_configured",
		"The operator has not configured TikTok Business sign-in.",
	],
	["paused", "TikTok Business sign-in is temporarily paused."],
]);
const sentence = (code: string) =>
	relayFailures.get(code) ??
	(code === "identity_mismatch"
		? "The Business profile did not match the selected TikTok channel."
		: code === "login_timeout"
			? "TikTok Business did not return in time. If TikTok displayed a client_key error, ask the operator to check the Business app."
			: "TikTok Business did not connect. Check the selected account and permissions.");
/** Our sentence for the code, then what came: the words of a PublishError are safe, of any other error only its kind. */
const failed = (code: string, cause?: unknown): StoredFailure => {
	const e =
		cause instanceof PublishError
			? cause
			: new PublishError(
					code,
					cause === undefined ? "" : networkWord(cause),
					false,
					{ why: "local" },
				);
	return {
		...storedFailure(e, "sign_in"),
		code,
		// a refusal of `relayFailures` already is the sentence
		message: `${sentence(code)}${e.message && e.message !== sentence(code) ? ` (${e.message})` : ""}`,
	};
};

export class TikTokBusinessAuth {
	readonly grants: BusinessGrants;
	readonly #pending = new Map<string, Pending>();
	constructor(
		private readonly ctx: TikTokBusinessContext,
		private readonly identity: (channel: Channel) => Promise<Identity>,
	) {
		this.grants = new BusinessGrants(ctx);
	}
	#target(mode: TikTokBusinessMode, ref?: string) {
		if (mode === "accounts") return this.grants.channel(ref);
		if (mode !== "discovery" || ref !== undefined)
			throw new PublishError(
				"bad_params",
				"Use accounts with a TikTok channel, or discovery without a channel.",
			);
		return undefined;
	}
	status(): TikTokBusinessStatus {
		return {
			available: !!relayUrl(this.ctx.env),
			accounts: this.ctx.store
				.state()
				.channels.filter((c) => c.platform === "tiktok")
				.map((c) => ({ channel_id: c.id, connected: this.grants.has(c) })),
			discovery: this.grants.discoveryStatus(),
		};
	}

	#settle(
		p: Pending,
		error?: TikTokBusinessConnection["error"],
		advertiser?: string,
	) {
		clearTimeout(p.timer);
		delete p.discovery;
		delete p.close;
		const { advertiser_ids: _ids, ...rest } = p.view;
		p.view = {
			...rest,
			authorizeUrl: "",
			status: error ? "failed" : "connected",
			...truthy({ error, advertiser_id: advertiser }),
		};
		// A polling client can still read the final result for five minutes.
		p.timer = setTimeout(() => this.#pending.delete(p.view.id), TTL);
		p.timer.unref();
	}
	#expire(p: Pending) {
		if (p.view.status !== "waiting" && p.view.status !== "choose") return;
		p.close?.();
		this.#settle(p, failed("login_timeout"));
	}
	#active(p: Pending) {
		if (this.ctx.now() >= p.expires) this.#expire(p);
		return (
			this.#pending.get(p.view.id) === p &&
			(p.view.status === "waiting" || p.view.status === "choose")
		);
	}
	#requireActive(p: Pending) {
		if (!this.#active(p))
			throw new PublishError(
				"no_connection",
				"This TikTok Business connection is no longer active.",
			);
	}
	connection(id: string) {
		const p = this.#pending.get(id);
		if (p) this.#active(p);
		return p?.view;
	}
	cancel(id: string) {
		const p = this.#pending.get(id);
		if (!p) return;
		p.close?.();
		clearTimeout(p.timer);
		delete p.discovery;
		this.#pending.delete(id);
	}
	stop() {
		for (const id of this.#pending.keys()) this.cancel(id);
	}

	async start(mode: TikTokBusinessMode, ref?: string) {
		const channel = this.#target(mode, ref);
		if (channel) this.grants.assertConnected(channel);
		const base = relayUrl(this.ctx.env);
		if (!base)
			throw new PublishError(
				"relay_unreachable",
				"The Fishcut auth relay is disabled.",
			);
		const relay = new AuthRelay(base, this.ctx);
		const id = `ttb_${randomUUID().replaceAll("-", "")}`;
		const pair = await AuthRelay.keyPair();
		const state = randomBytes(32).toString("base64url");
		const deviceKey = randomBytes(32).toString("base64url");
		const deviceKeyHash = createHash("sha256")
			.update(deviceKey)
			.digest("base64url");
		if (
			this.grants.has(channel) ||
			[...this.#pending.values()].some(
				(p) => p.view.channel_id === channel?.id && this.#active(p),
			)
		)
			throw new PublishError(
				"busy",
				"This TikTok Business connection is active. Finish or disconnect it first.",
			);
		const p: Pending = {
			view: {
				id,
				mode,
				status: "waiting",
				authorizeUrl: "",
				...(channel ? { channel_id: channel.id } : {}),
			},
			expires: this.ctx.now() + TTL,
		};
		const loop = listenOnce({
			path: RELAY_LOOPBACK_PATH,
			state,
			result: "tokens",
			relayFailures,
			ttlMs: TTL,
			onCode: async (encrypted) => {
				const answer = await AuthRelay.openTokens(
					pair.privateKey,
					encrypted,
					["tiktok-business", mode, state].join("|"),
				);
				this.#requireActive(p);
				const grant = parseGrant(
					mode,
					{ url: relay.base, deviceKey },
					answer,
					this.ctx.now(),
					channel,
				);
				if (grant.mode === "discovery") {
					delete p.close;
					p.discovery = grant;
					p.view = {
						...p.view,
						authorizeUrl: "",
						status: "choose",
						advertiser_ids: [...grant.advertiserIds],
					};
					p.expires = this.ctx.now() + TTL;
					p.timer = setTimeout(() => this.#expire(p), TTL);
					p.timer.unref();
					return;
				}
				if (!channel)
					throw new PublishError(
						"no_channel",
						"Choose a TikTok channel first.",
					);
				await this.grants.lock(channel, async () => {
					this.#requireActive(p);
					this.grants.assertConnected(channel);
					const identity = await this.identity(channel);
					this.#requireActive(p);
					await verifyTikTokBusinessAccount(this.ctx, grant, identity);
					this.#requireActive(p);
					this.grants.saveNew(grant, channel);
					this.#settle(p);
				});
			},
		});
		p.close = loop.close;
		p.view.authorizeUrl = relay.authorizeUrl("tiktok-business", {
			loopback: loop.redirectUri,
			state,
			ecdh: pair.publicKey,
			deviceKeyHash,
			mode,
		});
		this.#pending.set(id, p);
		loop.done.catch((e) => {
			if (!this.#active(p)) return;
			this.#settle(
				p,
				failed(e instanceof PublishError ? e.code : "login_failed", e),
			);
		});
		return p.view;
	}
	async choose(id: string, advertiserId: string) {
		return this.grants.lock(undefined, async () => {
			const p = this.#pending.get(id);
			if (p?.view.status !== "choose" || !p.discovery)
				throw new PublishError(
					"no_connection",
					"There is no pending advertiser selection.",
				);
			this.#requireActive(p);
			this.grants.saveNew(p.discovery, undefined, advertiserId);
			this.#settle(p, undefined, advertiserId);
			return p.view;
		});
	}
	async disconnect(
		mode: TikTokBusinessMode,
		ref?: string,
		options?: { localOnly?: boolean },
	) {
		const channel = this.#target(mode, ref);
		return this.grants.disconnect(channel, options?.localOnly === true);
	}
	/** Removing the regular channel must not orphan an Accounts credential. */
	async withoutGrant<T>(channel: Channel, work: () => Promise<T>) {
		return this.grants.lock(channel, async () => {
			if (this.grants.has(channel))
				throw new PublishError(
					"business_connected",
					"Disconnect TikTok Business Accounts for this channel first. If TikTok cannot revoke access, remove the local Business grant explicitly.",
				);
			for (const p of this.#pending.values())
				if (p.view.channel_id === channel.id) this.cancel(p.view.id);
			return work();
		});
	}
}
