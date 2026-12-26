// The Cloudflare Worker entry: every request goes to `handle` (relay.ts). No logging here or there: a code or token must
// never reach a log (Workers Logs and `wrangler tail` would keep it).
import { type Env, handle } from "@fishcut/auth-relay-handler";

export default {
	fetch(request: Request, env: Env): Promise<Response> {
		return handle(request, env);
	},
};
