/// <reference lib="dom" />
// Renderer page (hidden Chromium in Electron). Plans every frame with the core Planner (text from a layout table
// the worker made with HarfBuzz) and draws it with the compositor's drawPlan, the same two calls the preview makes.
// F1 picked this path (scripts/proof/bench/compositor/RESULTS.md); this is that bench's page made into a product:
//   export:  OffscreenCanvas (GPU raster), decode read-ahead 8, frames to the main process -> ffmpeg (H.264)
//   preview: an on-screen <canvas> (GPU raster), read-ahead 4, the way a playing preview draws (used by AC-3 to
//            capture "what the preview shows" losslessly)
// Video: H.264 and HEVC mp4 through WebCodecs (frame-exact, demuxed by core's mp4 reader, read by byte range); a clip
// with alpha is a stacked H.264 copy (compositor/alpha-stack.ts) through the same path; anything the reader does not
// take through a <video> element. Images through createImageBitmap.

import {
	type DrawOptions,
	decodeRasterImage,
	demuxMp4Ranged,
	drawPlan,
	type Lut3D,
	loadLut,
	type Mp4Track,
	pictureRequests,
	pixelParityMetrics,
	prerenderIdentity,
	RangeReader,
	removeFullyCoveredClips,
	renderBackendForNativePlan,
	type SampleReader,
	type SolidRasterPlan,
	type SourceName,
	solidRasterPlan,
	stackedAlphaAsync,
	type WebCodecsDeps,
	WebCodecsFrameSource,
	wholeReader,
} from "@fishcut/core/compositor";
import type { VideoDocument } from "@fishcut/core/document";
import {
	boundsOf,
	canvasMeasure,
	type FramePlan,
	hashPlan,
	Planner,
	scalePlan,
	segmentBoxes,
	type TextTable,
	tableLayouter,
} from "@fishcut/core/planner";
import type { ErrorBody } from "@fishcut/core/protocol";
import { failureOf } from "@fishcut/core/protocol/failure";
import { frameBufferOf, type RenderCachePayload } from "./cache-payload.ts";
import { plainError } from "./plain-error.ts";
import { preparePictures, streamKey } from "./prepare.ts";

export interface PageSource {
	file: string;
	kind: "video" | "image";
	alpha: boolean;
	preserveBt709PngCodes?: true;
	/** Too large to read whole (#1328): read by byte ranges (#1341); a <video> element only when WebCodecs cannot decode it. */
	/** A derived copy with alpha: one H.264 stream, color over alpha (compositor/alpha-stack.ts). */
	stacked?: boolean;
}

export interface PageFaults {
	/** Draw frame k + late_frames instead of k (a one-frame-late control). */
	late_frames?: number;
	/** Shift every op by this many px. */
	shift_x?: number;
	/** Draw alpha sources over black. */
	ignore_alpha?: boolean;
}

export interface PageJob {
	doc: VideoDocument;
	table: TextTable;
	fonts: { family: string; weight: number; file: string }[];
	sources: Record<string, PageSource>;
	/** Colour lookup files by the document path that names them (resolved on this Mac by render.ts). */
	luts?: Record<string, string>;
	/** Output frames to draw, in order. */
	frames: number[];
	/** The pixel size to draw at when it is not the document's: the plan is laid out in document units and scaled to
	 *  this size (`scalePlan`), so the frames come out at the density of an export larger than the document (#2207). */
	size?: { width: number; height: number };
	mode: "export" | "preview";
	/** Experimental native video decoder. Chromium remains the default until the decoder proves equivalent. */
	native_video?: boolean;
	/** Optional measured quality gate for native file handoff. */
	native_validation?: { min_psnr_db: number; max_mean_abs: number };
	/** Daemon-owned temporary directory for native frame files. */
	native_handoff_dir?: string;
	/** Return where each segment landed on every drawn frame (`frames.render`). */
	boxes?: boolean;
	/** Keep transparency (HEVC 알파): a clear canvas, no background fill. */
	alpha?: boolean;
	faults?: PageFaults;
	render_cache?: {
		socket: string;
		document_revision: string;
		font_fingerprint: string;
		lut_fingerprint: string;
		clip_fingerprint: string;
		effect_fingerprint: string;
		keyframe_fingerprint: string;
		global_settings_fingerprint: string;
		coverage_fingerprint: string;
		renderer_version: string;
		backend: string;
	};
}

/** The upright rectangle around one drawn segment, whole canvas px (the preview's selection box). */
export interface SegmentBounds {
	segment_id: string;
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface PageResult {
	/** One list per drawn frame, in order, bottom layer first; only when the job asks for them. */
	boxes?: SegmentBounds[][];
	frames: number;
	ms: number;
	decoders: Record<string, string>;
	/** Native raster capability usage. A selected frame has passed Chromium pixel validation. */
	native: {
		attempted: number;
		rendered: number;
		fallback: number;
		selected: number;
		validation_matches: number;
		validation_mismatches: number;
		reader_sessions_created: number;
		reader_sessions_reused: number;
		reader_frames_decoded: number;
		reader_frames_skipped: number;
		reader_seeks: number;
		fallback_reasons: Record<string, number>;
		validation_min_psnr_db: number | null;
		validation_max_mean_abs: number;
		validation_raw_mismatches: number;
		validation_tolerated_matches: number;
		validation_max_mean_abs_channels: [number, number, number, number];
		validation_first_browser_rgba: number[] | null;
		validation_first_native_rgba: number[] | null;
		file_handoffs: number;
	};
	/** Colour lookups the host resolved but could not decode: those 조각 are drawn without the filter. */
	unreadable_luts: { path: string; reason: string }[];
	/** Where the frame loop spent its time, in ms (#1305): waiting for pictures (decode), drawing, reading the canvas back, and handing frames to ffmpeg (which also waits while the encoder is behind). */
	stages: { decode: number; draw: number; readback: number; encode: number };
}

interface Host {
	job(): Promise<PageJob>;
	read(path: string): Promise<Uint8Array>;
	/** Bytes `from..to` (inclusive) of a file, and its size: how a file too large to read whole is read. */
	readRange(path: string, from: number, to: number): Promise<Uint8Array>;
	size(path: string): Promise<number>;
	frame(rgba: ArrayBuffer): Promise<void>;
	frameFile?(file: string): Promise<void>;
	hashFile?(file: string): Promise<string>;
	discardFile?(file: string): Promise<boolean>;
	cacheReserve?(key: RenderCacheKey): Promise<RenderCacheHit | undefined>;
	cachePublish?(key: RenderCacheKey, rgba: ArrayBuffer): Promise<boolean>;
	cacheCancel?(key: RenderCacheKey): Promise<boolean>;
	renderSolid?(plan: SolidRasterPlan): Promise<RenderCacheHit | undefined>;
	renderSolidFile?(plan: SolidRasterPlan): Promise<RenderCacheHit | undefined>;
	progress(done: number, total: number): void;
}
const host = (window as unknown as { fishcutHost: Host }).fishcutHost;

export interface RenderCacheKey {
	document_revision: string;
	plan_hash: string;
	frame: number;
	source_fingerprint: string;
	font_fingerprint: string;
	lut_fingerprint: string;
	clip_fingerprint: string;
	effect_fingerprint: string;
	keyframe_fingerprint: string;
	global_settings_fingerprint: string;
	coverage_fingerprint: string;
	draw_width: number;
	draw_height: number;
	fps: string;
	color_mode: string;
	alpha_mode: string;
	renderer_version: string;
	backend: string;
}

function sourceFingerprint(doc: VideoDocument, plan: FramePlan): string {
	const assets = new Map(doc.assets.map((asset) => [asset.id, asset]));
	return JSON.stringify(
		[...new Set(pictureRequests(plan).map(({ source }) => source))]
			.sort()
			.map((id) => {
				const asset = assets.get(id);
				return [
					id,
					asset?.source?.root,
					asset?.source?.path,
					asset?.source?.sha256,
				];
			}),
	);
}

export interface RenderCacheHit {
	status: string;
	cache_hit: boolean;
	error?: string;
	payload?: RenderCachePayload;
	payload_path?: string;
	video_reader?: {
		sessions_created: number;
		sessions_reused: number;
		frames_decoded: number;
		frames_skipped: number;
		seeks: number;
	};
}

const NATIVE_FILE_READ_RANGE = 64 * 1024 * 1024;

async function readNativeRgbaFile(
	host: Pick<Host, "size" | "readRange">,
	path: string,
	expectedBytes: number,
): Promise<Uint8Array | undefined> {
	if (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0)
		return undefined;
	const size = await host.size(path);
	if (size !== expectedBytes) return undefined;
	const output = new Uint8Array(size);
	for (let from = 0; from < size; from += NATIVE_FILE_READ_RANGE) {
		const to = Math.min(size, from + NATIVE_FILE_READ_RANGE) - 1;
		const chunk = await host.readRange(path, from, to);
		if (chunk.byteLength !== to - from + 1) return undefined;
		output.set(chunk, from);
	}
	return output;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		bytes as unknown as BufferSource,
	);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** A sample is the one shown at source time t when it starts at most this much after t (rounding of µs times). */
const SLOP_US = 1000;

type Img = CanvasImageSource;

/** One segment's reading of one asset. Each segment that shows an asset gets its own stream, so two segments of
 *  the same file at different source times never share a decoder: a shared one jumped back and forth, re-decoded
 *  from the keyframe every frame, and closed the picture it had just handed out for the other segment (#1145). */
interface FrameSource {
	readonly decoder: string;
	/** Makes the picture at `sourceUs` drawable until the next `get` or `release` of this stream. */
	get(sourceUs: number): Promise<Img>;
	/** Releases what plans before this one held. */
	release(keepFrom: number): void;
	/** The segment left the plan: free the decoder and its frames. */
	close(): void;
}

const webCodecsDeps: WebCodecsDeps<OffscreenCanvas> = {
	createDecoder: (init) => new VideoDecoder(init as VideoDecoderInit),
	createChunk: (init) => new EncodedVideoChunk(init),
	makeCanvas: (w, h) => new OffscreenCanvas(w, h) as never,
};

/** Frame-exact video over WebCodecs: the same source class the preview uses (`WebCodecsFrameSource`, core/compositor). */
function webCodecsStream(
	track: Mp4Track,
	reader: SampleReader,
	lookahead: number,
	stacked = false,
	name: SourceName = {},
): FrameSource {
	const source = new WebCodecsFrameSource<Img>(
		track,
		reader,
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
		name,
	);
	return {
		decoder: "webcodecs",
		get: (sourceUs) => source.picture(sourceUs),
		release: (keepFromUs) => source.release(keepFromUs),
		close: () => source.close(),
	};
}

/** A failure with parts (`details`) the job record keeps; the other errors of this page are only a sentence. */
class PageFailure extends Error {
	readonly code = "source_unreadable";
	constructor(
		message: string,
		readonly details: { readonly [key: string]: unknown },
	) {
		super(message);
	}
}

const fileName = (path: string): string => path.split("/").at(-1) ?? path;

/** A <video> element: seek to the source time, wait for `seeked`. One picture at a time. */
class VideoElementSource implements FrameSource {
	readonly decoder = "video-element";
	readonly el: HTMLVideoElement;
	private current = -1;
	/** `file`: the name a failure gives. `why`: why WebCodecs did not take the file. */
	constructor(
		url: string,
		private readonly file: string,
		private readonly why: string | undefined,
	) {
		this.el = document.createElement("video");
		this.el.muted = true;
		this.el.preload = "auto";
		this.el.src = url;
	}
	async ready() {
		if (this.el.readyState >= 2) return;
		await new Promise<void>((resolve, reject) => {
			this.el.onloadeddata = () => resolve();
			this.el.onerror = () => reject(this.failure("could not be opened"));
		});
	}
	private failure(what: string): Error {
		const e = this.el.error;
		return new PageFailure(
			`video ${this.file} ${what}: ${e ? `media error ${e.code}${e.message ? ` (${e.message})` : ""}` : "the browser gave no reason"}${this.why ? `; WebCodecs was not used: ${this.why}` : ""}`,
			{
				step: "decode",
				file: this.file,
				decoder: this.decoder,
				...(e ? { media_error: { code: e.code, message: e.message } } : {}),
				...(this.why ? { webcodecs: this.why } : {}),
			},
		);
	}
	async get(sourceUs: number): Promise<Img> {
		if (sourceUs === this.current) return this.el;
		const seeked = new Promise<void>((resolve, reject) => {
			this.el.onseeked = () => resolve();
			// without this a file that breaks off at a seek would leave the export waiting for ever
			this.el.onerror = () =>
				reject(
					this.failure(`could not be read at ${(sourceUs / 1e6).toFixed(3)} s`),
				);
			if (this.el.error) reject(this.failure("could not be read"));
		});
		this.el.currentTime = (sourceUs + SLOP_US) / 1e6;
		await seeked;
		this.current = sourceUs;
		return this.el;
	}
	release() {}
	close() {
		this.el.removeAttribute("src");
		this.el.load();
	}
}

class ImageSource implements FrameSource {
	readonly decoder = "image";
	constructor(private readonly img: ImageBitmap) {}
	async get(): Promise<Img> {
		return this.img;
	}
	release() {}
	close() {}
}

/** An asset read once: its bytes, and the demuxed track when WebCodecs can decode it. Streams share it. */
interface OpenAsset {
	source: PageSource;
	reader: SampleReader;
	track: Mp4Track | null;
	image: ImageBitmap | null;
	/** A video WebCodecs does not decode here: why (a failure of the <video> element says it too). */
	why?: string;
}

const NO_BYTES: SampleReader = { read: () => new Uint8Array(0) };

async function openAsset(s: PageSource): Promise<OpenAsset> {
	if (s.kind === "video") return openVideo(s);
	// an image: read once, decoded once
	const data = await host.read(s.file);
	return {
		source: s,
		reader: wholeReader(data),
		track: null,
		image: await decodeRasterImage(
			new Blob([data.slice()]),
			s.preserveBt709PngCodes === true,
			(input, options) => createImageBitmap(input, options),
		),
	};
}

/**
 * A video file (#1341, #1305), whatever its size: its index is read by range and WebCodecs decodes it from samples
 * fetched by range (bounded memory), frame-exact (H.264 and HEVC, fragmented files, B-frames), the way the preview
 * reads it (`openRangedSource` in apps/web/src/shared/lib/compositor/sources.ts). A file WebCodecs cannot decode (a
 * codec this Chromium lacks, or a layout the demuxer refuses) plays through a <video> element, which streams it.
 */
async function openVideo(s: PageSource): Promise<OpenAsset> {
	const total = await host.size(s.file);
	const fetch = (from: number, to: number) => host.readRange(s.file, from, to);
	let why: string;
	try {
		const track = await demuxMp4Ranged(fetch, total);
		const config = {
			codec: track.codec,
			description: track.description,
			codedWidth: track.width,
			codedHeight: track.height,
		};
		if ((await VideoDecoder.isConfigSupported(config)).supported)
			return {
				source: s,
				reader: new RangeReader(fetch, total),
				track,
				image: null,
			};
		why = `this Chromium has no decoder for ${track.codec}`;
	} catch (error) {
		// not a file the ranged demuxer takes: <video>
		why = plainError(error).message;
	}
	return { source: s, reader: NO_BYTES, track: null, image: null, why };
}

async function openStream(
	a: OpenAsset,
	lookahead: number,
	asset: string,
): Promise<FrameSource> {
	if (a.image) return new ImageSource(a.image);
	if (a.track)
		return webCodecsStream(
			a.track,
			a.reader,
			lookahead,
			a.source.stacked === true,
			{ file: fileName(a.source.file), asset_id: asset },
		);
	const v = new VideoElementSource(
		`file://${a.source.file}`,
		fileName(a.source.file),
		a.why,
	);
	await v.ready();
	return v;
}

/** The streams of a render: one per (asset, segment), opened when a segment first shows, closed when it leaves. */
class Streams {
	private readonly open = new Map<string, FrameSource>();
	/** Decoder per asset id, for the result record. */
	readonly decoders: Record<string, string> = {};
	constructor(
		private readonly assets: Map<string, OpenAsset>,
		private readonly lookahead: number,
	) {}
	/** The streams this plan reads, by `streamKey`: opens a segment's stream when it first shows and closes the
	 *  streams of segments the plan no longer shows. */
	async forPlan(plan: FramePlan): Promise<Map<string, FrameSource>> {
		const wanted = new Map<string, string>();
		for (const op of plan.ops)
			if (op.kind === "video" || op.kind === "image")
				wanted.set(streamKey(op.source, op.segment_id), op.source);
		this.keepOnly(new Set(wanted.keys()));
		const opening: Promise<void>[] = [];
		for (const [key, asset] of wanted) {
			if (this.open.has(key)) continue;
			const a = this.assets.get(asset);
			if (!a) throw new Error(`no source for asset ${asset}`);
			opening.push(
				openStream(a, this.lookahead, asset).then((s) => {
					this.open.set(key, s);
					this.decoders[asset] = s.decoder;
				}),
			);
		}
		await Promise.all(opening);
		return this.open;
	}
	private keepOnly(keys: ReadonlySet<string>) {
		for (const [key, s] of this.open)
			if (!keys.has(key)) {
				s.close();
				this.open.delete(key);
			}
	}
	closeAll() {
		this.keepOnly(new Set());
	}
}

async function loadFonts(fonts: PageJob["fonts"]) {
	for (const f of fonts) {
		const data = await host.read(f.file);
		const face = new FontFace(f.family, data.slice().buffer, {
			weight: String(f.weight),
		});
		await face.load();
		document.fonts.add(face);
	}
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function canvas(
	mode: PageJob["mode"],
	w: number,
	h: number,
	alpha: boolean,
): Ctx {
	if (mode === "preview") {
		const c = document.createElement("canvas");
		c.width = w;
		c.height = h;
		document.body.appendChild(c);
		const ctx = c.getContext("2d", { alpha });
		if (!ctx) throw new Error("no 2d context");
		return ctx;
	}
	const ctx = new OffscreenCanvas(w, h).getContext("2d", { alpha });
	if (!ctx) throw new Error("no 2d context");
	return ctx;
}

async function run(): Promise<PageResult> {
	const job = await host.job();
	await loadFonts(job.fonts);
	const alpha = job.alpha === true;
	const planner = new Planner(job.doc, {
		text: tableLayouter(job.table),
		...(alpha ? { background: "transparent" } : {}),
	});
	const lookahead = job.mode === "preview" ? 4 : 8;
	const assets = new Map<string, OpenAsset>();
	await Promise.all(
		Object.entries(job.sources).map(async ([id, source]) => {
			assets.set(id, await openAsset(source));
		}),
	);
	const streams = new Streams(assets, lookahead);
	// the canvas, the readback and the frames sent to ffmpeg are this size; the planner still plans in document units
	const { width: W, height: H } = job.size ?? job.doc.canvas;
	const ctx = canvas(job.mode, W, H, alpha);
	// an upscaled picture or image: the better filter, since ffmpeg's lanczos no longer does the enlarging
	if (job.size) ctx.imageSmoothingQuality = "high";
	const last = Math.max(0, planner.frames - 1);
	const late = job.faults?.late_frames ?? 0;
	const tables = new Map<string, Lut3D>();
	// one policy with the preview (loadLut): a table that cannot be read is drawn without, and reported
	const unreadableLuts: { path: string; reason: string }[] = [];
	for (const [path, file] of Object.entries(job.luts ?? {})) {
		const loaded = await loadLut(path, () => host.read(file));
		if ("lut" in loaded) tables.set(path, loaded.lut);
		else unreadableLuts.push({ path, reason: loaded.reason });
	}
	const options: DrawOptions = {
		luts: (path) => tables.get(path),
		...(job.faults?.shift_x ? { shiftX: job.faults.shift_x } : {}),
		...(job.faults?.ignore_alpha ? { ignoreAlpha: true } : {}),
	};
	// a context of its own: measuring sets `font`, which must not leak into the drawing one
	const measure = job.boxes
		? canvasMeasure(new OffscreenCanvas(1, 1).getContext("2d"))
		: undefined;
	const boxes: SegmentBounds[][] = [];
	const t0 = performance.now();
	let done = 0;
	const stages = { decode: 0, draw: 0, readback: 0, encode: 0 };
	const native: PageResult["native"] = {
		attempted: 0,
		rendered: 0,
		fallback: 0,
		selected: 0,
		validation_matches: 0,
		validation_mismatches: 0,
		reader_sessions_created: 0,
		reader_sessions_reused: 0,
		reader_frames_decoded: 0,
		reader_frames_skipped: 0,
		reader_seeks: 0,
		fallback_reasons: {},
		validation_min_psnr_db: null,
		validation_max_mean_abs: 0,
		validation_raw_mismatches: 0,
		validation_tolerated_matches: 0,
		validation_max_mean_abs_channels: [0, 0, 0, 0],
		validation_first_browser_rgba: null,
		validation_first_native_rgba: null,
		file_handoffs: 0,
	};
	// The loop can have two writes in transit and the next canvas readback in hand. Allow that
	// Keep a few RGBA buffers in flight so the renderer can draw/read the next frame while FFmpeg consumes the pipe.
	// Cap memory at 48 MiB and keep 4K surfaces at depth 1 to avoid swapping.
	const limit = 3 * W * H * 4 <= 48 * 1024 * 1024 ? 3 : 1;
	const nativeIpcSafe = W * H * 4 <= 16 * 1024 * 1024;
	const handoffs: Promise<{ ok: true } | { ok: false; error: unknown }>[] = [];
	let activeCacheKey: RenderCacheKey | undefined;
	let activeCacheLeader = false;
	let activeCachePublished = false;
	const cancelActiveCache = async () => {
		if (
			activeCacheLeader &&
			!activeCachePublished &&
			activeCacheKey &&
			host.cacheCancel
		) {
			try {
				await host.cacheCancel(activeCacheKey);
			} catch {
				// Cache cleanup is best effort and must not replace the Chromium fallback.
			}
		}
		activeCacheKey = undefined;
		activeCacheLeader = false;
		activeCachePublished = false;
	};
	const queueFrame = async (rgba: ArrayBuffer) => {
		if (handoffs.length === limit) await finishHandoff();
		handoffs.push(
			host.frame(rgba).then(
				() => ({ ok: true as const }),
				(error: unknown) => ({ ok: false as const, error }),
			),
		);
		return Promise.resolve();
	};
	const handoffFile = async (file: string): Promise<boolean> => {
		if (!host.frameFile) return false;
		const started = performance.now();
		try {
			await host.frameFile(file);
			stages.encode += performance.now() - started;
			done++;
			host.progress(done, job.frames.length);
			return true;
		} catch {
			stages.encode += performance.now() - started;
			return false;
		}
	};
	const nativeSolidValidated = new Set<string>();
	const finishHandoff = async () => {
		const handoff = handoffs.shift();
		if (!handoff) return;
		const waiting = performance.now();
		const result = await handoff;
		stages.encode += performance.now() - waiting;
		if (!result.ok) throw result.error;
		done++;
		host.progress(done, job.frames.length);
	};
	try {
		for (const k of job.frames) {
			const planned = planner.frame(Math.min(last, k + late));
			// from the plan in document units, not the scaled one
			if (measure)
				boxes.push(
					segmentBoxes(planned, measure).map((box) => {
						const r = boundsOf(box);
						return {
							segment_id: box.segment_id,
							left: Math.round(r.x),
							top: Math.round(r.y),
							right: Math.round(r.x + r.w),
							bottom: Math.round(r.y + r.h),
						};
					}),
				);
			const plan = job.size ? scalePlan(planned, W, H) : planned;
			const renderPlan = removeFullyCoveredClips(plan).plan;
			const prerender = prerenderIdentity(plan);
			const nativePlan = solidRasterPlan(renderPlan, {
				imagePath: (source) =>
					job.sources[source]?.kind === "image"
						? job.sources[source]?.file
						: undefined,
				videoPath: (source) =>
					job.native_video === true && job.sources[source]?.kind === "video"
						? job.sources[source]?.file
						: undefined,
			});
			const nativeValidationKey = nativePlan
				? JSON.stringify(nativePlan)
				: undefined;
			// Exact native pixels and Chromium fallback pixels share the same cache contract.
			// An unvalidated native candidate is never published under a native identity.
			const cacheKey = job.render_cache
				? {
						document_revision: job.render_cache.document_revision,
						plan_hash: hashPlan(renderPlan),
						frame: k,
						source_fingerprint: sourceFingerprint(job.doc, plan),
						font_fingerprint: job.render_cache.font_fingerprint,
						lut_fingerprint: job.render_cache.lut_fingerprint,
						...prerender,
						draw_width: W,
						draw_height: H,
						fps: `${job.doc.canvas.fps.num}/${job.doc.canvas.fps.den}`,
						color_mode: "bt709",
						alpha_mode: alpha ? "rgba" : "opaque",
						renderer_version: job.render_cache.renderer_version,
						backend: renderBackendForNativePlan(false),
					}
				: undefined;
			const cached =
				cacheKey && host.cacheReserve
					? await host.cacheReserve(cacheKey)
					: undefined;
			activeCacheKey = cacheKey;
			activeCacheLeader = Boolean(
				cached && cached.status === "leader" && !cached.cache_hit,
			);
			activeCachePublished = false;
			if (cached?.cache_hit && cached.payload) {
				const cachedBuffer = frameBufferOf(cached.payload);
				if (cachedBuffer.byteLength === W * H * 4) {
					await queueFrame(cachedBuffer);
					await cancelActiveCache();
					continue;
				}
			}
			let nativeResult: RenderCacheHit | undefined;
			let nativeSkipped = false;
			if (nativePlan && host.renderSolid) {
				native.attempted++;
				if (!nativeIpcSafe) {
					if (host.renderSolidFile)
						nativeResult = await host.renderSolidFile(nativePlan);
					else {
						nativeSkipped = true;
						native.fallback++;
						native.fallback_reasons.native_ipc_payload_too_large =
							(native.fallback_reasons.native_ipc_payload_too_large ?? 0) + 1;
					}
				} else nativeResult = await host.renderSolid(nativePlan);
				const reader = nativeResult?.video_reader;
				if (reader) {
					native.reader_sessions_created = reader.sessions_created;
					native.reader_sessions_reused = reader.sessions_reused;
					native.reader_frames_decoded = reader.frames_decoded;
					native.reader_frames_skipped = reader.frames_skipped;
					native.reader_seeks = reader.seeks;
				}
			}
			if (nativePlan && host.renderSolid && !nativeSkipped) {
				if (
					nativeResult?.status === "rendered" &&
					(nativeResult.payload || nativeResult.payload_path)
				)
					native.rendered++;
				else {
					native.fallback++;
					const reason =
						nativeResult?.error ?? nativeResult?.status ?? "missing_result";
					native.fallback_reasons[reason] =
						(native.fallback_reasons[reason] ?? 0) + 1;
				}
			}
			const nativeBuffer =
				nativeResult?.status === "rendered" && nativeResult.payload
					? frameBufferOf(nativeResult.payload)
					: undefined;
			if (
				nativeBuffer &&
				nativeValidationKey &&
				nativeSolidValidated.has(nativeValidationKey)
			) {
				if (cacheKey && host.cachePublish)
					await host.cachePublish(cacheKey, nativeBuffer);
				await queueFrame(nativeBuffer);
				continue;
			}
			const a = performance.now();
			const pictures = await preparePictures(
				plan,
				await streams.forPlan(plan),
				streamKey,
			);
			const b = performance.now();
			drawPlan<Img>(ctx, plan, pictures, options);
			const c = performance.now();
			const px = ctx.getImageData(0, 0, W, H);
			const d = performance.now();
			stages.decode += b - a;
			stages.draw += c - b;
			stages.readback += d - c;
			let outputBuffer = px.data.buffer as ArrayBuffer;
			let nativeFilePixels: Uint8Array | undefined;
			if (nativeResult?.status === "rendered" && nativeResult.payload_path) {
				if (job.native_validation) {
					try {
						nativeFilePixels = await readNativeRgbaFile(
							host,
							nativeResult.payload_path,
							W * H * 4,
						);
					} catch {
						nativeFilePixels = undefined;
					}
					if (!nativeFilePixels) {
						native.fallback++;
						native.fallback_reasons.native_file_payload_invalid =
							(native.fallback_reasons.native_file_payload_invalid ?? 0) + 1;
						if (host.discardFile)
							await host.discardFile(nativeResult.payload_path);
					}
				}
			}
			const nativePixels = nativeBuffer ?? nativeFilePixels;
			if (
				nativeResult?.status === "rendered" &&
				nativeResult.payload_path &&
				!job.native_validation &&
				nativeValidationKey
			) {
				let nativeHash: string | undefined;
				if (host.hashFile) {
					try {
						nativeHash = await host.hashFile(nativeResult.payload_path);
					} catch {
						native.fallback_reasons.native_file_hash_failed =
							(native.fallback_reasons.native_file_hash_failed ?? 0) + 1;
					}
				}
				const browserHash = await sha256Hex(new Uint8Array(px.data.buffer));
				if (nativeHash === browserHash && host.frameFile) {
					native.validation_matches++;
					nativeSolidValidated.add(nativeValidationKey);
					if (await handoffFile(nativeResult.payload_path)) {
						native.file_handoffs++;
						native.selected++;
						continue;
					}
					if (host.discardFile)
						await host.discardFile(nativeResult.payload_path);
				}
				native.validation_mismatches++;
				native.fallback_reasons.native_file_hash_mismatch =
					(native.fallback_reasons.native_file_hash_mismatch ?? 0) + 1;
				if (host.discardFile) await host.discardFile(nativeResult.payload_path);
			}
			if (nativePixels && nativeValidationKey) {
				const browser = new Uint8Array(px.data.buffer);
				const nativeBytes = new Uint8Array(nativePixels);
				const parity = pixelParityMetrics(browser, nativeBytes);
				native.validation_min_psnr_db =
					native.validation_min_psnr_db === null
						? parity.psnr_db
						: Math.min(native.validation_min_psnr_db, parity.psnr_db);
				native.validation_max_mean_abs = Math.max(
					native.validation_max_mean_abs,
					parity.mean_abs,
				);
				const accepted = parity.equal;
				if (accepted) {
					nativeSolidValidated.add(nativeValidationKey);
					if (parity.equal) native.validation_matches++;
					else native.validation_tolerated_matches++;
					if (nativeResult?.payload_path && host.frameFile) {
						if (await handoffFile(nativeResult.payload_path)) {
							native.file_handoffs++;
							native.selected++;
							continue;
						}
						if (host.discardFile)
							await host.discardFile(nativeResult.payload_path);
					}
					outputBuffer =
						nativeBuffer ?? nativeFilePixels?.slice().buffer ?? outputBuffer;
					native.selected++;
				} else {
					native.validation_raw_mismatches++;
					native.validation_mismatches++;
					if (nativeResult?.payload_path && host.discardFile)
						await host.discardFile(nativeResult.payload_path);
				}
			}
			if (cacheKey && host.cachePublish) {
				activeCachePublished = await host.cachePublish(cacheKey, outputBuffer);
			}
			const dispatch = performance.now();
			await queueFrame(outputBuffer);
			stages.encode += performance.now() - dispatch;
			await cancelActiveCache();
		}
		while (handoffs.length) await finishHandoff();
	} finally {
		await cancelActiveCache();
		streams.closeAll();
	}
	return {
		...(measure ? { boxes } : {}),
		frames: done,
		ms: Math.round(performance.now() - t0),
		decoders: { ...streams.decoders },
		native,
		unreadable_luts: unreadableLuts,
		stages: {
			decode: Math.round(stages.decode),
			draw: Math.round(stages.draw),
			readback: Math.round(stages.readback),
			encode: Math.round(stages.encode),
		},
	};
}

// Only an error's message survives `executeJavaScript`, so the parts of the last failure wait here for main.cjs to ask
// for them (#2222).
const page = window as unknown as {
	fishcutRender: () => Promise<PageResult>;
	fishcutFailure?: ErrorBody;
};
page.fishcutRender = () =>
	run().catch((e: unknown) => {
		const error = plainError(e);
		page.fishcutFailure = failureOf(error, "render_failed");
		throw error;
	});
