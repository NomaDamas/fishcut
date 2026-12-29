// The preview compositor in the page: the core planner turns the document into a frame plan, the sources decode
// the pictures the plan names, and core's drawPlan draws it on the canvas. Export (F8) draws the same plan with
// the same drawPlan; this file only adds decoding and scheduling for an on-screen canvas.
//
// Requests coalesce: while a frame is being decoded and drawn, newer requests replace each other and only the
// last one is drawn next. Playback therefore drops frames instead of falling behind.
import { isCapCutPhoto } from "@fishcut/core/capcut/photo-source";
import {
	drawPlan,
	type Lut3D,
	lutPaths,
	pictureKey,
	pictureRequests,
	prerenderIdentity,
	removeFullyCoveredClips,
	renderBackendForNativePlan,
	type SolidRasterPlan,
	solidRasterPlan,
} from "@fishcut/core/compositor";
import type { Asset, VideoDocument } from "@fishcut/core/document";
import {
	type FramePlan,
	hashPlan,
	Planner,
	type TextTable,
	tableLayouter,
} from "@fishcut/core/planner";
import { LutCache } from "./lut-cache.ts";
import { checkPreviewAbort, waitForPreview } from "./preview-wait.ts";
import {
	ImageSource,
	MediaMissingError,
	openVideoSource,
	type Picture,
	type PictureSource,
} from "./sources.ts";

export interface DrawnFrame {
	frame: number;
	time_us: number;
	/** hashPlan of the plan that was drawn (the same hash the core planner gives for that frame). */
	plan_hash: string;
	ms: number;
	/** The plan that was drawn: the preview reads where each segment landed from it (picking, selection box). */
	plan: FramePlan;
	/** The document snapshot the plan was made from. */
	document: VideoDocument;
}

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

export interface RenderCacheResult {
	enabled: boolean;
	status: string;
	cache_hit: boolean;
	payload: Uint8Array | null;
}

/** Whose frames a cache entry holds. It comes with the document: an edit changes it, and the renderer stays. */
export interface DocumentIdentity {
	/** Committed project revision. It prevents a cache entry from crossing edits with an unchanged frame plan. */
	revision: string | undefined;
	/** Identity of the fonts resolved for this document. */
	fonts: string;
}

export interface FrameRendererOptions {
	canvas: HTMLCanvasElement;
	/** URL the daemon serves an asset's file at. */
	mediaUrl(assetId: string): string;
	/** Optional media byte chunk for remote or mobile previews. Desktop keeps the 4 MiB default. */
	rangeChunkBytes?: number;
	/** URL the daemon serves a colour lookup file at (the path is relative to CapCut's User Data folder). */
	lutUrl?(path: string): string;
	onDrawn?(frame: DrawnFrame): void;
	onError?(error: unknown): void;
	/** A colour lookup the daemon cannot give or that cannot be decoded: its 조각 is drawn without the filter. */
	onLutMissing?(path: string, reason: string): void;
	/** Optional daemon-owned cache hook. Chromium drawing remains the fallback when it is absent or unavailable. */
	renderCache?(request: {
		op: "reserve" | "publish" | "cancel";
		key: RenderCacheKey;
		payload?: Uint8Array;
	}): Promise<RenderCacheResult>;
	renderSolid?(plan: SolidRasterPlan): Promise<RenderCacheResult>;
}

/** Identity of an asset's bytes: a new file under the same id needs a new source. */
function sourceKey(m: Asset, slot = 0): string {
	return JSON.stringify([
		m.id,
		m.source?.root,
		m.source?.path,
		m.source?.sha256,
		m.kind === "image" ? isCapCutPhoto(m) : slot,
	]);
}

function sourceFingerprint(
	assets: ReadonlyMap<string, Asset>,
	ids: readonly string[],
): string {
	return JSON.stringify(
		[...new Set(ids)].sort().map((id) => {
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

function lutFingerprint(
	paths: readonly string[],
	lutUrl?: (path: string) => string,
): string {
	return JSON.stringify(
		[...new Set(paths)].sort().map((path) => [path, lutUrl?.(path) ?? ""]),
	);
}

export class FrameRenderer {
	#planner: Planner | undefined;
	#fontsReady: Promise<void> | undefined;
	#identity: DocumentIdentity | undefined;
	/**
	 * The daemon keeps no frames, as in every install without a native worker (#2558), or could not be asked. Asking again
	 * would hold each frame for one more answer, so this renderer draws as if it had no cache (#2973).
	 */
	#cacheOff = false;
	#nativeSolidValidated = new Set<string>();
	/** Immutable for one document snapshot; draw captures it alongside that snapshot's planner. */
	#assets: ReadonlyMap<string, Asset> = new Map();
	#assetDocument: VideoDocument | undefined;
	/** One object for the planner's whole life; a new table replaces its contents. */
	readonly #table: TextTable = {};
	readonly #sources = new Map<
		string,
		{
			base: string;
			slot: number;
			source: Promise<PictureSource>;
			missing?: boolean;
			controller: AbortController;
		}
	>();
	/** Colour lookup tables by document path; a table the daemon cannot give is undefined (the op draws unfiltered). */
	readonly #luts: LutCache;
	#drawTail: Promise<void> | undefined;
	#generation = 0;
	#cancelDraw: (() => void) | undefined;
	readonly #ctx: CanvasRenderingContext2D;
	#wanted: number | undefined;
	#readyWaiters = new Set<{
		frame: number;
		resolve(): void;
		reject(reason: unknown): void;
	}>();
	#drawingFrame?: number;
	#busy = false;
	#lastDrawn: number | undefined;
	#disposed = false;

	constructor(private readonly options: FrameRendererOptions) {
		const ctx = options.canvas.getContext("2d", { alpha: false });
		if (!ctx) throw new Error("the preview canvas has no 2d context");
		this.#ctx = ctx;
		this.#luts = new LutCache(
			(path) => options.lutUrl?.(path) ?? "",
			(path, reason) => options.onLutMissing?.(path, reason),
		);
	}

	get planner(): Planner | undefined {
		return this.#planner;
	}

	/** Number of frames of the document (0 when empty or not loaded). */
	get frames(): number {
		return this.#planner?.frames ?? 0;
	}

	/** A new document from the daemon (and the text layouts made for it). Redraws the last frame. */
	setDocument(
		doc: VideoDocument,
		table: TextTable,
		fontsReady?: Promise<void>,
		identity?: DocumentIdentity,
	): void {
		this.#fontsReady = fontsReady;
		this.#identity = identity;
		this.#generation++;
		this.#cancelWaiters();
		this.#cancelDraw?.();
		for (const key of Object.keys(this.#table)) delete this.#table[key];
		Object.assign(this.#table, table);
		const { width, height } = doc.canvas;
		if (this.options.canvas.width !== width) this.options.canvas.width = width;
		if (this.options.canvas.height !== height)
			this.options.canvas.height = height;
		// A refetched document shares no objects with the last one, so the segment map is built anew.
		this.#planner = new Planner(doc, { text: tableLayouter(this.#table) });
		if (this.#assetDocument !== doc) this.#luts.reset();
		this.#assets = new Map(doc.assets.map((m) => [m.id, m]));
		this.#assetDocument = doc;
		const live = new Set(doc.assets.map((m) => sourceKey(m)));
		for (const [key, entry] of this.#sources)
			if (!live.has(entry.base)) this.#retire(key, entry.source);
		const again = this.#wanted ?? this.#lastDrawn;
		this.#lastDrawn = undefined;
		this.#nativeSolidValidated.clear();
		if (again !== undefined) this.request(again);
	}

	/** Frame shown at timeline time t (the last frame at or after the end). */
	frameAt(timeUs: number): number {
		const p = this.#planner;
		if (!p || p.frames === 0) return 0;
		return Math.min(p.frameAt(timeUs), p.frames - 1);
	}

	/** Ask for frame k to be drawn; returns at once, `onDrawn` reports it. */
	request(frame: number): void {
		if (frame === this.#lastDrawn && !this.#busy) return;
		this.#wanted = frame;
		if (!this.#busy) void this.#pump();
	}

	/** Join the render pump so preparation never queues a duplicate decode or stale direct draw. */
	async requestReady(frame: number, signal: AbortSignal): Promise<void> {
		checkPreviewAbort(signal);
		if (!this.#planner || this.#disposed)
			throw new Error("미리보기 문서가 준비되지 않았습니다.");
		if (
			this.#lastDrawn === frame &&
			!this.#busy &&
			this.#assetDocument === this.#planner.document
		)
			return;
		let detach = () => {};
		// A change of playhead during a cold seek supersedes the still-unpainted
		// passive frame. Do not change the coalescing policy of ordinary playback.
		if (this.#drawingFrame !== undefined && this.#drawingFrame !== frame)
			this.#cancelDraw?.();
		const promise = new Promise<void>((resolve, reject) => {
			const waiter = { frame, resolve, reject };
			this.#readyWaiters.add(waiter);
			detach = () => this.#readyWaiters.delete(waiter);
		});
		this.request(frame);
		try {
			await waitForPreview(promise, signal, 12_000);
		} catch (error) {
			if (
				!signal.aborted &&
				error instanceof DOMException &&
				error.name === "TimeoutError"
			)
				this.#cancelDraw?.();
			throw error;
		} finally {
			detach();
		}
	}
	#cancelWaiters(): void {
		for (const waiter of this.#readyWaiters)
			waiter.reject(
				new DOMException("미리보기 문서가 변경되었습니다.", "AbortError"),
			);
		this.#readyWaiters.clear();
	}

	#frameReady(frame: number): void {
		for (const waiter of this.#readyWaiters)
			if (waiter.frame === frame) waiter.resolve();
	}

	async #pump(): Promise<void> {
		this.#busy = true;
		try {
			while (this.#wanted !== undefined && !this.#disposed) {
				const k = this.#wanted;
				this.#wanted = undefined;
				if (k === this.#lastDrawn) {
					this.#frameReady(k);
					continue;
				}
				try {
					this.#drawingFrame = k;
					const drawn = await this.draw(k);
					if (drawn) {
						this.options.onDrawn?.(drawn);
						this.#frameReady(k);
					}
				} catch (error) {
					for (const waiter of this.#readyWaiters)
						if (waiter.frame === k) waiter.reject(error);
					this.options.onError?.(error);
				} finally {
					this.#drawingFrame = undefined;
				}
			}
		} finally {
			this.#busy = false;
		}
	}

	#source(m: Asset, slot: number): Promise<PictureSource> {
		const key = sourceKey(m, slot);
		let s = this.#sources.get(key)?.source;
		if (!s) {
			const url = this.options.mediaUrl(m.id);
			const controller = new AbortController();
			s =
				m.kind === "image"
					? Promise.resolve(
							new ImageSource(url, isCapCutPhoto(m), controller.signal),
						)
					: openVideoSource(url, controller.signal, {
							rangeChunkBytes: this.options.rangeChunkBytes,
						});
			// A failed open is retried on the next frame rather than cached, except a file the daemon does not have
			// (404): that stays failed until the document's asset changes (a relink gives it a new key), so a missing
			// clip is not asked for again on every frame of playback.
			s.catch((e) => {
				const entry = this.#sources.get(key);
				if (!entry || entry.source !== s) return;
				if (e instanceof MediaMissingError) entry.missing = true;
				else this.#sources.delete(key);
			});
			this.#sources.set(key, {
				base: sourceKey(m),
				slot,
				source: s,
				controller,
			});
		}
		return s;
	}

	#retire(
		key: string,
		source: Promise<PictureSource>,
		preserveMissing = false,
	): void {
		if (this.#sources.get(key)?.source !== source) return;
		if (preserveMissing && this.#sources.get(key)?.missing) return;
		this.#sources.get(key)?.controller.abort();
		this.#sources.delete(key);
		void source.then((s) => s.close()).catch(() => {});
	}

	/** Direct draws and the playback pump share one decoder lease at a time. */
	draw(k: number): Promise<DrawnFrame | undefined> {
		const generation = this.#generation;
		const run = () =>
			generation === this.#generation
				? this.#draw(k)
				: Promise.resolve(undefined);
		const result = this.#drawTail ? this.#drawTail.then(run) : run();
		const tail = result.then(
			() => {},
			() => {},
		);
		this.#drawTail = tail;
		void tail.then(() => {
			if (this.#drawTail === tail) this.#drawTail = undefined;
		});
		return result;
	}

	async #draw(k: number): Promise<DrawnFrame | undefined> {
		const leases = new Map<string, Promise<PictureSource>>();
		let aborted = false;
		let cancel = () => {};
		const cancelled = new Promise<undefined>((resolve) => {
			cancel = () => {
				aborted = true;
				// Never lend a decoder still owned by obsolete work to the new document.
				for (const [key, source] of leases) this.#retire(key, source, true);
				resolve(undefined);
			};
		});
		this.#cancelDraw = cancel;
		try {
			return await Promise.race([
				this.#drawFrame(k, leases, () => aborted),
				cancelled,
			]);
		} catch (error) {
			cancel();
			throw error;
		} finally {
			if (this.#cancelDraw === cancel) this.#cancelDraw = undefined;
		}
	}

	/** Plans, decodes and draws frame k now. */
	async #drawFrame(
		k: number,
		leases: Map<string, Promise<PictureSource>>,
		aborted: () => boolean,
	): Promise<DrawnFrame | undefined> {
		if (this.#disposed) return undefined;
		const planner = this.#planner;
		if (!planner) return undefined;
		const started = performance.now();
		const fontsReady = this.#fontsReady;
		const plan = planner.frame(k);
		const document = planner.document;
		if (this.#assetDocument !== document) {
			this.#assets = new Map(document.assets.map((m) => [m.id, m]));
			this.#assetDocument = document;
			this.#luts.reset();
		}
		const assets = this.#assets;
		const planHash = hashPlan(plan);
		const framePictures = pictureRequests(plan);
		// made before anything is waited for: an edit meanwhile brings other files and fonts
		const cacheKey =
			this.options.renderCache && !this.#cacheOff
				? this.#cacheKey(plan, framePictures, document)
				: undefined;
		let reservation: RenderCacheResult | undefined;
		let nativeValidationKey: string | undefined;
		let nativePayload: Uint8Array | undefined;
		const { renderSolid } = this.options;
		if (renderSolid && !this.#cacheOff) {
			const nativePlan = solidRasterPlan(removeFullyCoveredClips(plan).plan);
			if (nativePlan) {
				nativeValidationKey = JSON.stringify(nativePlan);
				try {
					const native = await renderSolid(nativePlan);
					if (!native.enabled) this.#cacheOff = true;
					if (native.status === "rendered" && native.payload)
						nativePayload = native.payload;
				} catch {
					// Native solid rendering is an optimization. Chromium remains authoritative.
					this.#cacheOff = true;
				}
			}
		}
		const renderCache = this.#cacheOff ? undefined : this.options.renderCache;
		let reservationCancelled = false;
		let published = false;
		const cancelReservation = async () => {
			if (
				reservationCancelled ||
				published ||
				!renderCache ||
				!cacheKey ||
				!reservation?.enabled ||
				reservation.cache_hit ||
				reservation.status !== "leader"
			)
				return;
			reservationCancelled = true;
			try {
				await renderCache({ op: "cancel", key: cacheKey });
			} catch {
				// A cache cleanup failure must not break the Chromium frame.
			}
		};
		if (renderCache && cacheKey) {
			try {
				reservation = await renderCache({
					op: "reserve",
					key: cacheKey,
				});
				if (!reservation.enabled) this.#cacheOff = true;
				if (
					aborted() ||
					this.#planner !== planner ||
					planner.document !== document ||
					this.#disposed
				) {
					await cancelReservation();
					return undefined;
				}
				if (reservation.enabled && reservation.cache_hit) {
					const payload = reservation.payload;
					if (payload && this.#putCachedPixels(payload)) {
						this.#lastDrawn = k;
						return {
							frame: k,
							time_us: plan.time_us,
							plan_hash: planHash,
							ms: performance.now() - started,
							plan,
							document,
						};
					}
				}
			} catch {
				reservation = undefined;
				this.#cacheOff = true;
			}
		}
		if (
			nativePayload &&
			nativeValidationKey &&
			this.#nativeSolidValidated.has(nativeValidationKey) &&
			this.#putCachedPixels(nativePayload)
		) {
			if (
				renderCache &&
				cacheKey &&
				reservation?.enabled &&
				!reservation.cache_hit
			) {
				try {
					await renderCache({
						op: "publish",
						key: cacheKey,
						payload: nativePayload,
					});
					published = true;
				} catch {
					await cancelReservation();
				}
			}
			if (!published) await cancelReservation();
			this.#lastDrawn = k;
			return {
				frame: k,
				time_us: plan.time_us,
				plan_hash: planHash,
				ms: performance.now() - started,
				plan,
				document,
			};
		}
		const pictures = new Map<string, Picture>();
		const used = new Map<PictureSource, number>();
		const slots = new Map<string, number>();
		const active = new Set<string>();
		try {
			await Promise.all(
				framePictures.map(async ({ source: id, segment, sourceUs: at }) => {
					const m = assets.get(id);
					if (!m)
						throw new Error(`문서에 없는 에셋을 계획이 가리킵니다: ${id}`);
					const base = sourceKey(m);
					const slot = m.kind === "image" ? 0 : (slots.get(base) ?? 0);
					slots.set(base, slot + 1);
					active.add(sourceKey(m, slot));
					const pending = this.#source(m, slot);
					leases.set(sourceKey(m, slot), pending);
					const source = await pending;
					if (
						aborted() ||
						this.#disposed ||
						this.#planner !== planner ||
						planner.document !== document
					)
						return;
					pictures.set(pictureKey(id, segment, at), await source.picture(at));
					used.set(source, Math.min(used.get(source) ?? at, at));
				}),
			);
		} catch (error) {
			if (
				this.#planner !== planner ||
				planner.document !== document ||
				this.#disposed
			) {
				await cancelReservation();
				return undefined;
			}
			throw error;
		}
		if (
			aborted() ||
			this.#planner !== planner ||
			planner.document !== document ||
			this.#disposed
		) {
			await cancelReservation();
			return undefined; // the document changed meanwhile
		}
		// Decode in parallel with font loading, but never paint fallback glyphs.
		if (fontsReady) await fontsReady;
		const tables = new Map<string, Lut3D | undefined>();
		await Promise.all(
			lutPaths(plan).map(async (p) =>
				tables.set(
					p,
					this.options.lutUrl ? await this.#luts.get(p) : undefined,
				),
			),
		);
		if (
			aborted() ||
			this.#planner !== planner ||
			planner.document !== document ||
			this.#disposed
		) {
			await cancelReservation();
			return undefined; // the document changed while the tables came in
		}
		try {
			drawPlan<Picture>(
				this.#ctx,
				plan,
				(source, frame, segment, sourceUs) => {
					const p = pictures.get(pictureKey(source, segment, sourceUs));
					if (!p)
						throw new Error(
							`프레임 ${frame}에 그릴 그림이 없습니다: ${source}`,
						);
					return p;
				},
				{ luts: (p) => tables.get(p) },
			);
		} catch (error) {
			await cancelReservation();
			throw error;
		}
		const publish =
			renderCache && cacheKey && reservation?.enabled && !reservation.cache_hit
				? (payload: Uint8Array) =>
						renderCache({ op: "publish", key: cacheKey, payload })
				: undefined;
		// Reading a whole canvas back can cost more than drawing it, so only a frame that is kept or compared is read.
		const pixels = publish || nativePayload ? this.#pixels() : undefined;
		let payloadToPublish = pixels;
		if (nativePayload && nativeValidationKey && pixels) {
			if (
				pixels.length === nativePayload.length &&
				pixels.every((value, index) => value === nativePayload?.[index])
			) {
				this.#nativeSolidValidated.add(nativeValidationKey);
				payloadToPublish = nativePayload;
			}
		}
		if (publish) {
			try {
				if (payloadToPublish) {
					await publish(payloadToPublish);
					published = true;
				}
			} catch {
				// The native cache is an optimization. A failed publish never invalidates the Chromium frame.
			}
		}
		if (!published) await cancelReservation();
		for (const [source, at] of used) source.release(at);
		// Keep the original one-stream cache per asset, but retire no-longer-concurrent slots after drawing.
		for (const [key, entry] of this.#sources)
			if (entry.slot > 0 && !active.has(key)) this.#retire(key, entry.source);
		this.#lastDrawn = k;
		return {
			frame: k,
			time_us: plan.time_us,
			plan_hash: planHash,
			ms: performance.now() - started,
			plan,
			document,
		};
	}

	/** What the daemon keeps the frame under: everything its pixels come from. */
	#cacheKey(
		plan: FramePlan,
		pictures: readonly { source: string }[],
		document: VideoDocument,
	): RenderCacheKey {
		return {
			document_revision: this.#identity?.revision ?? document.id,
			plan_hash: hashPlan(removeFullyCoveredClips(plan).plan),
			frame: plan.frame,
			source_fingerprint: sourceFingerprint(
				this.#assets,
				pictures.map(({ source }) => source),
			),
			font_fingerprint: this.#identity?.fonts ?? "none",
			lut_fingerprint: lutFingerprint(lutPaths(plan), this.options.lutUrl),
			...prerenderIdentity(plan),
			draw_width: this.options.canvas.width,
			draw_height: this.options.canvas.height,
			fps: `${document.canvas.fps.num}/${document.canvas.fps.den}`,
			color_mode: "bt709",
			alpha_mode: "opaque",
			renderer_version: "web-compositor-v1",
			// Exact native pixels and Chromium fallback pixels share the same cache contract.
			// An unvalidated native candidate is never published under a native identity.
			backend: renderBackendForNativePlan(false),
		};
	}

	#pixels(): Uint8Array | undefined {
		if (!this.#ctx.getImageData) return undefined;
		try {
			return new Uint8Array(
				this.#ctx.getImageData(
					0,
					0,
					this.options.canvas.width,
					this.options.canvas.height,
				).data,
			);
		} catch {
			return undefined;
		}
	}

	#putCachedPixels(payload: Uint8Array): boolean {
		const width = this.options.canvas.width;
		const height = this.options.canvas.height;
		if (payload.byteLength !== width * height * 4) return false;
		try {
			const image = this.#ctx.createImageData(width, height);
			image.data.set(payload);
			this.#ctx.putImageData(image, 0, 0);
			return true;
		} catch {
			return false;
		}
	}

	dispose(): void {
		this.#disposed = true;
		this.#generation++;
		this.#cancelWaiters();
		this.#cancelDraw?.();
		for (const [key, entry] of this.#sources) this.#retire(key, entry.source);
		this.#sources.clear();
	}
}
