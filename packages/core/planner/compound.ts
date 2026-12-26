// 복합 조각 (glossary, #1368): a 조각 whose asset owns an inner timeline (`Asset.timeline`). The planner draws the inner
// timeline at the inner time the outer 조각 maps to and lays the result over the outer placement (planner.ts). Sound,
// prefetch and the files an export opens read the inner 조각 through `expandCompounds`, which puts them on the outer
// time as extra tracks (README.md "복합 조각").
import {
	type Asset,
	COMPOUND_KIND,
	type Keyframe,
	type Segment,
	type Track,
	type VideoDocument,
} from "../document/index.ts";
import { fadeCurveBends, loudnessGain, segmentGain } from "./audio.ts";
import { clipColumn, onWholeUs } from "./keyframes.ts";
import type { DrawOp, Matrix, Rect } from "./plan.ts";
import {
	averageSpeed,
	compoundSourceParts,
	hasSpeedCurve,
	registerCompoundSource,
	sourceTime,
	sourceTimeExact,
} from "./speed.ts";
import { composeMatrix } from "./visual.ts";

/** Compound 조각 inside compound 조각 are drawn this deep at most (the validator already refuses a cycle). */
export const COMPOUND_DEPTH_MAX = 8;

const positive = (v: unknown): number | undefined =>
	typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;

/** Whether the document has a 복합 조각 asset with an inner timeline. */
export function hasCompounds(doc: VideoDocument): boolean {
	return doc.assets.some((a) => a.kind === COMPOUND_KIND && a.timeline);
}

/**
 * The inner timeline of a compound asset as a document: the outer document with the asset's inner canvas size and
 * the inner tracks. Asset lookups stay in the outer `assets` list (inner 조각 point at the document's assets).
 */
export function innerDocument(
	doc: VideoDocument,
	asset: Asset,
): VideoDocument | undefined {
	if (asset.kind !== COMPOUND_KIND || !asset.timeline) return undefined;
	return {
		...doc,
		canvas: {
			...doc.canvas,
			width: positive(asset.props.width) ?? doc.canvas.width,
			height: positive(asset.props.height) ?? doc.canvas.height,
		},
		tracks: asset.timeline.tracks,
	};
}

/**
 * An op the inner timeline drew, laid over the outer 조각: its matrix after `outer` (inner canvas px -> canvas px),
 * clipped to the inner canvas, its opacity times the outer 조각's, on the outer 조각's layer, under an id unique to
 * this outer 조각 (decoder streams are keyed by 조각 id). An op with its own clips keeps them inside the compound canvas clip.
 */
export function wrapInnerOp(
	op: DrawOp,
	outer: Matrix,
	inner: Rect,
	opacity: number,
	layer: number,
	outerId: string,
): DrawOp {
	// an op without a matrix of its own sits at the outer placement
	const lay = (m: Matrix | undefined): Matrix =>
		m ? composeMatrix(outer, m) : outer;
	const innerClips = op.world_clip
		? [
				{ rect: op.world_clip, matrix: lay(op.world_clip_matrix) },
				...(op.inner_clips ?? []).map((clip) => ({
					rect: clip.rect,
					matrix: lay(clip.matrix),
				})),
			]
		: undefined;
	const wrapped = {
		...op,
		world_clip: inner,
		world_clip_matrix: outer,
		...(innerClips ? { inner_clips: innerClips } : {}),
		layer,
		segment_id: `${outerId}/${op.segment_id}`,
		opacity: op.opacity * opacity,
		matrix: lay(op.matrix),
	} as DrawOp;
	if ("samples" in op && op.samples)
		(wrapped as { samples: unknown }).samples = op.samples.map((x) => ({
			...x,
			matrix: lay(x.matrix),
		}));
	return wrapped;
}

/**
 * The inner 조각 `u` on the outer time of the compound 조각 `s` (one constant speed: the outer source range over its
 * length), cut to the part of the inner timeline `s` plays. What it sounds like stays: its volume times the outer
 * one, its fades and its volume and speed keyframes cut at the trim edges (`clipColumn`) and scaled by the speed, its
 * pitch rule (the outer `keep_pitch: false` holds for the inside too). A fade the trim cuts into becomes volume
 * keyframes from where the cut leaves it. Undefined when `s` does not play any of `u`.
 */
export function mapInnerSegment(s: Segment, u: Segment): Segment | undefined {
	if (!s.source) return undefined;
	const speed = averageSpeed(s);
	if (!(speed > 0)) return undefined;
	const inUs = sourceTimeExact(s, 0);
	const uEnd = u.at_us + u.duration_us;
	const a = Math.max(u.at_us, inUs);
	const b = Math.min(uEnd, sourceTimeExact(s, s.duration_us));
	if (b <= a) return undefined;
	const at = s.at_us + Math.round((a - inUs) / speed);
	const end = Math.min(
		s.at_us + s.duration_us,
		s.at_us + Math.round((b - inUs) / speed),
	);
	if (end <= at) return undefined;
	const duration = end - at;
	// inner-local span the outer 조각 plays, and inner-local -> new local time
	const lo = a - u.at_us;
	const hi = b - u.at_us;
	const toLocal = (k: Keyframe): Keyframe => ({
		...k,
		at_us: Math.min(duration, k.at_us / speed),
	});
	const outerVolume = Number(s.props.volume ?? 1);
	const fadeIn = Number(u.props.fade_in_us ?? 0);
	const fadeOut = Number(u.props.fade_out_us ?? 0);
	const outStart = u.duration_us - fadeOut;
	const cutIn = lo < fadeIn && (lo > 0 || hi < fadeIn);
	const cutOut = hi > outStart && (lo > outStart || hi < u.duration_us);
	const props: { [k: string]: unknown } = {
		...u.props,
		volume: Number(u.props.volume ?? 1) * outerVolume,
	};
	delete props.fade_in_us;
	delete props.fade_out_us;
	const columns: { [prop: string]: readonly Keyframe[] } = {};
	const speedColumn = u.keyframes?.speed;
	if (speedColumn && speedColumn.length > 0)
		columns.speed = onWholeUs(clipColumn(speedColumn, lo, hi).map(toLocal));
	if (cutIn || cutOut) {
		// the gain along the kept span as volume keyframes, exact at every bend (fade ends, keyframes, edges); between
		// two bends the planner draws a straight line as it does for the inner 조각 itself (audio.ts)
		const times = new Set([
			lo,
			hi,
			...fadeCurveBends(u).filter((t) => t > lo && t < hi),
		]);
		if (fadeIn > 0 && fadeIn > lo && fadeIn < hi) times.add(fadeIn);
		if (fadeOut > 0 && outStart > lo && outStart < hi) times.add(outStart);
		for (const k of u.keyframes?.volume ?? [])
			if (k.at_us > lo && k.at_us < hi) times.add(k.at_us);
		columns.volume = onWholeUs(
			[...times]
				.sort((x, y) => x - y)
				.map((t) =>
					toLocal({
						at_us: t - lo,
						// 음량 맞춤 stays a prop of its own (the planner multiplies it in), so it is not in the column
						value: (segmentGain(u, t) / loudnessGain(u)) * outerVolume,
						interp: "linear",
					}),
				),
		);
	} else {
		if (fadeIn > 0 && lo === 0)
			props.fade_in_us = Math.min(duration, Math.round(fadeIn / speed));
		if (fadeOut > 0 && hi === u.duration_us)
			props.fade_out_us = Math.min(duration, Math.round(fadeOut / speed));
		const vol = u.keyframes?.volume;
		if (vol && vol.length > 0)
			columns.volume = onWholeUs(
				clipColumn(vol, lo, hi).map((k) =>
					toLocal({ ...k, value: k.value * outerVolume }),
				),
			);
	}
	if (s.props.keep_pitch === false) props.keep_pitch = false;
	const {
		keyframes: _k,
		source: _s,
		source_clock: _clock,
		anchors: _a,
		...rest
	} = u;
	const mapped: Segment = {
		...rest,
		id: `${s.id}/${u.id}`,
		at_us: at,
		duration_us: duration,
		...(u.source
			? {
					source: {
						in_us: sourceTime(u, lo),
						out_us: sourceTime(u, hi),
					},
				}
			: {}),
		props: props as Segment["props"],
		...(Object.keys(columns).length > 0 ? { keyframes: columns } : {}),
	};
	if (u.source) {
		// These segments exist only in the planner. Compose the actual clocks instead of deriving a
		// new slope or speed curve from the rounded ends of the intersection.
		const offset = at - s.at_us;
		registerCompoundSource(mapped, {
			parts: [
				...(compoundSourceParts(s) ?? [s]),
				...(compoundSourceParts(u) ?? [u]),
			],
			exact: (t) =>
				sourceTimeExact(u, sourceTimeExact(s, offset + t) - u.at_us),
			rounded: (t) => sourceTime(u, sourceTime(s, offset + t) - u.at_us),
			speed: speed * averageSpeed(u),
			curved: hasSpeedCurve(u),
		});
	}
	return mapped;
}

/**
 * The document with every compound 조각's inner 조각 on the outer time, as extra tracks after the document's own
 * (one per outer 조각 and inner track, nested compounds flattened the same way). The compound 조각 stay; their asset
 * draws and sounds nothing by itself. Sound (audio.ts), prefetch and the files an export opens read this view; the
 * picture is drawn nested (planner.ts). The same document object comes back when there is no compound 조각.
 */
export function expandCompounds(doc: VideoDocument): VideoDocument {
	if (!hasCompounds(doc)) return doc;
	const extra = expandedTracks(doc, doc.tracks, 0);
	if (extra.length === 0) return doc;
	let layer = Math.max(
		0,
		...doc.tracks.map((t) => (t.type === "visual" ? (t.layer ?? 0) : 0)),
	);
	return {
		...doc,
		tracks: [
			...doc.tracks,
			...extra.map((t) => (t.type === "visual" ? { ...t, layer: ++layer } : t)),
		],
	};
}

function expandedTracks(
	doc: VideoDocument,
	tracks: readonly Track[],
	depth: number,
): Track[] {
	if (depth >= COMPOUND_DEPTH_MAX) return [];
	const assets = new Map(doc.assets.map((a) => [a.id, a]));
	const out: Track[] = [];
	for (const t of tracks)
		for (const s of t.segments) {
			if (s.disabled) continue;
			const asset = assets.get(s.asset_id);
			const inner = asset ? innerDocument(doc, asset) : undefined;
			if (!inner) continue;
			const innerTracks = [
				...inner.tracks,
				...expandedTracks(inner, inner.tracks, depth + 1),
			];
			for (const u of innerTracks) {
				const segments: Segment[] = [];
				for (const x of u.segments) {
					if (x.disabled) continue;
					const m = mapInnerSegment(s, x);
					if (m) segments.push(m);
				}
				if (segments.length === 0) continue;
				const { main: _m, ...rest } = u;
				out.push({
					...rest,
					id: `${t.id}/${s.id}/${u.id}`,
					muted: t.muted || u.muted,
					hidden: t.hidden || u.hidden,
					segments,
				});
			}
		}
	return out;
}
