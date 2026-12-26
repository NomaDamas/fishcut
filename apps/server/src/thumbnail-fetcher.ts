// The daemon's one queue of card pictures for TikTok and Instagram (glossary 후보 썸네일, #2229). A card that has no
// picture is asked for here; the daemon asks yt-dlp for the picture's address (nothing else: no video, no cookies, no
// login), fetches that one picture from the platform's own picture host and hands the bytes to the job, which keeps
// them as a file (a candidate's `thumbnail_file`, or a file in a dataset's folder). The address is never kept.
//
// How it is polite and how it stops:
//   - one run at a time per platform, and a gap after each (`gapMs`), so a screen of cards is a trickle of requests;
//   - a link that failed is not asked again for a day (`failureMs`), in memory: a restart asks once more;
//   - a platform that refuses us is left alone for an hour (`pauseMs`), for every card, and the screen says so in one
//     line (`status()`). A picture server's own 429 or 403 does that at once. What yt-dlp says (429, a login or a check
//     wanted) is only words, and one such message can be one removed post or an empty answer: it holds that card back for
//     an hour (`pauseMs`) and the lane goes on; `pauseAfter` of them in a row on one platform, with no picture kept in
//     between, pause the platform (#2256);
//   - no yt-dlp (not on PATH) turns all of this off, quietly: cards stay "미리보기 없음". Under `FISHCUT_API_FAKE_ONLY=1`
//     the yt-dlp on PATH is never run, only a stand-in a test names (`options.program`), and the default fetch refuses.

import {
	DISCOVERY_THUMBNAIL_MAX_BYTES,
	type DiscoveryThumbnailExtension,
	normalizeDiscoveryUrl,
	sniffDiscoveryThumbnail,
} from "@fishcut/core/discovery";
import {
	checkedThumbnailAddress,
	classifyImageStatus,
	classifyToolFailure,
	THUMBNAIL_PLATFORMS,
	type ThumbnailFailure,
	type ThumbnailPause,
	type ThumbnailPlatform,
	thumbnailArgs,
	thumbnailFromOutput,
} from "@fishcut/core/discovery/thumbnail-fetch";
import { withCause } from "@fishcut/core/protocol/failure";
import {
	FAKE_ONLY_ENV,
	onPath,
	safeExternalTail,
} from "@fishcut/core/providers";
import { safeDiagnostic } from "./errors.ts";

export interface ThumbnailFetchOptions {
	/** The yt-dlp to run. A test names a stand-in script; the default is `yt-dlp` on PATH (and never under FAKE_ONLY). */
	readonly program?: string;
	/** Fetches the picture. Default: the platform's `fetch` (refused under FAKE_ONLY). A test gives a stand-in. */
	readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
	readonly env?: NodeJS.ProcessEnv;
	/** Wait after one run before the next of the same platform (default 2 s). */
	readonly gapMs?: number;
	/** How long a platform that refused us is left alone (default 1 h). */
	readonly pauseMs?: number;
	/**
	 * How many refusals judged from yt-dlp's words, in a row on one platform with no picture kept in between, pause that
	 * platform (default 3). A card that is refused that way is held back for `pauseMs` meanwhile (#2256).
	 */
	readonly pauseAfter?: number;
	/** How long a link that failed is not asked again (default 24 h). */
	readonly failureMs?: number;
	/** yt-dlp is stopped after this long (default 60 s). */
	readonly runMs?: number;
	/** A picture fetch is stopped after this long (default 20 s). */
	readonly imageMs?: number;
	/** The most jobs waiting for one platform (default 200); more are refused as `queue_full`. */
	readonly maxQueue?: number;
	readonly now?: () => number;
}

/** What `request` says at once: queued, or why it was not. */
export type ThumbnailRequest =
	| { state: "queued"; done: Promise<ThumbnailOutcome> }
	| { state: "unavailable" }
	| { state: "paused"; reason: ThumbnailPause; until: string }
	| { state: "failed"; reason: ThumbnailFailure["reason"]; until: string }
	| { state: "queue_full" };

/** What a queued job came to. */
export type ThumbnailOutcome =
	| { state: "stored" }
	| { state: "failed"; reason: ThumbnailFailure["reason"] }
	| { state: "paused"; reason: ThumbnailPause }
	| { state: "unavailable" };

export interface ThumbnailJob {
	/** One card: a candidate or a dataset row. Asking twice while it waits or runs is one job. */
	readonly key: string;
	readonly platform: ThumbnailPlatform;
	/**
	 * The link yt-dlp is given: already normalized by the caller (`normalizeDiscoveryUrl`). The queue checks it again
	 * (`isPlatformLink`) and gives yt-dlp no other link. Absent: only `address` is tried.
	 */
	readonly link?: string;
	/**
	 * A picture address that is already known (the service's own API gave it in a sync, #2197), checked by
	 * `checkedThumbnailAddress`. It is fetched first and without yt-dlp. It is signed and expires, so a refusal of it
	 * says nothing about the platform: the job goes on with `link`.
	 */
	readonly address?: URL;
	/**
	 * Keeps the picture (the bytes were sniffed as `extension`). Returns false when the card no longer wants one (it was
	 * removed, or a picture arrived another way meanwhile). Runs in the same turn as the answer, so nothing can sweep
	 * the file in between. A throw is a `store_failed`.
	 */
	readonly store: (
		bytes: Uint8Array,
		extension: DiscoveryThumbnailExtension,
	) => boolean;
}

/** How long a request that asked to wait waits for its cards (the rest are answered `queued`). */
const WAIT_MS = 120_000;

/** One card's answer to a request for its picture. `stored` also says a picture was there already. */
export interface ThumbnailItem {
	id: string;
	state:
		| "stored"
		| "queued"
		| "failed"
		| "paused"
		| "skipped"
		| "unavailable"
		| "queue_full"
		| "not_found";
	/** A code (`THUMBNAIL_REASONS`), never what a tool or a server said. */
	reason?: string;
	/** For `failed` and `paused`: until when this card (or its platform) is not asked again. */
	until?: string;
	/** For a dataset row that has its picture: the same-origin address of the file (a candidate's comes with its `preview`). */
	picture?: string;
}

/**
 * Asks for the pictures of several cards. `ask` gives the queue's answer for one card, or the caller's own when the card
 * needs no picture. With `wait` the answer comes when each queued card is done (or after `WAIT_MS`), else at once; `stored`
 * sees a card whose picture came in that time.
 */
export async function requestCards(
	ids: readonly string[],
	wait: boolean,
	ask: (id: string) => ThumbnailRequest | Omit<ThumbnailItem, "id">,
	stored?: (item: ThumbnailItem) => void,
): Promise<ThumbnailItem[]> {
	const items: ThumbnailItem[] = [];
	const waiting: Promise<void>[] = [];
	for (const id of new Set(ids)) {
		const asked = ask(id);
		if (!("done" in asked)) {
			items.push({ id, ...asked });
			continue;
		}
		const item: ThumbnailItem = { id, state: "queued" };
		items.push(item);
		if (wait)
			waiting.push(
				asked.done.then((outcome) => {
					Object.assign(item, outcome);
					if (outcome.state === "stored") stored?.(item);
				}),
			);
	}
	if (waiting.length > 0)
		await Promise.race([
			Promise.all(waiting),
			new Promise((resolve) => setTimeout(resolve, WAIT_MS).unref?.()),
		]);
	return items;
}

/** What the screens and the CLI are told about the queue as a whole. */
export interface ThumbnailStatus {
	/** False when yt-dlp is not there: the feature is off and nothing is asked. */
	available: boolean;
	/** Jobs waiting or running. */
	pending: number;
	/** Platforms left alone for now. */
	paused: {
		platform: ThumbnailPlatform;
		reason: ThumbnailPause;
		until: string;
	}[];
}

interface Lane {
	queue: { job: ThumbnailJob; settle: (outcome: ThumbnailOutcome) => void }[];
	running: boolean;
	readyAt: number;
	timer: ReturnType<typeof setTimeout> | undefined;
	pausedUntil: number;
	pausedFor: ThumbnailPause | undefined;
	/** Refusals from yt-dlp's words since the last picture kept (or the last pause). Link failures neither add nor clear. */
	strikes: number;
}

/** What one run came to; `refusal` is set when yt-dlp's words (not a status code) were the reason it failed. */
interface Ran {
	outcome: ThumbnailOutcome;
	refusal?: ThumbnailPause;
}

const MINUTE = 60_000;

const newLane = (): Lane => ({
	queue: [],
	running: false,
	readyAt: 0,
	timer: undefined,
	pausedUntil: 0,
	pausedFor: undefined,
	strikes: 0,
});

/** Thrown inside a run to end it with a failure. */
class Stop extends Error {
	/** `why` is for the daemon's log only: the cards are told the reason's code and nothing a tool or a server said. */
	constructor(
		readonly failure: ThumbnailFailure,
		readonly why?: string,
	) {
		super(failure.reason);
	}
}

/** Ends a run with a failure that is this link's own. */
const linkStop = (
	reason: Extract<ThumbnailFailure, { kind: "item" }>["reason"],
	why?: string,
) => new Stop({ kind: "item", reason }, why);

/**
 * Whether yt-dlp may be given this link: one `normalizeDiscoveryUrl` reads as a video page of the job's platform (its
 * hosts, no user name, no port). The callers normalize it already; this is the queue's own check, so a link from
 * anywhere else (an address on the network, another service) never reaches yt-dlp's generic extractor (#2287).
 */
export function isPlatformLink(
	platform: ThumbnailPlatform,
	link: string,
): boolean {
	try {
		return normalizeDiscoveryUrl(link).platform === platform;
	} catch {
		return false;
	}
}

export class ThumbnailFetcher {
	readonly #options: ThumbnailFetchOptions;
	readonly #lanes: Record<ThumbnailPlatform, Lane>;
	/** Job key -> epoch ms before which it is not asked again, and why. */
	readonly #failed = new Map<
		string,
		{ until: number; reason: ThumbnailFailure["reason"] }
	>();
	readonly #active = new Map<string, Promise<ThumbnailOutcome>>();
	readonly #controllers = new Set<AbortController>();
	#stopped = false;

	constructor(options: ThumbnailFetchOptions = {}) {
		this.#options = options;
		this.#lanes = { tiktok: newLane(), instagram: newLane() };
	}

	#now(): number {
		return (this.#options.now ?? Date.now)();
	}

	get #fakeOnly(): boolean {
		return (this.#options.env ?? process.env)[FAKE_ONLY_ENV] === "1";
	}

	/** Why and until when a platform is left alone, or undefined when it is not. */
	#pause(platform: ThumbnailPlatform) {
		const { pausedUntil, pausedFor } = this.#lanes[platform];
		return pausedUntil > this.#now() && pausedFor
			? { reason: pausedFor, until: new Date(pausedUntil).toISOString() }
			: undefined;
	}

	/** The yt-dlp to run, or undefined when there is none (not on PATH, or FAKE_ONLY without a stand-in). */
	#program(): string | undefined {
		if (this.#options.program) return this.#options.program;
		if (this.#fakeOnly) return undefined;
		const { env } = this.#options;
		// a test that gives an environment gives its PATH too (this process's own PATH is read at start)
		return env
			? (Bun.which("yt-dlp", { PATH: env.PATH ?? "" }) ?? undefined)
			: onPath("yt-dlp");
	}

	get available(): boolean {
		return !this.#stopped && this.#program() !== undefined;
	}

	/** Whether a known picture address may be fetched (not under FAKE_ONLY without a stand-in). */
	get #mayFetch(): boolean {
		return (
			!this.#stopped && (this.#options.fetch !== undefined || !this.#fakeOnly)
		);
	}

	/** Jobs waiting or running: what a restart would cut short. */
	get busy(): number {
		return Object.values(this.#lanes).reduce(
			(n, lane) => n + lane.queue.length + (lane.running ? 1 : 0),
			0,
		);
	}

	status(): ThumbnailStatus {
		return {
			available: this.available,
			pending: this.busy,
			paused: THUMBNAIL_PLATFORMS.flatMap((platform) => {
				const pause = this.#pause(platform);
				return pause ? [{ platform, ...pause }] : [];
			}),
		};
	}

	/** Is this card already waiting or running? */
	pending(key: string): boolean {
		return this.#active.has(key);
	}

	/** Why a card would not be asked now (it failed lately, or its platform is paused), or undefined when it would be. */
	refusal(
		key: string,
		platform: ThumbnailPlatform,
	):
		| Exclude<ThumbnailRequest, { state: "queued" } | { state: "queue_full" }>
		| undefined {
		const pause = this.#pause(platform);
		if (pause) return { state: "paused", ...pause };
		const failure = this.#failed.get(key);
		if (failure && failure.until > this.#now())
			return {
				state: "failed",
				reason: failure.reason,
				until: new Date(failure.until).toISOString(),
			};
		this.#failed.delete(key);
		return undefined;
	}

	/** Puts a card in the queue of its platform. The caller has checked that the card wants a picture. */
	request(job: ThumbnailJob): ThumbnailRequest {
		if (!this.available && !(job.address && this.#mayFetch))
			return { state: "unavailable" };
		const active = this.#active.get(job.key);
		if (active) return { state: "queued", done: active };
		const refused = this.refusal(job.key, job.platform);
		if (refused) return refused;
		const lane = this.#lanes[job.platform];
		if (lane.queue.length >= (this.#options.maxQueue ?? 200))
			return { state: "queue_full" };
		const done = new Promise<ThumbnailOutcome>((settle) => {
			lane.queue.push({ job, settle });
		}).finally(() => this.#active.delete(job.key));
		this.#active.set(job.key, done);
		this.#pump(job.platform);
		return { state: "queued", done };
	}

	/** Ends everything: waiting jobs are dropped, a run in progress is stopped. Nothing is fetched afterwards. */
	stop(): void {
		this.#stopped = true;
		for (const controller of this.#controllers) controller.abort();
		for (const lane of Object.values(this.#lanes)) {
			if (lane.timer) clearTimeout(lane.timer);
			lane.timer = undefined;
			for (const waiting of lane.queue.splice(0))
				waiting.settle({ state: "unavailable" });
		}
	}

	#pump(platform: ThumbnailPlatform): void {
		const lane = this.#lanes[platform];
		if (this.#stopped || lane.running || lane.timer) return;
		const next = lane.queue[0];
		if (!next) return;
		const wait = lane.readyAt - Date.now();
		if (wait > 0) {
			lane.timer = setTimeout(() => {
				lane.timer = undefined;
				this.#pump(platform);
			}, wait);
			lane.timer.unref?.();
			return;
		}
		lane.queue.shift();
		lane.running = true;
		void this.#run(next.job)
			.then(
				(ran) => ran,
				(error): Ran => {
					this.#log(next.job, "tool_failed", safeDiagnostic(error));
					return { outcome: { state: "failed", reason: "tool_failed" } };
				},
			)
			.then((ran) => {
				const outcome = this.#after(next.job, ran);
				next.settle(outcome);
				lane.running = false;
				lane.readyAt = Date.now() + (this.#options.gapMs ?? 2000);
				this.#pump(platform);
			});
	}

	/**
	 * Remembers a failure, counts a refusal, or pauses the platform (and lets every waiting card of it go with that
	 * answer). Returns what the card is told: a refusal that is the last of its run is told `paused`, like today.
	 * Counting (#2256): a picture kept clears it; a refusal from yt-dlp's words adds one; a failure that is the link's own
	 * (no address, not a picture, a dead connection...) changes nothing, so it can neither hide a refusing platform nor
	 * make one look worse.
	 */
	#after(job: ThumbnailJob, ran: Ran): ThumbnailOutcome {
		const lane = this.#lanes[job.platform];
		let outcome = ran.outcome;
		if (outcome.state === "stored") lane.strikes = 0;
		else if (ran.refusal && outcome.state === "failed") {
			lane.strikes++;
			if (lane.strikes >= Math.max(1, this.#options.pauseAfter ?? 3))
				outcome = { state: "paused", reason: ran.refusal };
		}
		if (outcome.state === "failed" && outcome.reason !== "gone")
			this.#failed.set(job.key, {
				until:
					this.#now() +
					(ran.refusal
						? (this.#options.pauseMs ?? 60 * MINUTE)
						: (this.#options.failureMs ?? 24 * 60 * MINUTE)),
				reason: outcome.reason,
			});
		else if (outcome.state === "paused") {
			lane.pausedUntil = this.#now() + (this.#options.pauseMs ?? 60 * MINUTE);
			lane.pausedFor = outcome.reason;
			lane.strikes = 0;
			for (const waiting of lane.queue.splice(0))
				waiting.settle({ state: "paused", reason: outcome.reason });
		}
		return outcome;
	}

	async #run(job: ThumbnailJob): Promise<Ran> {
		try {
			const bytes = await this.#picture(job);
			const extension = sniffDiscoveryThumbnail(bytes);
			if (!extension) throw linkStop("not_a_picture");
			let kept: boolean;
			try {
				kept = job.store(bytes, extension);
			} catch (error) {
				throw linkStop("store_failed", safeDiagnostic(error));
			}
			return {
				outcome: kept
					? { state: "stored" }
					: { state: "failed", reason: "gone" },
			};
		} catch (error) {
			if (error instanceof Stop) {
				const f = error.failure;
				if (error.why) this.#log(job, f.reason, error.why);
				if (f.kind === "pause")
					return { outcome: { state: "paused", reason: f.reason } };
				return {
					outcome: { state: "failed", reason: f.reason },
					...(f.kind === "refusal" ? { refusal: f.reason } : {}),
				};
			}
			if (this.#stopped) return { outcome: { state: "unavailable" } };
			this.#log(job, "tool_failed", safeDiagnostic(error));
			return { outcome: { state: "failed", reason: "tool_failed" } };
		}
	}

	/** Why a picture did not come, for the daemon's log: no address, which may be signed. */
	#log(job: ThumbnailJob, reason: string, why: string): void {
		if (this.#stopped) return;
		console.error(
			`card picture ${job.platform} ${reason}: ${why.replace(/https?:\/\/\S+/gi, "<link>")}`,
		);
	}

	/** The picture's bytes: from the address the job brought, else (it expired, or there is none) from the one yt-dlp names. */
	async #picture(job: ThumbnailJob): Promise<Uint8Array> {
		if (job.address)
			try {
				return await this.#image(job.platform, job.address);
			} catch (error) {
				if (!(error instanceof Stop) || this.#stopped) throw error;
				if (!job.link || !this.#program())
					// an old address's 403 is its age, not a refusal of us: never a pause
					throw linkStop("fetch_failed", error.why);
			}
		return this.#image(job.platform, await this.#address(job));
	}

	/** Runs yt-dlp once and reads the picture's address out of what it printed. */
	async #address(job: ThumbnailJob): Promise<URL> {
		const program = this.#program();
		if (!program || !job.link) throw linkStop("tool_failed");
		if (!isPlatformLink(job.platform, job.link)) throw linkStop("bad_link");
		let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
		try {
			proc = Bun.spawn([program, ...thumbnailArgs(job.link)], {
				stdin: "ignore",
				stdout: "pipe",
				stderr: "pipe",
			});
		} catch (error) {
			throw linkStop(
				"tool_failed",
				withCause("yt-dlp could not be started", error),
			);
		}
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			proc.kill("SIGKILL");
		}, this.#options.runMs ?? MINUTE);
		const controller = new AbortController();
		this.#controllers.add(controller);
		controller.signal.addEventListener("abort", () => proc.kill("SIGKILL"), {
			once: true,
		});
		try {
			const [out, err, code] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			if (timedOut) throw linkStop("timeout");
			if (code !== 0)
				throw new Stop(
					classifyToolFailure(err),
					`yt-dlp exit ${code}: ${safeExternalTail(err) || "no output"}`,
				);
			const address = thumbnailFromOutput(job.platform, out);
			if (address) return address;
			// exit 0 but no address we may fetch: a platform that sends the picture from elsewhere is this link's failure
			throw linkStop(
				["", "NA"].includes(out.trim()) ? "no_address" : "bad_address",
			);
		} finally {
			clearTimeout(timer);
			this.#controllers.delete(controller);
		}
	}

	/** Fetches the picture: no redirect to another host, at most DISCOVERY_THUMBNAIL_MAX_BYTES counted as it arrives. */
	async #image(platform: ThumbnailPlatform, first: URL): Promise<Uint8Array> {
		if (!this.#options.fetch && this.#fakeOnly) throw linkStop("fetch_failed");
		const send =
			this.#options.fetch ??
			((url: string, init: RequestInit) => fetch(url, init));
		const controller = new AbortController();
		this.#controllers.add(controller);
		const timer = setTimeout(
			() => controller.abort(),
			this.#options.imageMs ?? 20_000,
		);
		try {
			let url = first;
			for (let hop = 0; hop < 3; hop++) {
				let res: Response;
				try {
					res = await send(url.href, {
						method: "GET",
						redirect: "manual",
						credentials: "omit",
						headers: { accept: "image/*" },
						signal: controller.signal,
					});
				} catch (error) {
					throw linkStop(
						controller.signal.aborted && !this.#stopped
							? "timeout"
							: "fetch_failed",
						withCause("the picture server did not answer", error),
					);
				}
				const drop = () => res.body?.cancel().catch(() => undefined);
				if (res.status >= 300 && res.status < 400) {
					await drop();
					const location = res.headers.get("location");
					const next = location ? URL.parse(location, url.href) : null;
					// only a move within the same host, and still an address this may fetch
					if (
						!next ||
						next.hostname.toLowerCase() !== url.hostname.toLowerCase() ||
						!checkedThumbnailAddress(platform, next.href)
					)
						throw linkStop("redirect_refused");
					url = next;
					continue;
				}
				if (!res.ok) {
					await drop();
					throw new Stop(classifyImageStatus(res.status), `HTTP ${res.status}`);
				}
				const length = Number(res.headers.get("content-length"));
				if (Number.isFinite(length) && length > DISCOVERY_THUMBNAIL_MAX_BYTES) {
					await drop();
					throw linkStop("too_large");
				}
				return await this.#read(res);
			}
			throw linkStop("redirect_refused");
		} finally {
			clearTimeout(timer);
			this.#controllers.delete(controller);
		}
	}

	/** The body, counted as it arrives (a header is not trusted), stopped past the limit. */
	async #read(res: Response): Promise<Uint8Array> {
		const reader = res.body?.getReader();
		if (!reader) throw linkStop("fetch_failed");
		const chunks: Uint8Array[] = [];
		let total = 0;
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				total += value.byteLength;
				if (total > DISCOVERY_THUMBNAIL_MAX_BYTES) {
					await reader.cancel().catch(() => undefined);
					throw linkStop("too_large");
				}
				chunks.push(value);
			}
		} catch (error) {
			if (error instanceof Stop) throw error;
			throw linkStop(
				"fetch_failed",
				withCause("the picture stopped coming", error),
			);
		}
		const bytes = new Uint8Array(total);
		let at = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, at);
			at += chunk.byteLength;
		}
		return bytes;
	}
}
