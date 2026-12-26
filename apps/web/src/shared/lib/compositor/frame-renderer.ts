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

export interface FrameRendererOptions {
	canvas: HTMLCanvasElement;
	/** URL the daemon serves an asset's file at. */
	mediaUrl(assetId: string): string;
	/** URL the daemon serves a colour lookup file at (the path is relative to CapCut's User Data folder). */
	lutUrl?(path: string): string;
	onDrawn?(frame: DrawnFrame): void;
	onError?(error: unknown): void;
	/** A colour lookup the daemon cannot give or that cannot be decoded: its 조각 is drawn without the filter. */
	onLutMissing?(path: string, reason: string): void;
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

export class FrameRenderer {
	#planner: Planner | undefined;
	#fontsReady: Promise<void> | undefined;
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
	): void {
		this.#fontsReady = fontsReady;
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
					: openVideoSource(url, controller.signal);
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
		const pictures = new Map<string, Picture>();
		const used = new Map<PictureSource, number>();
		const slots = new Map<string, number>();
		const active = new Set<string>();
		try {
			await Promise.all(
				pictureRequests(plan).map(
					async ({ source: id, segment, sourceUs: at }) => {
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
					},
				),
			);
		} catch (error) {
			if (
				this.#planner !== planner ||
				planner.document !== document ||
				this.#disposed
			)
				return undefined;
			throw error;
		}
		if (
			aborted() ||
			this.#planner !== planner ||
			planner.document !== document ||
			this.#disposed
		)
			return undefined; // the document changed meanwhile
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
		)
			return undefined; // the document changed while the tables came in
		drawPlan<Picture>(
			this.#ctx,
			plan,
			(source, frame, segment, sourceUs) => {
				const p = pictures.get(pictureKey(source, segment, sourceUs));
				if (!p)
					throw new Error(`프레임 ${frame}에 그릴 그림이 없습니다: ${source}`);
				return p;
			},
			{ luts: (p) => tables.get(p) },
		);
		for (const [source, at] of used) source.release(at);
		// Keep the original one-stream cache per asset, but retire no-longer-concurrent slots after drawing.
		for (const [key, entry] of this.#sources)
			if (entry.slot > 0 && !active.has(key)) this.#retire(key, entry.source);
		this.#lastDrawn = k;
		return {
			frame: k,
			time_us: plan.time_us,
			plan_hash: hashPlan(plan),
			ms: performance.now() - started,
			plan,
			document,
		};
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
