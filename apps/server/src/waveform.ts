// Waveform peaks for the timeline's sound clips (#1005), cached by the content's sha256 like the metadata cache
// (media-cache.ts). ffmpeg decodes the file's sound to mono 16 kHz floats in its own process and the peaks are
// folded from the stream as it arrives, so the daemon's loop never waits on a decode. A peak is the largest
// absolute sample of one bucket (1 / PEAKS_PER_SECOND s), stored as one byte (0..255 = 0..1 full scale). The
// same bytes in another path or project reuse the entry; requests for a file being decoded share one decode, and
// at most MAX_DECODES decodes run at a time. Entries are `<dir>/<sha256>.json`, written atomically.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "@fishcut/core/ffmpeg";
import { hashFile } from "./media-cache.ts";
import { atomicWriteFile } from "./storage.ts";

/** Peaks per second of sound: 5 ms buckets, finer than a pixel at the timeline's default zoom. */
export const PEAKS_PER_SECOND = 200;
/** Decode rate: enough to see speech and music transients, a quarter of the bytes of 48 kHz. */
const DECODE_RATE = 16_000;
/** A longer file keeps every peak up to this many (30 min); past it the buckets widen by a whole factor. */
const MAX_PEAKS = PEAKS_PER_SECOND * 60 * 30;
/** ffmpeg decodes running at once; the rest wait their turn. */
const MAX_DECODES = 2;

export interface Waveform {
	readonly sha256: string;
	/** Buckets per second of the file's own time (source time, not timeline time). */
	readonly peaks_per_second: number;
	/** Length of the decoded sound, integer microseconds. */
	readonly duration_us: number;
	/** One byte per bucket, base64: round(peak * 255), peak the largest |sample| of the bucket (0..1). */
	readonly peaks: string;
}

export type Decoder = (
	path: string,
	onSamples: (samples: Float32Array) => void,
) => Promise<void>;

/** ffmpeg: the file's first sound stream as mono float32 at DECODE_RATE, streamed to `onSamples`. */
export async function ffmpegDecode(
	path: string,
	onSamples: (samples: Float32Array) => void,
): Promise<void> {
	const proc = Bun.spawn(
		[
			FFMPEG,
			"-v",
			"error",
			"-nostdin",
			"-i",
			path,
			"-map",
			"0:a:0",
			"-ac",
			"1",
			"-ar",
			String(DECODE_RATE),
			"-f",
			"f32le",
			"-",
		],
		{ stdout: "pipe", stderr: "pipe", stdin: "ignore" },
	);
	const errText = new Response(proc.stderr).text();
	// chunks need not end on a sample boundary: carry the odd bytes into the next one
	let carry = new Uint8Array(0);
	for await (const chunk of proc.stdout) {
		const bytes = carry.length
			? new Uint8Array(carry.length + chunk.length)
			: chunk;
		if (carry.length) {
			bytes.set(carry);
			bytes.set(chunk, carry.length);
		}
		const whole = bytes.length - (bytes.length % 4);
		if (whole > 0)
			onSamples(new Float32Array(bytes.slice(0, whole).buffer, 0, whole / 4));
		carry = bytes.slice(whole);
	}
	const code = await proc.exited;
	// a video whose document did not record `has_audio: false` but has no sound stream: no samples, no error
	if (code !== 0 && /matches no streams/.test(await errText)) return;
	if (code !== 0)
		throw new Error(
			`ffmpeg could not decode the sound (${code}): ${(await errText).trim().slice(0, 200)}`,
		);
}

/** Folds a stream of samples at DECODE_RATE into peaks at PEAKS_PER_SECOND. */
export class PeakFolder {
	readonly #perBucket = DECODE_RATE / PEAKS_PER_SECOND;
	#peaks: number[] = [];
	#current = 0;
	#inBucket = 0;
	#samples = 0;

	push(samples: Float32Array): void {
		for (const s of samples) {
			const a = s < 0 ? -s : s;
			if (a > this.#current) this.#current = a;
			if (++this.#inBucket === this.#perBucket) {
				this.#peaks.push(this.#current);
				this.#current = 0;
				this.#inBucket = 0;
			}
		}
		this.#samples += samples.length;
	}

	finish(sha256: string): Waveform {
		if (this.#inBucket > 0) this.#peaks.push(this.#current);
		let rate = PEAKS_PER_SECOND;
		let peaks = this.#peaks;
		const factor = Math.ceil(peaks.length / MAX_PEAKS);
		if (factor > 1) {
			const wide: number[] = [];
			for (let i = 0; i < peaks.length; i += factor)
				wide.push(Math.max(...peaks.slice(i, i + factor)));
			peaks = wide;
			rate = PEAKS_PER_SECOND / factor;
		}
		const bytes = Uint8Array.from(peaks, (p) =>
			Math.round(Math.min(1, p) * 255),
		);
		return {
			sha256,
			peaks_per_second: rate,
			duration_us: Math.round((this.#samples / DECODE_RATE) * 1_000_000),
			peaks: Buffer.from(bytes).toString("base64"),
		};
	}
}

function sizeMatches(path: string, bytes: number | undefined): boolean {
	if (bytes === undefined) return true;
	try {
		return statSync(path).size === bytes;
	} catch {
		return false;
	}
}

export class WaveformCache {
	/** Valid entries are immutable because their filename is the content hash. */
	readonly #entries = new Map<string, Waveform>();
	readonly #running = new Map<string, Promise<Waveform>>();
	readonly #waiting: (() => void)[] = [];
	#active = 0;

	constructor(
		readonly dir: string,
		private readonly decode: Decoder = ffmpegDecode,
	) {}

	entryPath(sha256: string): string {
		return join(this.dir, `${sha256}.json`);
	}

	read(sha256: string): Waveform | undefined {
		if (!/^[0-9a-f]{64}$/.test(sha256)) return undefined;
		const cached = this.#entries.get(sha256);
		if (cached) return cached;
		const file = this.entryPath(sha256);
		if (!existsSync(file)) return undefined;
		try {
			const w = JSON.parse(readFileSync(file, "utf8")) as Waveform;
			if (typeof w.peaks !== "string" || w.sha256 !== sha256) return undefined;
			this.#entries.set(sha256, w);
			return w;
		} catch {
			return undefined; // a broken entry is decoded again and rewritten
		}
	}

	/**
	 * The peaks of the file at `path`. `sha256` is what the document says the bytes are: a cached entry under it
	 * answers without reading the file. Otherwise the file is hashed (the entry is stored under the real hash, so
	 * a file changed on disk never poisons another file's entry) and decoded once. `bytes` is the length the
	 * document says: a file of another length (truncated, replaced) does not answer from the entry.
	 */
	get(path: string, sha256?: string, bytes?: number): Promise<Waveform> {
		const known =
			sha256 && sizeMatches(path, bytes) ? this.read(sha256) : undefined;
		if (known) return Promise.resolve(known);
		const key = path; // not the claimed sha: two paths under one claim may hold other bytes
		let running = this.#running.get(key);
		if (!running) {
			running = this.#turn(() => this.#build(path)).finally(() =>
				this.#running.delete(key),
			);
			this.#running.set(key, running);
		}
		return running;
	}

	async #build(path: string): Promise<Waveform> {
		const { sha256 } = await hashFile(path);
		const known = this.read(sha256);
		if (known) return known;
		const folder = new PeakFolder();
		await this.decode(path, (samples) => folder.push(samples));
		const waveform = folder.finish(sha256);
		atomicWriteFile(this.entryPath(sha256), `${JSON.stringify(waveform)}\n`);
		this.#entries.set(sha256, waveform);
		return waveform;
	}

	async #turn<T>(work: () => Promise<T>): Promise<T> {
		// a finished decode hands its slot straight to the next waiting one, so no newcomer can slip in between
		if (this.#active >= MAX_DECODES)
			await new Promise<void>((go) => this.#waiting.push(go));
		else this.#active++;
		try {
			return await work();
		} finally {
			const next = this.#waiting.shift();
			if (next) next();
			else this.#active--;
		}
	}
}
