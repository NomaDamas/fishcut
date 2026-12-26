// 기본 소리 묶음's worker (starter-sounds.ts is the daemon side): each pin is looked up at its source by id, fetched from
// the source's media host, hashed, and kept under `<library root>/audio/starter/<id>.<ext>` only when the bytes are the
// pinned ones and probe as sound. One pin failing does not stop the others; the daemon lists what landed.
// `fetchStarter` is one pin: the job of a frame's default sound (default-sounds-work.ts) takes only the one it needs.

import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { sha256File } from "@fishcut/core/file-hash";
import type { Json } from "@fishcut/core/kernel";
import type { StarterSound } from "@fishcut/core/library/starter-sounds";
import {
	type AudioSearch,
	CAPABILITIES,
	loadProviders,
	ProviderError,
} from "@fishcut/core/providers";
import { MediaCache } from "./media-cache.ts";
import type { InstalledStarter } from "./starter-sounds.ts";
import type { WorkerJob } from "./worker.ts";

const EXTENSIONS: { readonly [container: string]: string } = {
	wav: ".wav",
	mp3: ".mp3",
	flac: ".flac",
	ogg: ".ogg",
};

/** At most this many waits on one pin's 429 before it counts as failed. */
const RATE_LIMIT_TRIES = 3;

/**
 * A call that waits out a rate limit: the source's (Openverse lets an app without credentials make 20 calls a minute,
 * and the list is longer) and its file host's own, which the sounds after the first dozen met (#2801). On
 * `rate_limited` it waits what `Retry-After` says (a minute when it says nothing, never more than 90 s) and asks
 * again. Cancelling the job ends the wait.
 */
async function politely<T>(
	call: () => Promise<T>,
	ctx: Parameters<WorkerJob["run"]>[1],
): Promise<T> {
	for (let n = 1; ; n++) {
		try {
			return await call();
		} catch (error) {
			if (
				!(error instanceof ProviderError) ||
				error.code !== "rate_limited" ||
				n >= RATE_LIMIT_TRIES
			)
				throw error;
			const seconds = Math.min(90, Number(error.retryAfter ?? 60) || 60);
			ctx.notice(`rate limited: waiting ${seconds} s`);
			await new Promise<void>((done, fail) => {
				const timer = setTimeout(done, seconds * 1000);
				ctx.signal.addEventListener(
					"abort",
					() => {
						clearTimeout(timer);
						fail(ctx.signal.reason);
					},
					{ once: true },
				);
			});
		}
	}
}

/** One pin into the library root, kept only when its bytes are the pinned ones and probe as sound; throws otherwise. */
export async function fetchStarter(
	pin: StarterSound,
	root: string,
	ctx: Parameters<WorkerJob["run"]>[1],
	set = loadProviders(),
): Promise<InstalledStarter> {
	const dir = join(root, "audio", "starter");
	mkdirSync(dir, { recursive: true });
	const work = mkdtempSync(join(dir, ".fetch-"));
	const raw = join(work, "audio.bin");
	try {
		const provider = set.registry.require<AudioSearch>(
			pin.source,
			CAPABILITIES.audioSearch,
		);
		const item = await politely(
			() => provider.lookup(pin.source_id, { signal: ctx.signal }),
			ctx,
		);
		if (!item) throw new Error("not_found: the source has no such item");
		if (item.via !== pin.via || item.license.id !== pin.license_id)
			throw new Error(
				`changed: the source now says ${item.via ?? "?"} ${item.license.id}, the pin ${pin.via} ${pin.license_id}`,
			);
		const fetched = await politely(
			() => provider.fetch(item, raw, { workDir: work, signal: ctx.signal }),
			ctx,
		);
		const sha256 = (await sha256File(raw)).sha256;
		if (sha256 !== pin.sha256)
			throw new Error(
				`sha256_mismatch: the file is ${sha256}, the pin says ${pin.sha256}`,
			);
		const checked = await new MediaCache(
			join(ctx.dataDir, "cache", "media"),
		).get(raw);
		const m = checked.metadata;
		const ext = EXTENSIONS[m.container];
		if (!m.has_audio || m.has_video || !m.duration_us || !ext)
			throw new Error("bad_result: not a WAV, MP3, FLAC or Ogg sound");
		const name = `${pin.id}${ext}`;
		renameSync(raw, join(dir, name));
		return {
			id: pin.id,
			path: `audio/starter/${name}`,
			sha256,
			duration_us: m.duration_us,
			record: fetched.record,
		};
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

export const starterInstallWorker: WorkerJob = {
	type: "library.install_starter",
	async run(params, ctx) {
		const pins = params.pins as unknown as StarterSound[];
		const root = String(params.library_root);
		const set = loadProviders();
		const installed: InstalledStarter[] = [];
		const failed: { id: string; error: string }[] = [];
		for (const [i, pin] of pins.entries()) {
			ctx.signal.throwIfAborted();
			ctx.progress(i / Math.max(1, pins.length), pin.title);
			try {
				installed.push(await fetchStarter(pin, root, ctx, set));
			} catch (error) {
				if (ctx.signal.aborted) throw error;
				const message =
					error instanceof ProviderError
						? `${error.code}: ${error.message}`
						: error instanceof Error
							? error.message
							: String(error);
				failed.push({ id: pin.id, error: message });
				ctx.notice(`${pin.id}: ${message}`);
			}
		}
		ctx.progress(1, "sounds ready");
		return { installed, failed } as unknown as Json;
	},
};
