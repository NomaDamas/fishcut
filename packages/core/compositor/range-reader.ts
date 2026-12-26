// Reading a video file by byte ranges (#1341): a file too large to hold in memory is demuxed from its index boxes and
// its sample bytes are fetched in bounded chunks as the decoder asks for them. The same reader serves the preview (HTTP
// Range requests to the daemon) and the export page (file reads in the Electron main process): only `RangeFetch`
// differs. Memory is bounded by `maxChunks` x `chunk` bytes, whatever the file size.
import { demuxMp4, type Mp4Fragment, type Mp4Track } from "./mp4.ts";

/** Bytes `from..toInclusive` of the file (shorter only at the end of the file). */
export type RangeFetch = (
	from: number,
	toInclusive: number,
) => Promise<Uint8Array>;

/** Where a decoder gets the bytes of a sample: from memory (a whole file) or by range. */
export interface SampleReader {
	read(offset: number, size: number): Uint8Array | Promise<Uint8Array>;
	/** Starts loading what the next samples will need (never waited for). */
	prefetch?(offset: number, size: number): void;
}

export function wholeReader(data: Uint8Array): SampleReader {
	return { read: (offset, size) => data.subarray(offset, offset + size) };
}

export const RANGE_CHUNK_BYTES = 4 * 1024 * 1024;
export const RANGE_MAX_CHUNKS = 16;

export interface RangeStats {
	fetches: number;
	bytesFetched: number;
	/** Chunks held now, and the most held at any time. */
	resident: number;
	peakResident: number;
}

export class RangeReader implements SampleReader {
	readonly stats: RangeStats = {
		fetches: 0,
		bytesFetched: 0,
		resident: 0,
		peakResident: 0,
	};
	readonly #chunk: number;
	readonly #max: number;
	/** Least recently used first. */
	readonly #cache = new Map<number, Uint8Array>();
	readonly #loading = new Map<number, Promise<void>>();

	constructor(
		private readonly fetchRange: RangeFetch,
		readonly total: number,
		options: { chunk?: number; maxChunks?: number } = {},
	) {
		this.#chunk = options.chunk ?? RANGE_CHUNK_BYTES;
		this.#max = Math.max(2, options.maxChunks ?? RANGE_MAX_CHUNKS);
	}

	#load(c: number): Promise<void> {
		const known = this.#loading.get(c);
		if (known) return known;
		const from = c * this.#chunk;
		const to = Math.min(this.total, from + this.#chunk) - 1;
		const p = this.fetchRange(from, to)
			.then((bytes) => {
				this.stats.fetches++;
				this.stats.bytesFetched += bytes.byteLength;
				this.#cache.set(c, bytes);
				while (this.#cache.size > this.#max) {
					const oldest = this.#cache.keys().next().value as number;
					this.#cache.delete(oldest);
				}
				this.stats.resident = this.#cache.size;
				this.stats.peakResident = Math.max(
					this.stats.peakResident,
					this.#cache.size,
				);
			})
			.finally(() => this.#loading.delete(c));
		this.#loading.set(c, p);
		return p;
	}

	async read(offset: number, size: number): Promise<Uint8Array> {
		if (size <= 0) return new Uint8Array(0);
		const first = Math.floor(offset / this.#chunk);
		const last = Math.floor((offset + size - 1) / this.#chunk);
		// one sample larger than the cache: read it straight, keep nothing
		if (last - first + 1 > this.#max)
			return this.fetchRange(offset, offset + size - 1);
		for (;;) {
			const missing: Promise<void>[] = [];
			for (let c = first; c <= last; c++)
				if (!this.#cache.has(c)) missing.push(this.#load(c));
			if (missing.length === 0) break;
			await Promise.all(missing);
		}
		const out = new Uint8Array(size);
		for (let c = first; c <= last; c++) {
			const bytes = this.#cache.get(c) as Uint8Array;
			// most recently used last
			this.#cache.delete(c);
			this.#cache.set(c, bytes);
			const base = c * this.#chunk;
			const from = Math.max(offset, base);
			const to = Math.min(offset + size, base + bytes.byteLength);
			out.set(bytes.subarray(from - base, to - base), from - offset);
		}
		return out;
	}

	prefetch(offset: number, size: number): void {
		const first = Math.floor(offset / this.#chunk);
		const last = Math.min(
			Math.floor((offset + size - 1) / this.#chunk),
			first + Math.floor(this.#max / 2) - 1,
		);
		for (let c = first; c <= last; c++)
			if (!this.#cache.has(c) && !this.#loading.has(c))
				this.#load(c).catch(() => {});
	}
}

/**
 * The track of an MP4 read from its index boxes only: the top-level box headers by range, then `moov` and every `moof`
 * of a fragmented file. H.264 and HEVC. Throws what `demuxMp4` throws for a file it cannot take.
 */
export async function demuxMp4Ranged(
	fetchRange: RangeFetch,
	total: number,
): Promise<Mp4Track> {
	let moov: Uint8Array | undefined;
	const fragments: Mp4Fragment[] = [];
	let at = 0;
	for (let boxes = 0; at + 8 <= total && boxes < 1_000_000; boxes++) {
		const head = await fetchRange(at, Math.min(at + 15, total - 1));
		if (head.byteLength < 8) break;
		const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
		let size = view.getUint32(0);
		const type = String.fromCharCode(...head.subarray(4, 8));
		if (size === 1 && head.byteLength >= 16)
			size = Number(view.getBigUint64(8));
		else if (size === 0) size = total - at;
		if (size < 8) throw new Error(`mp4: bad box ${type} at ${at}`);
		if (type === "moov") moov = await fetchRange(at, at + size - 1);
		else if (type === "moof")
			fragments.push({
				offset: at,
				bytes: await fetchRange(at, at + size - 1),
			});
		at += size;
	}
	if (!moov) throw new Error("mp4: no moov");
	return demuxMp4(moov, { hevc: true, fragments });
}
