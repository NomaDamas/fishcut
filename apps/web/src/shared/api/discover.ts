import { errorSentence } from "@/shared/lib";

/** What the daemon says when it refuses a request of `/api/discover`. */
export interface DiscoverRefusal {
	code?: unknown;
	message?: string;
	details?: { retry_after_s?: number };
}

/** A refused request: the sentence the page shows, and the status that tells "there is none" (404) from a failure. */
export class DiscoverError extends Error {
	readonly status: number;
	constructor(message: string, status: number, options?: ErrorOptions) {
		super(message, options);
		this.status = status;
	}
}

/**
 * One request to the daemon's `/api/discover` routes: a read, or a POST when there is a `body`. A refusal throws the
 * sentence the page shows, with the daemon's code as its `cause`: the caller's own `worded`, else the shared table's for
 * its code, else the daemon's.
 */
export async function discover<T>(
	path: string,
	body: unknown,
	worded: (refusal: DiscoverRefusal) => string | undefined,
): Promise<T> {
	const response = await fetch(`/api/discover/${path}`, {
		credentials: "same-origin",
		cache: "no-store",
		...(body === undefined
			? {}
			: {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				}),
	});
	const data = await response.json();
	if (!response.ok || data.ok === false) {
		const refusal: DiscoverRefusal = data.error ?? {};
		const { code } = refusal;
		throw new DiscoverError(
			worded(refusal) ??
				(typeof code === "string" ? errorSentence(code) : undefined) ??
				refusal.message ??
				`요청 실패 (${response.status})`,
			response.status,
			{ cause: code },
		);
	}
	return data;
}

/**
 * A request that got no answer of the daemon's: `fetch` itself threw, or what came back was not its JSON (a proxy's page
 * while the daemon restarts).
 */
export const unreachable = (error: unknown): boolean =>
	error instanceof TypeError || error instanceof SyntaxError;

/** GET /api/discover/providers (apps/server/src/reference-discovery.ts `DiscoveryProviderState`). */
export interface ProviderState {
	id: string;
	name: string;
	available: boolean;
	state: "ready" | "key_missing" | "unavailable" | "cooldown";
	key_name: string | null;
	retry_at: string | null;
}
