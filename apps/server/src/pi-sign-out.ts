// Ends a removed ChatGPT sign-in at OpenAI too (#2590), so that a copy of the token is worth nothing. Best effort: the
// connection is already gone from this computer, and nothing here can bring it back or keep the person waiting long.
import type { ConnectionFetch } from "./pi-connection-fetch.ts";

const HOST = "auth.openai.com";
/** For both requests together. */
const TOTAL_MS = 5_000;

export interface OpenAISession {
	refresh: string;
	clientId: string;
}

/** The session of a stored `openai` credential, or undefined when it is not a ChatGPT sign-in. */
export function openAISession(credential: unknown): OpenAISession | undefined {
	const { type, refresh, clientId } = (credential ?? {}) as Record<
		string,
		unknown
	>;
	if (type !== "oauth") return;
	if (typeof refresh !== "string" || !refresh) return;
	if (typeof clientId !== "string" || !clientId) return;
	return { refresh, clientId };
}

/** Asks OpenAI once to revoke the session. True only when it said yes. */
export async function revokeOpenAISession(
	session: OpenAISession,
	request: ConnectionFetch,
): Promise<boolean> {
	const signal = AbortSignal.timeout(TOTAL_MS);
	try {
		const about = await request(
			`https://${HOST}/.well-known/openid-configuration`,
			{
				headers: { accept: "application/json" },
				redirect: "manual",
				signal,
			},
		);
		if (!about.ok) return false;
		const { revocation_endpoint } = (await about.json()) as {
			revocation_endpoint?: unknown;
		};
		const endpoint = new URL(String(revocation_endpoint));
		// the token goes to OpenAI's sign-in host only, whatever the document says
		if (endpoint.protocol !== "https:" || endpoint.host !== HOST) return false;
		const answer = await request(endpoint.href, {
			method: "POST",
			body: new URLSearchParams({
				token: session.refresh,
				token_type_hint: "refresh_token",
				client_id: session.clientId,
			}),
			redirect: "manual",
			signal,
		});
		return answer.ok;
	} catch {
		return false;
	}
}
