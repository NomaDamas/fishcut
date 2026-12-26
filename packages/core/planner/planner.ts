// The planner: document -> segment map -> per-frame draw plan + audio plan + prefetch list. Pure (no DOM, no
// clock, no randomness); it runs in the same process as the compositor. Preview and export ask the same
// planner for the same frames, so they draw the same plan.
import {
	type Asset,
	backdropAssetId,
	COMPOUND_KIND,
	type VideoDocument,
} from "../document/index.ts";
import { applySegmentLook } from "./adjust.ts";
import {
	type AudioActivity,
	type AudioDucking,
	planAudioActivity,
	planAudioBlock,
	sounds,
} from "./audio.ts";
import {
	COMPOUND_DEPTH_MAX,
	expandCompounds,
	hasCompounds,
	innerDocument,
	wrapInnerOp,
} from "./compound.ts";
import { EffectRegistry } from "./effects.ts";
import { applyPictureLook } from "./picture-look.ts";
import type {
	AudioBlockPlan,
	DrawOp,
	FramePlan,
	Matrix,
	PrefetchItem,
} from "./plan.ts";
import { SegmentMap } from "./segment-map.ts";
import { sourceTime } from "./speed.ts";
import {
	type TextBlock,
	type TextLayouter,
	type TextRequest,
	textKey,
} from "./text-layout.ts";
import { type Fps, frameAtUs, frameCount, frameStartUs } from "./time.ts";
import {
	composeMatrix,
	fitRect,
	placement,
	rotationAbout,
	VISUAL_PLANNERS,
	type VisualContext,
	type VisualKindPlanner,
} from "./visual.ts";

export interface PlannerOptions {
	/** Text layout (HarfBuzz in production: `createHarfBuzzLayouter`, or a table made by it). */
	text?: TextLayouter;
	effects?: EffectRegistry;
	visual?: readonly VisualKindPlanner[];
	/** Canvas colour under every layer. */
	background?: string;
	/** Audio sample rate of the plan and the mix. */
	sample_rate?: number;
	/** Derived BGM ducking shared by preview and export. */
	ducking?: AudioDucking;
}

const noText: TextLayouter = () => {
	throw new Error("the planner needs a text layouter for text segments");
};

/** Upper bound of cached text blocks before the cache is dropped (content-keyed, so dropping is safe). */
const TEXT_CACHE_MAX = 10_000;

export class Planner {
	private map: SegmentMap;
	/** The map sound and prefetch read: the same map, or the one with compound 조각's inner 조각 on the outer time. */
	private sound: SegmentMap;
	/** Inner timelines of compound assets, by asset object (documents are immutable). */
	private readonly inner = new WeakMap<
		Asset,
		{ outer: VideoDocument; doc: VideoDocument; map: SegmentMap }
	>();
	private assets = new Map<string, Asset>();
	private assetList: readonly Asset[] | undefined;
	private readonly visual = new Map<string, VisualKindPlanner>();
	private readonly effects: EffectRegistry;
	private readonly layouter: TextLayouter;
	private readonly textCache = new Map<string, TextBlock>();
	private readonly background: string;
	private readonly ducking: AudioDucking | undefined;
	readonly sample_rate: number;
	private hint = -1;

	constructor(doc: VideoDocument, options: PlannerOptions = {}) {
		this.map = SegmentMap.build(doc);
		this.sound = soundMap(doc, this.map);
		this.effects = options.effects ?? new EffectRegistry();
		this.layouter = options.text ?? noText;
		this.background = options.background ?? "#000000";
		this.ducking = options.ducking;
		this.sample_rate = options.sample_rate ?? 48_000;
		for (const v of options.visual ?? VISUAL_PLANNERS)
			this.visual.set(v.kind, v);
		this.syncAssets(doc);
	}

	get document(): VideoDocument {
		return this.map.document;
	}

	get segmentMap(): SegmentMap {
		return this.map;
	}

	get fps(): Fps {
		return this.map.document.canvas.fps;
	}

	/** Duration of the document, µs (end of the last segment). */
	get duration(): number {
		return this.map.duration;
	}

	get frames(): number {
		return frameCount(this.duration, this.fps);
	}

	/** Take a new document after an edit; only the intervals around `changedIds` are rebuilt. */
	update(doc: VideoDocument, changedIds: Iterable<string>): void {
		if (doc.canvas !== this.map.document.canvas)
			this.map = SegmentMap.build(doc);
		else this.map.update(doc, changedIds);
		this.sound = soundMap(doc, this.map);
		this.syncAssets(doc);
		this.hint = -1;
	}

	private syncAssets(doc: VideoDocument): void {
		if (doc.assets === this.assetList) return;
		this.assetList = doc.assets;
		this.assets = new Map(doc.assets.map((m) => [m.id, m]));
	}

	private assetOf = (id: string): Asset | undefined => this.assets.get(id);

	private layout = (r: TextRequest): TextBlock => {
		const key = textKey(r);
		const hit = this.textCache.get(key);
		if (hit) return hit;
		if (this.textCache.size >= TEXT_CACHE_MAX) this.textCache.clear();
		const block = this.layouter(r);
		this.textCache.set(key, block);
		return block;
	};

	/** Draw plan of output frame k (sampled at the frame's first microsecond). */
	frame(k: number): FramePlan {
		const doc = this.map.document;
		const fps = doc.canvas.fps;
		const time = frameStartUs(k, fps);
		const ops: DrawOp[] = [];
		const i = this.map.indexAt(time, this.hint);
		if (i >= 0) this.hint = i;
		this.drawTimeline(this.map, doc, time, i, ops, 0);
		return {
			width: doc.canvas.width,
			height: doc.canvas.height,
			frame: k,
			time_us: time,
			fps,
			background: this.background,
			ops,
		};
	}

	/** The ops of one timeline (the document's, or a compound's inner one) at `time`; `i` is the interval index. */
	private drawTimeline(
		map: SegmentMap,
		doc: VideoDocument,
		time: number,
		i: number,
		ops: DrawOp[],
		depth: number,
	): void {
		if (i < 0) return;
		const fps = doc.canvas.fps;
		const iv = map.intervals[i];
		for (const id of iv?.visual ?? []) {
			const p = map.placed(id);
			if (!p) continue;
			const track = map.track(p.track.id) ?? p.track;
			if (track.hidden) continue;
			const segment = p.segment;
			// 조각 끄기 (glossary): the segment stays on its track and is not drawn
			if (segment.disabled) continue;
			const asset = this.assets.get(segment.asset_id);
			if (!asset) continue;
			const c: VisualContext = {
				doc,
				segment,
				asset,
				layer: track.layer ?? 0,
				time,
				local: time - segment.at_us,
				fps,
				effects: this.effects,
				layout: this.layout,
			};
			if (asset.kind === COMPOUND_KIND) {
				this.drawCompound(c, ops, depth);
				continue;
			}
			const kind = this.visual.get(asset.kind);
			if (!kind) continue;
			const from = ops.length;
			kind.plan(c, ops);
			applySegmentLook(
				segment,
				c.local,
				ops,
				from,
				doc.canvas.width,
				doc.canvas.height,
			);
			applyPictureLook(c, kind, ops, from, this.assetOf);
		}
	}

	/**
	 * A 복합 조각: its inner timeline at the inner time the 조각 maps to (`sourceTime`, so trim and speed follow), drawn
	 * in inner canvas px and laid over the 조각's placement like a video frame of the inner canvas size (README.md).
	 */
	private drawCompound(c: VisualContext, ops: DrawOp[], depth: number): void {
		if (depth >= COMPOUND_DEPTH_MAX) return;
		const inner = this.innerOf(c.doc, c.asset);
		if (!inner) return;
		const p = placement(c);
		if (p.opacity <= 0) return;
		const { width: w, height: h } = inner.doc.canvas;
		const dst = fitRect(c, p, w, h);
		const place: Matrix = [dst.w / w, 0, 0, dst.h / h, dst.x, dst.y];
		const turn = rotationAbout(p.rotation, p.cx, p.cy, p.flip);
		const outer = turn ? composeMatrix(turn, place) : place;
		// a source end up to one frame past the inner length (#1330) holds the inner timeline's last moment, as a video
		// 조각 holds its file's last frame
		const length = inner.map.duration;
		const t = Math.min(sourceTime(c.segment, c.local), Math.max(0, length - 1));
		const drawn: DrawOp[] = [];
		this.drawTimeline(
			inner.map,
			inner.doc,
			t,
			inner.map.indexAt(t, -1),
			drawn,
			depth + 1,
		);
		const box = { x: 0, y: 0, w, h };
		for (const op of drawn)
			ops.push(wrapInnerOp(op, outer, box, p.opacity, c.layer, c.segment.id));
	}

	private innerOf(
		outer: VideoDocument,
		asset: Asset,
	): { doc: VideoDocument; map: SegmentMap } | undefined {
		const known = this.inner.get(asset);
		if (known && known.outer === outer) return known;
		const doc = innerDocument(outer, asset);
		if (!doc) return undefined;
		const made = { outer, doc, map: SegmentMap.build(doc) };
		this.inner.set(asset, made);
		return made;
	}

	/** Frame that contains timeline time t µs. */
	frameAt(t: number): number {
		return frameAtUs(t, this.fps);
	}

	/** Voices of audio samples [start, start + length) at `rate` (default the planner's rate). */
	audioBlock(
		start: number,
		length: number,
		rate = this.sample_rate,
	): AudioBlockPlan {
		return planAudioBlock(
			this.sound,
			this.assets,
			start,
			length,
			rate,
			this.ducking,
		);
	}

	/** Metadata-only audible sample ranges, relative to start; no speed-curve sample tessellation or PCM. */
	audioActivity(
		start: number,
		length: number,
		rate = this.sample_rate,
	): AudioActivity[] {
		return planAudioActivity(this.sound, this.assets, start, length, rate);
	}

	/**
	 * Assets and source ranges frames [from, from + count) need, in order of first use, so decoders can warm
	 * up before playback reaches them. Video assets list the source time of every frame they show (plus the
	 * audio they play); audio lists its playing range; images list no range.
	 */
	prefetch(from: number, count: number): PrefetchItem[] {
		const fps = this.fps;
		const t0 = frameStartUs(from, fps);
		const t1 = frameStartUs(from + count, fps);
		const items = new Map<string, PrefetchItem>();
		const seen = new Set<string>();
		for (const iv of this.sound.range(t0, t1))
			for (const id of [...iv.visual, ...iv.audio]) {
				if (seen.has(id)) continue;
				seen.add(id);
				const p = this.sound.placed(id);
				if (!p) continue;
				const track = this.sound.track(p.track.id) ?? p.track;
				const s = p.segment;
				if (s.disabled) continue;
				const m = this.assets.get(s.asset_id);
				if (!m || m.source === undefined) continue;
				const a = Math.max(t0, s.at_us);
				const b = Math.min(t1, s.at_us + s.duration_us);
				// First sampled frame at or after a.
				let first = a === 0 ? 0 : frameAtUs(a - 1, fps) + 1;
				first = Math.max(first, from);
				const drawn =
					track.type === "visual" &&
					!track.hidden &&
					frameStartUs(first, fps) < b;
				if (drawn && s.props.backdrop === "image") {
					const bg = backdropAssetId(s.props);
					const image = bg === undefined ? undefined : this.assets.get(bg);
					if (image?.kind === "image" && image.source) {
						const previous = items.get(image.id);
						items.set(image.id, {
							source: image.id,
							asset_kind: image.kind,
							first_frame: Math.min(first, previous?.first_frame ?? first),
							ranges: [],
						});
					}
				}
				const heard = !track.muted && sounds(m);
				if (!drawn && !heard) continue;
				const item = items.get(m.id) ?? {
					source: m.id,
					asset_kind: m.kind,
					first_frame: first,
					ranges: [],
				};
				item.first_frame = Math.min(item.first_frame, first);
				if (s.source) {
					const lo = sourceTime(s, a - s.at_us);
					const hi = sourceTime(s, b - s.at_us);
					item.ranges.push({
						in_us: Math.min(lo, hi),
						out_us: Math.max(lo, hi),
					});
				}
				items.set(m.id, item);
			}
		const out = [...items.values()];
		for (const it of out) it.ranges = mergeRanges(it.ranges);
		return out.sort(
			(x, y) => x.first_frame - y.first_frame || (x.source < y.source ? -1 : 1),
		);
	}
}

/** The map sound and prefetch read: `map` itself without compound 조각, else the expanded view (compound.ts). */
function soundMap(doc: VideoDocument, map: SegmentMap): SegmentMap {
	return hasCompounds(doc) ? SegmentMap.build(expandCompounds(doc)) : map;
}

function mergeRanges(r: { in_us: number; out_us: number }[]) {
	const sorted = [...r].sort((a, b) => a.in_us - b.in_us);
	const out: { in_us: number; out_us: number }[] = [];
	for (const x of sorted) {
		const last = out[out.length - 1];
		if (last && x.in_us <= last.out_us)
			last.out_us = Math.max(last.out_us, x.out_us);
		else out.push({ ...x });
	}
	return out;
}

/** 64-bit FNV-1a of the canonical JSON of a plan, hex. Same input, same hash (determinism checks). */
export function hashPlan(value: unknown): string {
	const text = JSON.stringify(value, (_k, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(
					Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
				)
			: v,
	);
	// FNV's prime is 2^40 + 435. Two unsigned words preserve modulo-2^64 arithmetic
	// without allocating BigInts for every UTF-16 code unit. lo * 435 is below 2^41,
	// so Number represents the product and its carry exactly.
	let hi = 0xcbf29ce4;
	let lo = 0x84222325;
	for (let i = 0; i < text.length; i++) {
		lo = (lo ^ text.charCodeAt(i)) >>> 0;
		const product = lo * 435;
		hi =
			(Math.imul(hi, 435) +
				Math.imul(lo, 256) +
				Math.floor(product / 0x100000000)) >>>
			0;
		lo = product >>> 0;
	}
	return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}
