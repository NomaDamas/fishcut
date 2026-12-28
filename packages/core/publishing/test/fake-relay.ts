// The real Fishcut auth relay code (packages/auth-relay/src/relay.ts) served on 127.0.0.1 for tests, in front of the fake
// platform server: the relay's secrets are canaries the tests look for, and its service addresses are the fake's. No
// Cloudflare, no real service.
import { type Env, handle } from "../../../auth-relay/src/relay.ts";
import { CANARY } from "./fake-platform-server.ts";

export interface FakeRelay {
	readonly url: string;
	stop(): void;
}

export function startFakeRelay(platforms: string): FakeRelay {
	const env: Env = {
		META_APP_ID: "123456789",
		META_CONFIG_ID: "987654321",
		META_APP_SECRET: CANARY.relayIgSecret,
		TIKTOK_CLIENT_KEY: "tt-relay-key",
		TIKTOK_CLIENT_SECRET: CANARY.relayTtSecret,
		STATE_KEY: CANARY.relayStateKey,
		META_DIALOG_URL: `${platforms}/dialog/oauth`,
		META_GRAPH_URL: `${platforms}/graph`,
		TIKTOK_AUTHORIZE_URL: `${platforms}/authorize/`,
		TIKTOK_API_URL: platforms,
		// every test file shares one process: the relay's in-isolate fallback count would add them all up
		RATE_LIMITER: { limit: async () => ({ success: true }) },
		ACCOUNT_LIMITER: { limit: async () => ({ success: true }) },
	};
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req) => handle(req, env),
	});
	const url = `http://127.0.0.1:${server.port}`;
	env.PUBLIC_URL = url;
	return { url, stop: () => server.stop(true) };
}
