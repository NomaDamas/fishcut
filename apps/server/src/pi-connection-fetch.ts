// The requests the daemon makes for a model connection itself: to a server the person added, for its models
// (pi-server-models.ts), and to OpenAI, to end a removed sign-in (pi-sign-out.ts). Pi makes all the others.
import { FAKE_ONLY_ENV, isLocalAddress } from "@fishcut/core/providers";

export type ConnectionFetch = (
	url: string,
	init?: RequestInit,
) => Promise<Response>;

/** Under FISHCUT_API_FAKE_ONLY=1 (tests) only this computer is called. */
export const connectionFetch: ConnectionFetch = async (url, init) => {
	if (process.env[FAKE_ONLY_ENV] === "1" && !isLocalAddress(url))
		throw new Error("a test may call this computer only");
	return fetch(url, init);
};
