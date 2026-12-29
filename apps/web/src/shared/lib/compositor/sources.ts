// Decoded pictures for the preview, one source per asset (F1 picked these paths, scripts/proof/bench/
// compositor/RESULTS.md):
//   H.264 mp4 (B-frames too)    WebCodecs VideoDecoder, frame-exact, fed by core's mp4 demuxer (WebCodecsFrameSource)
//   anything else (VP9-alpha WebM, mp4 the demuxer refuses)  a <video> element, seeked to the frame instant (`sourceUs + SLOP_US`)
//   images                      an ImageBitmap
// Each source answers `picture(source_us)`: the frame on screen at that source time.
import {
	ALPHA_LAYOUT_HEADER,
	ALPHA_LAYOUT_STACKED,
	decodeRasterImage,
	demuxMp4Ranged,
	type Mp4Track,
	RangeReader,
	type SampleReader,
	SLOP_US,
	stackedAlphaAsync,
	type WebCodecsDeps,
	WebCodecsFrameSource,
} from "@fishcut/core/compositor";

export type Picture = CanvasImageSource;

export interface PictureSource {
	picture(sourceUs: number): Promise<Picture>;
	/** Frees decoded pictures older than this source time (called after a frame is drawn). */
	release(beforeUs: number): void;
	close(): void;
}

const webCodecsDeps: WebCodecsDeps<OffscreenCanvas> = {
	createDecoder: (init) => new VideoDecoder(init as VideoDecoderInit),
	createChunk: (init) => new EncodedVideoChunk(init),
	makeCanvas: (w, h) => new OffscreenCanvas(w, h) as never,
};

/**
 * Frame-exact video over WebCodecs: the same source class the export page uses (`WebCodecsFrameSource`,
 * core/compositor), so a source time gives the same frame in the preview and in the export.
 */
export class WebCodecsSource implements PictureSource {
	readonly #source: WebCodecsFrameSource<Picture>;
	constructor(
		track: Mp4Track,
		data: Uint8Array | SampleReader,
		lookahead = 4,
		/** A derived copy with alpha: color over alpha in one stream (core/compositor/alpha-stack.ts). */
		stacked = false,
		/** The asset a failure names. */
		assetId?: string,
	) {
		this.#source = new WebCodecsFrameSource<Picture>(
			track,
			data,
			lookahead,
			stacked
				? {
						...webCodecsDeps,
						present: (frame) =>
							stackedAlphaAsync(
								frame,
								(w, h) => new OffscreenCanvas(w, h) as never,
							),
					}
				: webCodecsDeps,
			assetId ? { asset_id: assetId } : {},
		);
	}
	get reader(): SampleReader {
		return this.#source.reader;
	}
	picture(sourceUs: number): Promise<Picture> {
		return this.#source.picture(sourceUs);
	}
	release(beforeUs: number): void {
		this.#source.release(beforeUs);
	}
	close(): void {
		this.#source.close();
	}
}

/**
 * A <video> element seeked to the frame instant, `sourceUs + SLOP_US` (VP9-alpha WebM keeps its alpha only on this path).
 * `<video>` seeking is not frame-exact by specification; F1 found it exact on its fixture.
 */
export class VideoElementSource implements PictureSource {
	readonly el: HTMLVideoElement;
	#current = Number.NaN;
	#ready: Promise<void>;
	#queue: Promise<unknown> = Promise.resolve();
	#currentTarget = Number.NaN;
	#cancelFrameWait: (() => void) | undefined;
	#failure: Error | undefined;
	#closed = false;
	readonly #pending = new Set<(error: Error) => void>();
	readonly #onError = () =>
		this.#fail(
			new Error(
				`영상 파일을 열지 못했습니다 (${this.el.error?.message ?? "알 수 없음"}): ${this.el.src}`,
			),
		);
	constructor(url: string) {
		this.el = document.createElement("video");
		this.el.muted = true;
		this.el.preload = "auto";
		this.el.playsInline = true;
		this.el.addEventListener("error", this.#onError);
		this.#ready =
			this.el.readyState >= 2 ? Promise.resolve() : this.#wait("loadeddata");
		// Loading starts before picture() may be called. Keep a rejected preload handled; picture still sees its failure.
		void this.#ready.catch(() => {});
		this.el.src = url;
	}
	#waitForVideoFrame(target: number): Promise<void> {
		const video = this.el as HTMLVideoElement & {
			requestVideoFrameCallback: (
				callback: (now: number, metadata: { mediaTime: number }) => void,
			) => number;
			cancelVideoFrameCallback?: (handle: number) => void;
		};
		return new Promise<void>((resolve, reject) => {
			let handle: number | undefined;
			const cancel = () => {
				if (handle !== undefined) video.cancelVideoFrameCallback?.(handle);
				if (this.#cancelFrameWait === cancel) this.#cancelFrameWait = undefined;
				reject(new DOMException("영상 읽기가 중단되었습니다", "AbortError"));
			};
			const done = (_now: number, metadata: { mediaTime: number }) => {
				if (metadata.mediaTime + 0.002 >= target) {
					if (this.#cancelFrameWait === cancel)
						this.#cancelFrameWait = undefined;
					resolve();
					return;
				}
				handle = video.requestVideoFrameCallback(done);
			};
			this.#cancelFrameWait = cancel;
			try {
				handle = video.requestVideoFrameCallback(done);
			} catch (error) {
				this.#cancelFrameWait = undefined;
				reject(error);
			}
		});
	}

	#fail(error: Error): void {
		this.#failure = error;
		this.#currentTarget = Number.NaN;
		this.#cancelFrameWait?.();
		this.#cancelFrameWait = undefined;
		for (const reject of this.#pending) reject(error);
		this.#pending.clear();
	}
	#wait(event: string): Promise<void> {
		if (this.#failure) return Promise.reject(this.#failure);
		return new Promise<void>((resolve, reject) => {
			const cleanup = () => {
				this.el.removeEventListener(event, done);
				this.#pending.delete(cancel);
			};
			const done = () => {
				cleanup();
				resolve();
			};
			const cancel = (error: Error) => {
				cleanup();
				reject(error);
			};
			this.#pending.add(cancel);
			this.el.addEventListener(event, done, { once: true });
		});
	}
	picture(sourceUs: number): Promise<Picture> {
		const next = this.#queue.then(async () => {
			await this.#ready;
			if (this.#failure) throw this.#failure;
			// the same instant the export page seeks to, and the instant WebCodecs sources pick their frame at: a source
			// time gives one frame in the preview and in the export (#1305)
			const target = (sourceUs + SLOP_US) / 1e6;
			if (target === this.#current) return this.el;
			// Once an alpha video is advancing sequentially, let Chromium's decoder deliver the next frame instead of
			// performing a new currentTime seek for every frame. A large jump or a backwards scrub still seeks exactly.
			const sequential =
				Number.isFinite(this.#currentTarget) &&
				target > this.#currentTarget &&
				target - this.#currentTarget <= 0.12 &&
				typeof this.el.play === "function" &&
				typeof (
					this.el as HTMLVideoElement & {
						requestVideoFrameCallback?: unknown;
					}
				).requestVideoFrameCallback === "function";
			if (sequential) {
				try {
					await this.el.play();
					await this.#waitForVideoFrame(target);
					this.el.pause?.();
					this.#currentTarget = target;
					this.#current = target;
					return this.el;
				} catch (_error) {
					if (this.#failure) throw this.#failure;
					// Autoplay or frame-callback support can be unavailable. Fall back to the exact seek path.
				}
			}
			const seeked = this.#wait("seeked");
			try {
				this.el.currentTime = target;
			} catch (error) {
				this.#fail(error instanceof Error ? error : new Error(String(error)));
			}
			await seeked;
			this.#currentTarget = target;
			this.#current = target;
			return this.el;
		});
		this.#queue = next.catch(() => {});
		return next;
	}
	release(): void {}
	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		this.el.pause?.();
		this.#fail(new Error("영상 읽기가 중단되었습니다"));
		this.el.removeEventListener("error", this.#onError);
		this.el.removeAttribute("src");
		this.el.load();
	}
}

/** A still image, decoded once. */
export class ImageSource implements PictureSource {
	readonly #bitmap: Promise<ImageBitmap>;

	constructor(
		url: string,
		preserveBt709PngCodes = false,
		signal?: AbortSignal,
	) {
		this.#bitmap = fetch(url, {
			credentials: "same-origin",
			signal: signal ?? null,
		})
			.then((r) => {
				if (!r.ok) throw failed("이미지", url, r.status);
				return r.blob();
			})
			.then((blob) =>
				decodeRasterImage(blob, preserveBt709PngCodes, (input, options) =>
					createImageBitmap(input, options),
				),
			);
	}

	picture(): Promise<Picture> {
		return this.#bitmap;
	}

	release(): void {}

	close(): void {
		void this.#bitmap.then((b) => b.close()).catch(() => {});
	}
}

/**
 * The daemon has no file for the asset (404 `media_unavailable`: moved away, or left out of a bundle). Unlike a
 * failed read (a busy daemon, a dropped connection), asking again on the next frame cannot help.
 */
export class MediaMissingError extends Error {
	constructor(readonly url: string) {
		super(`파일이 프로젝트에 없습니다 (404): ${url}`);
		this.name = "MediaMissingError";
	}
}

function failed(kind: string, url: string, status: number): Error {
	return status === 404
		? new MediaMissingError(url)
		: new Error(`${kind} 파일을 받지 못했습니다 (${status}): ${url}`);
}

/**
 * An mp4 or QuickTime file, whatever its size (#1341, #1305): the index by range, the samples by range with bounded
 * memory, decoded by WebCodecs (H.264 and HEVC, fragmented files, B-frames). Undefined when WebCodecs cannot take it
 * here (a codec this browser lacks, a layout the demuxer refuses): the caller plays it through the <video> element,
 * which streams it. The export page reads a file the same way (`openVideo` in export/page/page.ts).
 */
async function openRangedSource(
	url: string,
	total: number,
	prefix: Uint8Array,
	stacked: boolean,
	rangeChunkBytes: number | undefined,
	signal?: AbortSignal,
): Promise<WebCodecsSource | undefined> {
	const fetchRange = async (from: number, to: number) => {
		if (to < prefix.length) return prefix.subarray(from, to + 1);
		const res = await fetch(url, {
			credentials: "same-origin",
			headers: { range: `bytes=${from}-${to}` },
			signal: signal ?? null,
		});
		if (!res.ok) throw failed("영상", url, res.status);
		return new Uint8Array(await res.arrayBuffer());
	};
	try {
		const track = await demuxMp4Ranged(fetchRange, total);
		const config = {
			codec: track.codec,
			description: track.description,
			codedWidth: track.width,
			codedHeight: track.height,
		};
		if (!(await VideoDecoder.isConfigSupported(config)).supported)
			return undefined;
		return new WebCodecsSource(
			track,
			new RangeReader(fetchRange, total, {
				...(rangeChunkBytes ? { chunk: rangeChunkBytes } : {}),
			}),
			4,
			stacked,
			// `/api/projects/<id>/media/<asset id>`
			/\/media\/([^/?#]+)/.exec(url)?.[1],
		);
	} catch (error) {
		if (error instanceof MediaMissingError) throw error;
		return undefined;
	}
}

const PROBE_BYTES = 64 * 1024;

/**
 * Picks the path for a video file: WebCodecs when core's demuxer reads it frame-exact, else <video>. An mp4 is never
 * downloaded whole (one file of several GB, or many files of hundreds of MB, must not fill the memory).
 */
export async function openVideoSource(
	url: string,
	signal?: AbortSignal,
	options: { rangeChunkBytes?: number } = {},
): Promise<PictureSource> {
	// Read the leading MP4 boxes with the type probe. Most fast-start indexes fit here.
	const probe = await fetch(url, {
		credentials: "same-origin",
		headers: { range: `bytes=0-${PROBE_BYTES - 1}` },
		signal: signal ?? null,
	});
	if (!probe.ok) throw failed("영상", url, probe.status);

	const type = probe.headers.get("content-type") ?? "";
	// a derived copy with alpha is H.264 with the alpha stacked under the picture (core/compositor/alpha-stack.ts)
	const stacked =
		probe.headers.get(ALPHA_LAYOUT_HEADER) === ALPHA_LAYOUT_STACKED;
	const range = /^bytes 0-(\d+)\/(\d+)$/.exec(
		probe.headers.get("content-range") ?? "",
	);
	const end = Number(range?.[1]);
	const total = Number(range?.[2]);
	const mp4 =
		type.startsWith("video/mp4") || type.startsWith("video/quicktime");
	if (
		mp4 &&
		typeof VideoDecoder !== "undefined" &&
		probe.status === 206 &&
		end < PROBE_BYTES &&
		end < total &&
		Number.isSafeInteger(total)
	) {
		const prefix = new Uint8Array(await probe.arrayBuffer());
		const ranged = await openRangedSource(
			url,
			total,
			prefix.length === end + 1 ? prefix : new Uint8Array(),
			stacked,
			options.rangeChunkBytes,
			signal,
		);
		if (ranged) return ranged;
	} else {
		// A server ignoring Range may be streaming a multi-GB file.
		await probe.body?.cancel();
	}
	if (signal?.aborted)
		throw new DOMException("영상 읽기가 중단되었습니다", "AbortError");
	return new VideoElementSource(url);
}
