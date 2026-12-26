// Accounts and Discovery have separate grants. Only the starting CLI gets an
// address. The browser and every subsequent poll see a limited projection.
import type { Json } from "@fishcut/core/kernel";
import type {
	Publisher,
	TikTokBusinessConnection,
} from "@fishcut/core/publishing";
import { apiError, badParams } from "../errors.ts";

type Body = { readonly [key: string]: Json };

function connectionView(c: TikTokBusinessConnection): Body {
	return {
		id: c.id,
		mode: c.mode,
		status: c.status,
		...(c.channel_id ? { channel_id: c.channel_id } : {}),
		...(c.status === "choose"
			? { advertiser_ids: c.advertiser_ids ?? [] }
			: {}),
		...(c.status === "connected" && c.advertiser_id
			? { advertiser_id: c.advertiser_id }
			: {}),
		...(c.status === "failed" && c.error
			? { error: { code: c.error.code, message: c.error.message } }
			: {}),
	};
}

function validateFields(input: Body, ...allowed: string[]) {
	if (Object.keys(input).some((k) => !allowed.includes(k)))
		throw badParams("Unexpected TikTok Business parameter");
}

export async function tikTokBusinessRoute(
	method: string,
	path: readonly string[],
	body: () => Promise<Body>,
	publisher: Publisher,
	local: boolean,
	openBrowser: (url: string) => Promise<true | string>,
): Promise<Json | undefined> {
	const [resource, id, action] = path;
	if (method === "GET" && path.length === 0) {
		const { available, accounts, discovery } = publisher.tiktokBusinessStatus();
		return {
			ok: true,
			available,
			accounts: accounts.map(({ channel_id, connected }) => ({
				channel_id,
				connected,
			})),
			discovery: {
				connected: discovery.connected,
				...(discovery.advertiser_id
					? { advertiser_id: discovery.advertiser_id }
					: {}),
			},
		};
	}
	if (resource === "connections" && id) {
		if (method === "GET" && path.length === 2) {
			const current = publisher.tiktokBusinessConnection(id);
			if (!current)
				throw apiError(
					404,
					"no_connection",
					"No such TikTok Business connection. A daemon restart ends a pending connection.",
				);
			return { ok: true, connection: connectionView(current) };
		}
		if (method === "POST" && path.length === 3 && action === "choose") {
			const b = await body();
			validateFields(b, "advertiser_id");
			if (typeof b.advertiser_id !== "string" || !b.advertiser_id.trim())
				throw badParams(
					"Choose an advertiser_id from this TikTok Business connection",
				);
			const chosen = await publisher.chooseTikTokAdvertiser(
				id,
				b.advertiser_id,
			);
			return { ok: true, connection: connectionView(chosen) };
		}
	}
	if (
		method !== "POST" ||
		path.length !== 1 ||
		(resource !== "connect" && resource !== "disconnect")
	)
		return undefined;
	if (resource === "disconnect" && !local)
		throw apiError(
			403,
			"socket_only",
			"Disconnect TikTok Business from the local CLI",
		);
	const b = await body();
	const { mode, channel, local_only } = b;
	validateFields(
		b,
		"mode",
		...(mode === "accounts" ? ["channel"] : []),
		...(resource === "disconnect" ? ["local_only"] : []),
	);
	if (mode !== "accounts" && mode !== "discovery")
		throw badParams("TikTok Business mode must be accounts or discovery");
	const ref = typeof channel === "string" ? channel : undefined;
	if (mode === "accounts" && !ref?.trim())
		throw badParams("Accounts needs a TikTok channel id or name");
	if (resource === "disconnect") {
		if (local_only !== undefined && typeof local_only !== "boolean")
			throw badParams("local_only must be true or false");
		const { disconnected, revoked } = await publisher.disconnectTikTokBusiness(
			mode,
			ref,
			{ localOnly: local_only === true },
		);
		return { ok: true, disconnected, revoked };
	}
	const started = await publisher.startTikTokBusiness(mode, ref);
	if (local)
		return {
			ok: true,
			connection: {
				...connectionView(started),
				authorizeUrl: started.authorizeUrl,
			},
		};
	if ((await openBrowser(started.authorizeUrl)) !== true) {
		publisher.cancelTikTokBusiness(started.id);
		throw apiError(
			502,
			"open_failed",
			"The browser could not open TikTok Business sign-in. Start the connection in a terminal instead.",
			{
				next: [
					"publish",
					"tiktok-business",
					"connect",
					mode,
					...(ref ? [ref] : []),
				],
			},
		);
	}
	return { ok: true, opened: true, connection: connectionView(started) };
}
