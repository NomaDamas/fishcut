// Worker-side HTTP primitives shared by the login providers. No upstream messages or response bodies are logged.
export interface Deps {
	readonly fetch: (
		input: string | URL | Request,
		init?: RequestInit,
	) => Promise<Response>;
	readonly now: () => number;
}

export class RelayError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

/** The refusal of a request that is not shaped like one of the relay's. */
export const badParams = (message: string) =>
	new RelayError(400, "bad_params", message);

export function withParams(to: string, params: Record<string, string>): URL {
	const url = new URL(to);
	for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
	return url;
}

/** One call to a service; its words never leave (only whether it said yes, and a code the app can act on). */
export async function call(
	deps: Deps,
	url: string,
	init: RequestInit,
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
	const silent = new RelayError(
		502,
		"service_unreachable",
		"the service did not answer",
	);
	let r: Response;
	try {
		// "manual", not "error": the Workers runtime does not take "error"; a redirect is treated as no answer below
		r = await deps.fetch(url, { ...init, redirect: "manual" });
	} catch {
		// the cause stays out: the Worker writes no service address or error text anywhere
		throw silent;
	}
	if (r.status >= 300 && r.status < 400) throw silent;
	let b: Record<string, unknown> = {};
	try {
		const v = await r.json();
		if (v && typeof v === "object") b = v as Record<string, unknown>;
	} catch {
		// not JSON: the caller reads the status, and a missing field is its own refusal
	}
	return { ok: r.ok, status: r.status, body: b };
}
