// Authorization for reading TikTok Business data is separate from posting.
// Only the first socket response carries the address needed to start consent.
import type {
	TikTokBusinessConnection,
	TikTokBusinessStatus,
} from "@fishcut/core/publishing";
import { type DaemonClient, failure } from "./client.ts";
import type { PublishOptions } from "./publish.ts";
import type { Output } from "./review.ts";

const root = "/api/publishing/tiktok-business";
const command = ["publish", "tiktok-business"];
type Connection = Omit<TikTokBusinessConnection, "authorizeUrl">;

function invalid(): never {
	throw failure(
		"usage",
		"publish tiktok-business status | connect accounts <channel> | connect discovery | connection <id> | choose <id> <advertiser-id> | disconnect accounts <channel> | disconnect discovery",
		{ next: [...command, "status"] },
	);
}

function progress(c: Connection): Output {
	const value = { ok: true, connection: c };
	switch (c.status) {
		case "failed":
			throw failure(
				c.error?.code ?? "login_failed",
				c.error?.message ?? "TikTok Business sign-in failed",
				{ next: [...command, "status"] },
			);
		case "connected":
			return {
				value,
				human:
					c.mode === "accounts"
						? `TikTok Business Accounts connected for ${c.channel_id}`
						: `TikTok Business Discovery connected for advertiser ${c.advertiser_id}`,
			};
		case "choose":
			return {
				value,
				human: [
					"Choose one authorized advertiser for read-only Discovery:",
					...(c.advertiser_ids ?? []).map(
						(id) => `  publish tiktok-business choose ${c.id} ${id}`,
					),
				].join("\n"),
			};
		case "waiting":
			return {
				value,
				human: `Waiting for TikTok Business consent. Check with publish tiktok-business connection ${c.id} --wait`,
			};
		default:
			throw failure(
				"bad_answer",
				"The daemon did not return a TikTok Business connection status",
			);
	}
}

export async function runTikTokBusiness(
	args: readonly string[],
	options: PublishOptions,
	client: Pick<DaemonClient, "requestOk">,
): Promise<Output> {
	const [action = "status", target, choice] = args;
	if (
		options.file ||
		options.approve ||
		options.redirect ||
		options.name ||
		options.dryRun ||
		options.from ||
		(options.wait && action !== "connect" && action !== "connection") ||
		(options.params &&
			(action !== "disconnect" ||
				Object.keys(options.params).length !== 1 ||
				options.params.local_only !== true))
	)
		invalid();
	const connection = (id: string) =>
		`${root}/connections/${encodeURIComponent(id)}`;
	const poll = async (id: string) =>
		(await client.requestOk("GET", connection(id))).connection as Connection;
	if (action === "status" && args.length <= 1) {
		const value = await client.requestOk("GET", root);
		const { available, accounts, discovery } =
			value as unknown as TikTokBusinessStatus;
		return {
			value,
			human: [
				`TikTok Business sign-in: ${available ? "available" : "unavailable"}`,
				...(accounts.length
					? accounts.map(
							(c) =>
								`Accounts ${c.channel_id}: ${c.connected ? "connected" : "not connected"}`,
						)
					: ["Accounts: connect a TikTok channel first"]),
				`Discovery: ${discovery.connected ? `connected (advertiser ${discovery.advertiser_id})` : "not connected"}`,
			].join("\n"),
		};
	}
	if (action === "choose" && target && choice && args.length === 3) {
		const a = await client.requestOk("POST", `${connection(target)}/choose`, {
			advertiser_id: choice,
		});
		return progress(a.connection as Connection);
	}
	let current: Connection;
	if (action === "connection" && target && args.length === 2) {
		current = await poll(target);
	} else if (
		(action === "connect" || action === "disconnect") &&
		((target === "accounts" && choice?.trim() && args.length === 3) ||
			(target === "discovery" && args.length === 2))
	) {
		const request = {
			mode: target,
			...(target === "accounts" ? { channel: choice } : {}),
		};
		if (action === "disconnect") {
			const value = await client.requestOk("POST", `${root}/disconnect`, {
				...request,
				...options.params,
			});
			return {
				value,
				human: value.revoked
					? "TikTok Business authorization revoked and removed here"
					: "Removed here only. Revoke access separately on TikTok.",
			};
		}
		const value = await client.requestOk("POST", `${root}/connect`, request);
		const started = value.connection as TikTokBusinessConnection;
		const how = `connection ${started.id}\nOpen this address in a browser to review TikTok Business access: ${started.authorizeUrl}`;
		if (!options.wait)
			return {
				value,
				human: `${how}\nthen: publish tiktok-business connection ${started.id} --wait`,
			};
		options.notice(how);
		current = await poll(started.id);
	} else invalid();
	if (options.wait) {
		// The one-time callback expires in five minutes. Allow the daemon time to report the result.
		for (let i = 0; i < 400 && current.status === "waiting"; i++) {
			await Bun.sleep(1_000);
			current = await poll(current.id);
		}
		if (current.status === "waiting")
			throw failure(
				"login_timeout",
				"TikTok Business sign-in did not finish in time",
				{ next: [...command, "connection", current.id] },
			);
	}
	return progress(current);
}
