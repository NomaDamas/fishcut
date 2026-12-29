import { daemon, type PosterAnswer } from "@/shared/api";

/** A rendered project poster kept for the lifetime of the start window. */
export type CachedPoster =
	| { readonly state: "ready"; readonly src: string }
	| { readonly state: "none" }
	| { readonly state: "pending" };

interface Entry {
	value?: Exclude<CachedPoster, { state: "pending" }>;
	promise?: Promise<CachedPoster>;
	controller?: AbortController;
	users: number;
	used: number;
}

export interface PosterRequest {
	promise: Promise<CachedPoster>;
	release(): void;
}

/** Keep enough pictures for a long library without retaining every revision forever. */
const MAX_ENTRIES = 64;
const MAX_TRIES = 120;
const cache = new Map<string, Entry>();
let clock = 0;

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
	new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
			return;
		}
		const timer = setTimeout(done, ms);
		const abort = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
			reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
		};
		function done() {
			signal.removeEventListener("abort", abort);
			resolve();
		}
		signal.addEventListener("abort", abort, { once: true });
	});

async function fetchPoster(
	url: string,
	signal: AbortSignal,
): Promise<CachedPoster> {
	for (let tries = 0; tries < MAX_TRIES; tries += 1) {
		const answer: PosterAnswer = await daemon.poster(url, signal);
		if (answer.state === "ready")
			return { state: "ready", src: URL.createObjectURL(answer.blob) };
		if (answer.state === "none") return answer;
		await wait(answer.retryMs, signal);
	}
	return { state: "pending" };
}

function trim(): void {
	while (cache.size > MAX_ENTRIES) {
		const evictable = [...cache.entries()]
			.filter(([, entry]) => entry.promise === undefined)
			.sort(([, a], [, b]) => a.used - b.used)[0];
		if (!evictable) return;
		const [url, entry] = evictable;
		if (entry.value?.state === "ready") URL.revokeObjectURL(entry.value.src);
		cache.delete(url);
	}
}

/**
 * Load one poster for all cards that show the same project.
 *
 * The URL contains the daemon instance and document revision, so a ready value
 * can safely be reused until the project changes. A pending response is never
 * cached as a picture, but its polling promise is shared by all subscribers.
 */
export function requestPoster(url: string): PosterRequest {
	const existing = cache.get(url);
	if (existing) {
		existing.used = ++clock;
		if (existing.value)
			return { promise: Promise.resolve(existing.value), release() {} };
		if (existing.promise) {
			existing.users += 1;
			let released = false;
			return {
				promise: existing.promise,
				release() {
					if (released) return;
					released = true;
					existing.users -= 1;
					if (existing.users === 0) {
						existing.controller?.abort();
						if (cache.get(url) === existing) cache.delete(url);
					}
				},
			};
		}
	}

	const entry: Entry = existing ?? { used: ++clock, users: 0 };
	const controller = new AbortController();
	entry.controller = controller;
	entry.users = 1;
	const promise = fetchPoster(url, controller.signal)
		.then((value) => {
			entry.used = ++clock;
			if (value.state !== "pending") entry.value = value;
			else if (cache.get(url) === entry) cache.delete(url);
			return value;
		})
		.catch((error) => {
			if (cache.get(url) === entry) cache.delete(url);
			throw error;
		});
	entry.promise = promise;
	cache.set(url, entry);
	const cleanup = () => {
		if (entry.promise === promise) entry.promise = undefined;
		entry.controller = undefined;
		trim();
	};
	void promise.then(cleanup, cleanup);
	let released = false;
	return {
		promise,
		release() {
			if (released) return;
			released = true;
			entry.users -= 1;
			if (entry.users === 0 && entry.promise) {
				controller.abort();
				if (cache.get(url) === entry) cache.delete(url);
			}
		},
	};
}

/** The answer already in for this address, so a card that comes back draws it at once. */
export const knownPoster = (url: string) => cache.get(url)?.value;

export function loadPoster(url: string): Promise<CachedPoster> {
	return requestPoster(url).promise;
}

/** Test-only reset and a safe place for future workspace-level cache invalidation. */
export function clearPosterCache(): void {
	for (const entry of cache.values()) {
		entry.controller?.abort();
		if (entry.value?.state === "ready") URL.revokeObjectURL(entry.value.src);
	}
	cache.clear();
}
