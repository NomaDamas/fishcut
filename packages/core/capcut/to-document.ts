// CapCut draft -> core document (goal capcut-render row 5 part B). The table is docs/capcut/field-map.md; the shape of
// the `capcut` fields is packages/core/document/README.md "CapCut 초안과의 대응". The result is a valid document
// (validateDocument with the default kinds): a 조각 or asset the core cannot hold strictly becomes kind `capcut`.
import {
	clearInvalidBackdrops,
	isInvalidBackdropReference,
} from "../document/backdrop-repair.ts";
import {
	type Asset,
	CAPCUT_KIND,
	COMPOUND_KIND,
	DOCUMENT_VERSION,
	type Keyframe,
	type Props,
	type Segment,
	type Track,
	type ValidationError,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { VOLUME_MAX } from "../kinds/builtin.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { animationsOf } from "./animation.ts";
import { CAPCUT_CACHE_PROVIDER, inCapcutCache } from "./cache-place.ts";
import type { DraftFolder } from "./draft/draft-folder.ts";
import { jsonOf } from "./draft/draft-folder.ts";
import { CAPCUT_ID, projectIdOf } from "./ids.ts";
import { toJs } from "./json-lossless.ts";
import { draftLayers } from "./layers.ts";
import { LUT_ENTRY_TYPES, lookProps } from "./look.ts";
import {
	asInt,
	asObj,
	audioPropsOf,
	canvasOf,
	fontFileProps,
	isMainTrack,
	isObj,
	MAPPED_ASSET_PROPS,
	mappedSegmentProps,
	type Obj,
	readAudioFields,
	textOfContent,
	trackTypeOf,
	without,
} from "./mapping.ts";
import { keyframeFrame, keyframesOf, withColumns } from "./motion.ts";
import {
	bakedMotions,
	composeMotions,
	placementOf,
	resolveTracking,
	TRACKING_NOT_DRAWN,
} from "./motion-data.ts";
import {
	isNamespace,
	NAMESPACE_FILE,
	type Namespace,
	type NodeData,
} from "./namespace.ts";
import { pictureProps } from "./picture.ts";
import type { CacheCheck } from "./resources.ts";
import { reverseMedia, reverseUses } from "./reverse.ts";
import { nativeClockSignature } from "./source-clock.ts";
import { speedColumn } from "./speed-curve.ts";
import { type FontLookup, readText, TEXT_RULES } from "./text.ts";
import {
	AUDIO_PAN_NOT_READ,
	COMPOUND_NOT_READ,
	compoundVerdicts,
	isPanSet,
	isSpeedCurve,
	REVERSE_NOT_DRAWN,
	repeatedMaterialProblem,
	SPEED_CURVE_NOT_READ,
} from "./unmapped.ts";

export class DraftImportError extends Error {}

/** An overlap between two 조각 of a top-level track (a compound 조각's inner timeline has its own path). */
const TRACK_OVERLAP_PATH = /^tracks\[(\d+)\]\.segments\[\d+\]$/;
const OVERLAPS_NAMED = 10;

/** The validator's overlap errors with the track each one is on, as one line (the CLI embeds it in its own). */
function overlapImportError(
	tracks: readonly Track[],
	overlaps: readonly ValidationError[],
): DraftImportError {
	const named = overlaps.slice(0, OVERLAPS_NAMED).map((e) => {
		const track = tracks[Number(TRACK_OVERLAP_PATH.exec(e.path)?.[1])];
		const label = track
			? ` (track "${track.id}"${track.name ? `, name "${track.name}"` : ""})`
			: "";
		return `${e.path}${label}: ${e.message}`;
	});
	const rest = overlaps.length - named.length;
	return new DraftImportError(
		`the draft has overlapping 조각 on one track, which the core does not allow: ${named.join("; ")}${rest > 0 ? `; and ${rest} more` : ""}`,
	);
}

export interface MediaRef {
	readonly kind: "video" | "photo" | "audio";
	/** `path` of the material, exactly as the draft has it. */
	readonly path: string;
	readonly name: string;
	readonly draftRoot: string;
}
export interface MediaFile {
	/** Project-relative path of the file (root `project`). */
	readonly rel: string;
	readonly sha256: string;
	readonly bytes?: number;
	/** Pixel size of a picture file, for an entry that does not carry it (a sticker). */
	readonly width?: number;
	readonly height?: number;
	/** A video file whose picture carries alpha (media-check.ts `videoHasAlpha`). */
	readonly alpha?: boolean;
}
/** Finds the media file of a material. Undefined = the file is missing: the 조각 comes in as kind `capcut`. */
export type MediaResolver = (
	ref: MediaRef,
) => MediaFile | { readonly rejected: string } | undefined;

export interface ImportOptions {
	readonly media: MediaResolver;
	/**
	 * This Mac's CapCut cache (resources.ts `cachePlace`): a CapCut animation is drawn only from a bundle there.
	 * Without it no bundle counts as cached.
	 */
	readonly cache?: CacheCheck;
	/** The font file of a text material (the facts the size and line rules need); without it the default font facts. */
	readonly fonts?: FontLookup;
}

export interface ImportReport {
	readonly segments: number;
	readonly byKind: { readonly [kind: string]: number };
	/** Segments that came in as kind `capcut`, with the first reason. */
	readonly capcutKind: { readonly id: string; readonly reason: string }[];
	readonly mediaMissing: number;
	readonly mediaPresent: number;
	/** CapCut values a drawn 조각 has that the render does not follow yet (docs/capcut/field-map.md). */
	readonly undrawn: { readonly id: string; readonly what: string }[];
	/** Overlapping 조각 pairs whose CapCut draw order (render_index) one track order cannot keep. */
	readonly layerConflicts: number;
	/** Media files the draft names that import refused to copy (`not-supported: media rejected <why>`). */
	readonly mediaRejected: number;
	/** What the core draws differently or not at all on a text (text.ts), by text material id. */
	readonly textNotes?: { readonly id: string; readonly note: string }[];
}

const kinds = createDefaultKinds();

/**
 * The CapCut cache mark (`CAPCUT_CACHE_PROVIDER`) of a media asset whose file import opened from this Mac's CapCut
 * folders (#1484), or nothing. Without `ImportOptions.cache` no file counts as CapCut's.
 */
function cacheMark(
	path: string,
	file: MediaFile,
	cache: CacheCheck | undefined,
): Pick<Asset, "provenance"> {
	return cache && inCapcutCache(path, cache)
		? {
				provenance: {
					provider: CAPCUT_CACHE_PROVIDER,
					recipe_hash: file.sha256,
				},
			}
		: {};
}
const KIND_PROPS = (kind: string) => kinds.get(kind)?.segmentDefaults() ?? {};
const ASSET_PROPS = (kind: string) => kinds.get(kind)?.assetDefaults() ?? {};

interface Material {
	readonly list: string;
	readonly value: Obj;
}

function str(v: unknown): string | undefined {
	return typeof v === "string" ? v : undefined;
}

/** Applies the namespace's per-node data over a node built from CapCut fields. */
function overlay<T extends object>(
	node: T,
	data: NodeData | undefined,
	keys: readonly string[],
): T {
	if (!data) return node;
	const out = { ...node } as { [k: string]: unknown };
	for (const k of keys) if (Object.hasOwn(data, k)) out[k] = data[k];
	return out as T;
}

/**
 * Keys the codec keeps for itself inside the CapCut field (from-document.ts takes them out again on write). A CapCut
 * key with one of these names cannot ride along in the same object, so the draft is refused rather than losing it.
 */
const CODEC_KEYS = {
	material: ["list"],
	segment: ["owned_entries"],
	draft: ["lists_order", "shared_entries", "materials_other"],
} as const;

function refuseCodecKeys(
	node: Obj,
	layer: keyof typeof CODEC_KEYS,
	where: string,
): void {
	for (const k of CODEC_KEYS[layer])
		if (Object.hasOwn(node, k))
			throw new DraftImportError(
				`${where} has a field "${k}", a name the CapCut codec uses for its own data; this draft cannot be read without losing it`,
			);
}

/**
 * The inner draft of a compound 조각 (`materials.drafts[].draft`, a whole draft): read like the main timeline, into
 * the tracks and assets of a 복합 조각's inner timeline. It has no meta file and no fishcut namespace of its own.
 */
interface InnerDraft {
	readonly clockRecords?: Namespace["segments"];
	readonly info: Obj;
	/** The depth of this inner draft's compound 조각 is one more (unmapped.ts `compoundVerdicts`). */
	readonly depth: number;
	/** The ids of the drafts around it, which it must not repeat. */
	readonly taken: ReadonlySet<string>;
}

export function draftToDocument(
	draft: DraftFolder,
	options: ImportOptions,
): { doc: VideoDocument; report: ImportReport } {
	return readTimeline(draft, options, undefined);
}

function readTimeline(
	draft: DraftFolder,
	options: ImportOptions,
	nested: InnerDraft | undefined,
): { doc: VideoDocument; report: ImportReport } {
	const tl = nested ? undefined : jsonOf(draft, draft.timelinePath);
	if (!nested && !tl)
		throw new DraftImportError(`no timeline file ${draft.timelinePath}`);
	const info = nested ? nested.info : asObj(tl ? toJs(tl.root) : undefined);
	if (!info) throw new DraftImportError("draft_info.json is not an object");
	/** The JS value of a JSON file of the draft, or undefined when absent or not JSON. */
	const readJson = (rel: string) => {
		const f = jsonOf(draft, rel);
		return f ? toJs(f.root) : undefined;
	};
	const meta = nested ? undefined : asObj(readJson("draft_meta_info.json"));
	const nsRaw = nested ? undefined : readJson(NAMESPACE_FILE);
	const ns: Namespace | undefined = isNamespace(nsRaw) ? nsRaw : undefined;

	const draftId = str(info.id);
	if (draftId === undefined) throw new DraftImportError("draft has no id");
	const canvas = canvasOf(info.canvas_config, info.fps);
	if (!canvas)
		throw new DraftImportError("draft has no usable canvas_config or fps");

	// materials: every entry by id, and the lists in order
	const materialsRaw = info.materials;
	const materials = asObj(materialsRaw);
	if (!materials) throw new DraftImportError("draft has no materials object");
	const byId = new Map<string, Material>();
	const listsOrder: { [list: string]: Json } = {};
	const materialsOther: { [k: string]: Json } = {};
	for (const [list, items] of Object.entries(materials)) {
		if (!Array.isArray(items)) {
			materialsOther[list] = items as Json;
			continue;
		}
		const ids: string[] = [];
		for (const it of items) {
			const o = asObj(it);
			const id = str(o?.id);
			if (!o || id === undefined)
				throw new DraftImportError(
					`materials.${list} holds an entry without an id`,
				);
			const first = byId.get(id);
			if (first) {
				const why = repeatedMaterialProblem(id, first, { list, value: o });
				if (why) throw new DraftImportError(why);
			} else byId.set(id, { list, value: o });
			ids.push(id); // a repeat keeps its place in lists_order; the writer puts the one entry there again
		}
		listsOrder[list] = ids;
	}

	const tracksRaw = info.tracks;
	if (!Array.isArray(tracksRaw))
		throw new DraftImportError("draft has no tracks list");

	const reverseByMaterial = reverseUses(tracksRaw);
	const readReversed = new Set<string>();
	// who refers to which entry
	const asMaterial = new Set<string>();
	const extraRefs = new Map<string, number>();
	for (const t of tracksRaw)
		for (const s of (asObj(t)?.segments as Json[] | undefined) ?? []) {
			const so = asObj(s);
			const mid = str(so?.material_id);
			if (mid !== undefined && byId.has(mid)) asMaterial.add(mid);
			for (const r of (so?.extra_material_refs as Json[] | undefined) ?? [])
				if (typeof r === "string")
					extraRefs.set(r, (extraRefs.get(r) ?? 0) + 1);
		}
	/** The first entry of a CapCut list a 조각 names in extra_material_refs. */
	const entryOf = (seg: Obj, list: string): Obj | undefined => {
		for (const r of (seg.extra_material_refs as Json[] | undefined) ?? []) {
			const m = typeof r === "string" ? byId.get(r) : undefined;
			if (m && m.list === list) return asObj(m.value);
		}
		return undefined;
	};
	const owned = (id: string) => !asMaterial.has(id) && extraRefs.get(id) === 1;
	// compound 조각: the one verdict of unmapped.ts, which the classifier and the writer ask too
	const verdicts = compoundVerdicts(
		info,
		(nested?.depth ?? 0) + 1,
		nested?.taken,
	);
	const innerAssets = new Map<string, Asset[]>();
	const innerReports = new Map<string, ImportReport>();

	const sharedEntries: { [list: string]: Json[] } = {};
	for (const [id, m] of byId)
		if (!asMaterial.has(id) && !owned(id)) {
			const list = sharedEntries[m.list] ?? [];
			sharedEntries[m.list] = list;
			list.push(m.value);
		}

	// assets
	let mediaMissing = 0;
	let mediaRejected = 0;
	const rejectedWhy = new Map<string, string>();
	const compoundWhy = new Map<string, string>();
	let mediaPresent = 0;
	const assets = new Map<string, Asset>();
	const assetOrder: string[] = [];
	const capcutKindReasons = new Map<string, string>();
	const textNotes: { id: string; note: string }[] = [];
	const nsAssets = ns?.assets ?? {};
	/**
	 * A compound 조각's picture entry -> a 복합 조각 asset whose inner timeline is the drafts entry's `draft`, or the
	 * reason it stays kind capcut. The inner assets join the document's list (one id namespace).
	 */
	const compoundAsset = (
		id: string,
		v: Obj,
		bag: Obj,
		verdict: { entry: Obj; outer: ReadonlySet<string> },
	): Asset | string => {
		let inner: { doc: VideoDocument; report: ImportReport };
		try {
			inner = readTimeline(draft, options, {
				info: verdict.entry.draft as Obj,
				depth: (nested?.depth ?? 0) + 1,
				taken: verdict.outer,
				clockRecords: nested?.clockRecords ?? ns?.segments,
			});
		} catch (e) {
			// the verdict checks every shape the read needs; this is what it could not foresee
			return `${COMPOUND_NOT_READ}: ${e instanceof Error ? e.message : String(e)}`;
		}
		innerAssets.set(id, [...inner.doc.assets]);
		innerReports.set(id, inner.report);
		const name = str(v.material_name);
		return {
			id,
			kind: COMPOUND_KIND,
			...(name ? { name } : {}),
			props: {
				...ASSET_PROPS(COMPOUND_KIND),
				duration_us: asInt(v.duration) as number,
				width: asInt(v.width) as number,
				height: asInt(v.height) as number,
				has_audio: typeof v.has_audio === "boolean" ? v.has_audio : true,
			},
			timeline: { tracks: inner.doc.tracks },
			capcut: bag,
		};
	};
	const makeAsset = (id: string, segId: string): void => {
		if (assets.has(id)) return;
		assetOrder.push(id);
		const m = byId.get(id);
		if (!m) {
			assets.set(id, {
				id: CAPCUT_ID.test(id) ? id : `MISSING-${segId}`,
				kind: CAPCUT_KIND,
				props: {},
				capcut: { list: null, material_id: id },
			});
			return;
		}
		const v = m.value;
		refuseCodecKeys(v, "material", `material ${id}`);
		const { id: _id, ...rest } = v;
		const bag: Obj = { list: m.list, ...rest };
		let asset: Asset = { id, kind: CAPCUT_KIND, props: {}, capcut: bag };
		// a media asset of this material, whose file import found: the file's locator, the CapCut cache mark, the fields
		const mediaAsset = (
			kind: "video" | "image" | "audio",
			name: string | undefined,
			file: MediaFile,
			path: string,
			props: Props,
		): Asset => ({
			id,
			kind,
			...(name ? { name } : {}),
			source: {
				root: "project",
				path: file.rel,
				sha256: file.sha256,
				...(file.bytes === undefined ? {} : { bytes: file.bytes }),
			},
			...cacheMark(path, file, options.cache),
			props,
			capcut: bag,
		});
		const type = str(v.type);
		const verdict =
			m.list === "videos" ? verdicts.byPicture.get(id) : undefined;
		if (verdict) {
			const made = verdict.drawn
				? compoundAsset(id, v, bag, verdict)
				: verdict.reason;
			if (typeof made === "string") compoundWhy.set(id, made);
			else asset = made;
		} else if (m.list === "videos" && (type === "video" || type === "photo")) {
			const w = asInt(v.width);
			const h = asInt(v.height);
			const dur = asInt(v.duration);
			const use = reverseByMaterial.get(id);
			const reverse = use && reverseMedia(v, use);
			const resolve = (path: string) =>
				options.media({
					kind: type,
					path,
					name: str(v.material_name) ?? "",
					draftRoot: draft.root,
				});
			const reversed = reverse ? resolve(reverse) : undefined;
			if (reversed && !("rejected" in reversed)) readReversed.add(id);
			const opened = readReversed.has(id)
				? (reverse as string)
				: (str(v.path) ?? "");
			const got = readReversed.has(id) ? reversed : resolve(opened);
			const file = got && "rejected" in got ? undefined : got;
			if (got && "rejected" in got) {
				mediaRejected++;
				rejectedWhy.set(id, got.rejected);
			} else if (!file) mediaMissing++;
			else mediaPresent++;
			if (file && w !== undefined && h !== undefined && w >= 1 && h >= 1) {
				const name = str(v.material_name);
				if (type === "video" && dur !== undefined && dur >= 1)
					asset = mediaAsset("video", name, file, opened, {
						...ASSET_PROPS("video"),
						duration_us: dur,
						width: w,
						height: h,
						has_audio: typeof v.has_audio === "boolean" ? v.has_audio : true,
						...(file.alpha ? { has_alpha: true } : {}),
					});
				else if (type === "photo")
					asset = mediaAsset("image", name, file, opened, {
						...ASSET_PROPS("image"),
						width: w,
						height: h,
					});
			}
		} else if (m.list === "audios") {
			const dur = asInt(v.duration);
			const got = options.media({
				kind: "audio",
				path: str(v.path) ?? "",
				name: str(v.name) ?? "",
				draftRoot: draft.root,
			});
			const file = got && "rejected" in got ? undefined : got;
			if (got && "rejected" in got) {
				mediaRejected++;
				rejectedWhy.set(id, got.rejected);
			} else if (!file) mediaMissing++;
			else mediaPresent++;
			if (file && dur !== undefined && dur >= 1) {
				const name = str(v.name);
				asset = mediaAsset("audio", name, file, str(v.path) ?? "", {
					...ASSET_PROPS("audio"),
					duration_us: dur,
				});
			}
		} else if (m.list === "stickers" && str(v.path) && !str(v.unicode)) {
			// a still sticker: its image file is drawn like a photo; anything else (an emoji, a bundle folder, an animated
			// sticker, a file that is gone) stays kind capcut
			const got = options.media({
				kind: "photo",
				path: str(v.path) ?? "",
				name: str(v.name) ?? "",
				draftRoot: draft.root,
			});
			const file = got && "rejected" in got ? undefined : got;
			// the counts are the draft's media; a sticker image is a resource, so it is not counted
			if (got && "rejected" in got) rejectedWhy.set(id, got.rejected);
			if (
				file?.width !== undefined &&
				file.height !== undefined &&
				v.sequence_type !== true
			) {
				const name = str(v.name);
				asset = mediaAsset("image", name, file, str(v.path) ?? "", {
					...ASSET_PROPS("image"),
					width: file.width,
					height: file.height,
				});
			}
		} else if (m.list === "stickers" && str(v.unicode)) {
			// an emoji sticker is a unicode glyph: drawn as text, the glyph comes from the system emoji font
			asset = {
				id,
				kind: "text",
				props: {
					...ASSET_PROPS("text"),
					text: str(v.unicode) ?? "",
					font_size: Math.round(
						canvas.width * TEXT_RULES.emojiEmPerCanvasWidth,
					),
					color: "#FFFFFF",
					align: "center",
				},
				capcut: bag,
			};
		} else if (
			m.list === "effects" &&
			typeof v.type === "string" &&
			LUT_ENTRY_TYPES.has(v.type)
		) {
			// a segment of a filter track points at its colour lookup entry directly: an adjustment layer
			asset = { id, kind: "adjustment", props: {}, capcut: bag };
		} else if (m.list === "texts") {
			const read = readText(v, {
				canvasWidth: canvas.width,
				font: options.fonts?.(v),
			});
			const text =
				"refused" in read
					? textOfContent(v.content)
					: (read.props.text as string);
			if (text !== undefined && text.length <= 10000) {
				asset = {
					id,
					kind: "text",
					props: {
						...ASSET_PROPS("text"),
						...("refused" in read ? { text } : read.props),
						...fontFileProps(v),
					},
					capcut: bag,
				};
				if (!("refused" in read))
					for (const note of read.notes) textNotes.push({ id, note });
			}
		}
		if (asset.kind === CAPCUT_KIND)
			capcutKindReasons.set(
				id,
				compoundWhy.has(id)
					? (compoundWhy.get(id) as string)
					: rejectedWhy.has(id)
						? `not-supported: media rejected ${rejectedWhy.get(id)}`
						: m.list === "videos" || m.list === "audios"
							? "media missing or unusable"
							: m.list === "video_effects"
								? "video effect preserved in the draft; Fishcut does not render it"
								: `no core kind for materials.${m.list}`,
			);
		assets.set(id, asset);
	};

	// tracks and 조각
	const tracks: Track[] = [];
	let segCount = 0;
	const undrawn: { id: string; what: string }[] = [];
	const refusedPictures = new Map<string, string>();
	// followers of a tracked object, by segment id (motion-data.ts)
	const { followers, incomplete } = resolveTracking({ info, readJson });
	for (const entry of incomplete) {
		const id = str(entry.id);
		if (id) undrawn.push({ id, what: `not-supported: ${TRACKING_NOT_DRAWN}` });
	}
	const layerOf = draftLayers(
		tracksRaw,
		(t) => trackTypeOf(t?.type) === "visual",
	);
	for (const [ti, traw] of tracksRaw.entries()) {
		const t = asObj(traw);
		const tid = str(t?.id);
		if (!t || tid === undefined || !Array.isArray(t.segments))
			throw new DraftImportError(`tracks[${ti}] is not a track`);
		const type = trackTypeOf(t.type);
		const isMain = isMainTrack(ti, t);
		const { id: _tid, segments: segs, ...tbag } = t;
		const segments: Segment[] = [];
		for (const sraw of segs as Json[]) {
			const s = asObj(sraw);
			const sid = str(s?.id);
			const tr = asObj(s?.target_timerange);
			const at = asInt(tr?.start);
			const dur = asInt(tr?.duration);
			if (!s || sid === undefined || at === undefined || dur === undefined)
				throw new DraftImportError(
					`tracks[${ti}] holds a 조각 without id or target_timerange`,
				);
			segCount++;
			refuseCodecKeys(s, "segment", `조각 ${sid}`);
			const mid = str(s.material_id);
			const assetKey = mid ?? "";
			makeAsset(assetKey, sid);
			const asset = assets.get(assetKey) as Asset;
			const ownedEntries: Json[] = [];
			for (const r of (s.extra_material_refs as Json[] | undefined) ?? []) {
				const rid = str(r);
				const m = rid === undefined ? undefined : byId.get(rid);
				if (rid === undefined || !m) ownedEntries.push({ list: null, ref: r });
				else if (owned(rid))
					ownedEntries.push({ list: m.list, value: m.value });
				else ownedEntries.push({ list: m.list, ref: rid });
			}
			const {
				id: _sid,
				material_id: _mid,
				extra_material_refs: _refs,
				...sbag
			} = s;
			const kind = asset.kind === CAPCUT_KIND ? CAPCUT_KIND : asset.kind;
			const src = asObj(s.source_timerange);
			const sIn = asInt(src?.start);
			const sDur = asInt(src?.duration);
			const timed =
				kind === "video" || kind === "audio" || kind === COMPOUND_KIND;
			// the 조각's entries of one list, owned or shared
			const entriesIn = (list: string) =>
				ownedEntries
					.map((e) => asObj(e))
					.filter((e) => e?.list === list)
					.map((e) =>
						e && "value" in e
							? e.value
							: typeof e?.ref === "string"
								? byId.get(e.ref)?.value
								: undefined,
					);
			const speedEntries = entriesIn("speeds").filter(isSpeedCurve);
			const curve =
				timed && kind !== COMPOUND_KIND && speedEntries.length === 1
					? speedColumn(speedEntries[0], dur)
					: undefined;
			if (timed && speedEntries.length > 0 && curve === undefined)
				undrawn.push({
					id: sid,
					what: `not-supported: ${SPEED_CURVE_NOT_READ}`,
				});
			if (
				timed &&
				["audio_pannings", "audio_balances", "sound_channel_mappings"].some(
					(list) => entriesIn(list).some((e) => isPanSet(list, e)),
				)
			)
				undrawn.push({ id: sid, what: `not-supported: ${AUDIO_PAN_NOT_READ}` });
			// placement of a picture or a text (picture.ts: a text is placed like a picture of no crop and no fill)
			let placed: Obj = {};
			let pictureKeyframes: { [prop: string]: Keyframe[] } | undefined;
			if (kind === "adjustment") {
				// the colour lookup of the filter track's entry (look.ts); the layer draws over everything under it
				const look = lookProps({ effects: [asset.capcut], mask: undefined });
				placed = look.props as Obj;
				for (const what of look.notes) undrawn.push({ id: sid, what });
			}
			if (
				kind === "video" ||
				kind === "image" ||
				kind === "text" ||
				kind === COMPOUND_KIND
			) {
				const fill = isMain ? entriesIn("canvases")[0] : undefined;
				const r = pictureProps({
					clip: s.clip,
					crop: asObj(asset.capcut)?.crop,
					fill,
					width: (asset.props.width as number | undefined) ?? 1,
					height: (asset.props.height as number | undefined) ?? 1,
					canvasWidth: canvas.width,
					canvasHeight: canvas.height,
				});
				if ("refused" in r) refusedPictures.set(sid, r.refused);
				else {
					placed = r.props as Obj;
					for (const what of r.notes) undrawn.push({ id: sid, what });
				}
				// colour adjustments and the mask (look.ts)
				const own = (list: string) =>
					ownedEntries
						.map((e) => asObj(e))
						.filter((e) => e?.list === list && "value" in e)
						.map((e) => (e as Obj).value);
				const look = lookProps({
					effects: own("effects"),
					mask: own("common_mask")[0],
					chroma: own("chromas")[0],
					curves: own("color_curves")[0],
					primaryWheels: own("primary_color_wheels")[0],
					logWheels: own("log_color_wheels")[0],
					hsl: own("hsl")[0],
					enableHsl: s.enable_hsl,
					enableCurves: s.enable_color_curves,
					enableWheels: s.enable_color_wheels,
					enableAdjust: s.enable_adjust,
				});
				placed = { ...placed, ...(look.props as Obj) };
				for (const what of look.notes) undrawn.push({ id: sid, what });
				if (s.reverse === true && !readReversed.has(assetKey))
					refusedPictures.set(sid, REVERSE_NOT_DRAWN);
				const kf = keyframesOf(
					s.common_keyframes,
					keyframeFrame({
						clip: s.clip,
						crop: asObj(asset.capcut)?.crop,
						duration: dur,
						...(sIn !== undefined && sDur !== undefined
							? { source: { start: sIn, duration: sDur } }
							: {}),
					}),
				);
				pictureKeyframes = kf.columns;
				for (const what of kf.notes) undrawn.push({ id: sid, what });
				// baked motion (smart motion, object lock) and motion tracking lie over the placement (motion-data.ts)
				const motions = [
					...bakedMotions(asset.capcut, {
						...(sIn !== undefined && sDur !== undefined && dur > 0
							? { source: { start: sIn, speed: sDur / dur } }
							: {}),
					}),
					...(followers.get(sid) ?? []),
				];
				if (motions.length > 0 && !refusedPictures.has(sid)) {
					const composed = composeMotions(
						kf.columns,
						placementOf(placed),
						dur,
						motions,
					);
					if (typeof composed === "string")
						undrawn.push({
							id: sid,
							what: `baked motion is not drawn (${composed})`,
						});
					else pictureKeyframes = composed;
				}
				// animations (animation.ts): the 조각's material_animations entry
				const anim = animationsOf(
					entriesIn("material_animations")[0],
					dur,
					options.cache,
				);
				placed = { ...placed, ...(anim.props as Obj) };
				for (const what of anim.notes) undrawn.push({ id: sid, what });
				// a transition into the next 조각: kept in the draft, the core has no transition yet
				for (const entry of entriesIn("transitions")) {
					const t = asObj(entry);
					const name =
						typeof t?.name === "string" && t.name ? ` (${t.name})` : "";
					undrawn.push({
						id: sid,
						what: `not-supported: transition ${String(t?.resource_id ?? t?.effect_id ?? "")}${name} (no core transition yet)`,
					});
				}
			}
			// a volume past the core's range is cut to it and said so: a loud 조각 is still drawn
			if (timed && typeof s.volume === "number" && s.volume > VOLUME_MAX)
				undrawn.push({
					id: sid,
					what: `volume ${s.volume} is above the core's range, it plays at ${VOLUME_MAX}`,
				});
			const fade = timed ? entryOf(s, "audio_fades") : undefined;
			const panning = timed ? entryOf(s, "audio_pannings") : undefined;
			const sound = timed
				? readAudioFields(fade, entryOf(s, "loudnesses"), s, panning)
				: undefined;
			const fadeCurve =
				kind === "audio" || kind === "video"
					? fade === undefined
						? "sine"
						: sound?.fade_curve
					: undefined;
			const seg: Segment = {
				id: sid,
				kind,
				asset_id: asset.id,
				at_us: at,
				duration_us: dur,
				...(timed && sIn !== undefined && sDur !== undefined
					? { source: { in_us: sIn, out_us: sIn + sDur } }
					: {}),
				timing: "measured",
				props: {
					...KIND_PROPS(kind),
					...(timed && typeof s.volume === "number"
						? { volume: Math.min(s.volume, VOLUME_MAX) }
						: {}),
					...(kind === "audio" && entryOf(s, "beats")?.enable_ai_beats === true
						? { ai_beats: true }
						: {}),
					...(sound ? audioPropsOf(sound) : {}),
					...(fadeCurve ? { fade_curve: fadeCurve } : {}),
					...placed,
				},
				capcut: {
					...sbag,
					...(mid === undefined || !byId.has(mid)
						? { material_id: mid ?? null }
						: {}),
					owned_entries: ownedEntries,
				},
			};
			// a compound 조각 the verdict refuses (another 조각 may have made the picture a 복합 조각)
			const verdict = verdicts.bySegment.get(sid);
			if (kind === COMPOUND_KIND && verdict && !verdict.drawn)
				refusedPictures.set(sid, verdict.reason);
			const nsS = ns?.segments?.[sid];
			const withProps: Segment =
				nsS && isObj(nsS.props)
					? {
							...seg,
							// the draft owns the mapped props, absent ones included (an older fishcut file may hold them)
							props: {
								...without(nsS.props as Obj, mappedSegmentProps(kind, isMain)),
								...Object.fromEntries(
									mappedSegmentProps(kind, isMain)
										.filter((k) => k in seg.props)
										.map((k) => [k, seg.props[k] as Json]),
								),
							},
						}
					: seg;
			const withRecord = overlay(withProps, nsS, [
				"timing",
				"anchors",
				"keyframes",
				"edited",
				"disabled",
				"stage3d_cut",
			]);
			const record = asObj((nested?.clockRecords?.[sid] ?? nsS)?.source_clock);
			const laid: Segment =
				timed &&
				record &&
				isObj(record.clock) &&
				record.native ===
					nativeClockSignature(
						s,
						byId.get(assetKey)?.value,
						entriesIn("speeds").filter((v): v is Json => v !== undefined),
					)
					? {
							...withRecord,
							source_clock: record.clock as unknown as NonNullable<
								Segment["source_clock"]
							>,
						}
					: withRecord;
			// The draft owns its placement columns and its speed curve.
			const placedSegment =
				pictureKeyframes === undefined
					? laid
					: withColumns(laid, pictureKeyframes);
			if (timed && kind !== COMPOUND_KIND) {
				const columns = { ...placedSegment.keyframes };
				delete columns.speed;
				if (curve) columns.speed = curve;
				const { keyframes: _keys, ...base } = placedSegment;
				segments.push(
					Object.keys(columns).length > 0
						? { ...base, keyframes: columns }
						: base,
				);
			} else segments.push(placedSegment);
		}
		const cfg = asObj(info.config);
		let track: Track = {
			id: tid,
			type,
			name: str(t.name) ?? "",
			...(type === "visual" ? { layer: layerOf.layers[ti] as number } : {}),
			muted: false,
			hidden: false,
			locked: false,
			...(isMain ? { main: { magnet: cfg?.maintrack_adsorb !== false } } : {}),
			segments,
			capcut: tbag,
		};
		const nsT = ns?.tracks?.[tid];
		track = overlay(track, nsT, ["muted", "hidden", "locked", "layer"]);
		if (nsT && Object.hasOwn(nsT, "main")) {
			const { main: _m, ...noMain } = track;
			track =
				nsT.main === null ? noMain : ({ ...noMain, main: nsT.main } as Track);
		}
		tracks.push(track);
	}

	// assets of nodes the segments use, then props overlays
	let docAssets: Asset[] = assetOrder.map((id) => assets.get(id) as Asset);
	docAssets = docAssets.map((a) => {
		const d = nsAssets[a.id];
		if (!d) return a;
		const mapped = MAPPED_ASSET_PROPS[a.kind] ?? [];
		const next: Asset = { ...a };
		if (isObj(d.props)) {
			const base = a.props;
			(next as { props: Asset["props"] }).props = {
				...(d.props as Obj),
				...Object.fromEntries(
					mapped.filter((k) => k in base).map((k) => [k, base[k] as Json]),
				),
			};
		}
		if (d.provenance !== undefined)
			(next as { provenance?: Asset["provenance"] }).provenance =
				d.provenance as unknown as Asset["provenance"];
		return next;
	});
	const idMap = ns?.ids ?? {};
	const remap = (id: string) => idMap[id] ?? id;
	const nsd = ns?.document ?? {};
	const extraAssets = Array.isArray(nsd.assets)
		? (nsd.assets as unknown as Asset[])
		: [];
	const baseName = str(meta?.draft_name) ?? str(info.name) ?? "";
	const { tracks: _tr, materials: _ma, ...infoBag } = info;
	refuseCodecKeys(info, "draft", `draft ${draftId}`);
	const remapNotes = (notes: Json): Json =>
		Array.isArray(notes)
			? notes.map((n) => {
					const o = asObj(n);
					const a = asObj(o?.anchor);
					if (!o || !a || typeof a.segment_id !== "string") return n;
					return { ...o, anchor: { ...a, segment_id: remap(a.segment_id) } };
				})
			: notes;
	const remapSlots = (slots: Json): Json =>
		Array.isArray(slots)
			? slots.map((sl) => {
					const o = asObj(sl);
					if (!o || !Array.isArray(o.targets)) return sl;
					return {
						...o,
						targets: o.targets.map((t) => {
							const to = asObj(t);
							return to && typeof to.segment_id === "string"
								? { ...to, segment_id: remap(to.segment_id) }
								: t;
						}),
					};
				})
			: slots;
	let doc: VideoDocument = {
		schema: "fishcut.video-document",
		version: DOCUMENT_VERSION,
		id: typeof nsd.id === "string" ? nsd.id : projectIdOf(draftId, draft.root),
		name: baseName,
		...(typeof nsd.frame === "string" ? { frame: nsd.frame } : {}),
		...(typeof nsd.style === "string" ? { style: nsd.style } : {}),
		...(nsd.template_snapshot !== undefined
			? {
					template_snapshot:
						nsd.template_snapshot as unknown as VideoDocument["template_snapshot"],
				}
			: {}),
		canvas,
		tracks,
		assets: [...docAssets, ...[...innerAssets.values()].flat(), ...extraAssets],
		slots: (Array.isArray(nsd.slots)
			? remapSlots(nsd.slots)
			: []) as unknown as VideoDocument["slots"],
		script: (isObj(nsd.script)
			? nsd.script
			: { lines: [] }) as unknown as VideoDocument["script"],
		...(Array.isArray(nsd.notes)
			? { notes: remapNotes(nsd.notes) as unknown as VideoDocument["notes"] }
			: {}),
		...(Array.isArray(nsd.guides)
			? { guides: nsd.guides as unknown as VideoDocument["guides"] }
			: {}),
		...(isObj(nsd.grid)
			? { grid: nsd.grid as unknown as VideoDocument["grid"] }
			: {}),
		...(typeof nsd.language === "string" ? { language: nsd.language } : {}),
		...(isObj(nsd.derived_from)
			? {
					derived_from:
						nsd.derived_from as unknown as VideoDocument["derived_from"],
				}
			: {}),
		capcut: {
			...infoBag,
			lists_order: listsOrder,
			shared_entries: sharedEntries,
			...(Object.keys(materialsOther).length > 0
				? { materials_other: materialsOther }
				: {}),
		},
	};

	// anything the core's strict checks refuse becomes kind capcut
	const mapSegments = (change: (s: Segment) => Segment) => {
		doc = {
			...doc,
			tracks: doc.tracks.map((t) => ({
				...t,
				segments: t.segments.map(change),
			})),
		};
	};
	// kind capcut has no props, so no keyframe columns either (the draft keeps its keyframes)
	const capcutSegment = (s: Segment, reason: string): Segment => {
		capcutKindReasons.set(s.id, reason);
		const { source: _s, source_clock: _clock, keyframes: _k, ...rest } = s;
		return { ...rest, kind: CAPCUT_KIND, props: {} };
	};
	const demote = (segIds: Set<string>, reason: string) => {
		const assetIds = new Set<string>();
		mapSegments((s) => {
			if (!segIds.has(s.id) && !assetIds.has(s.asset_id)) return s;
			assetIds.add(s.asset_id);
			return capcutSegment(s, reason);
		});
		doc = {
			...doc,
			assets: doc.assets.map((a) => {
				if (!assetIds.has(a.id) || a.kind === CAPCUT_KIND) return a;
				const {
					source: _src,
					props: _p,
					provenance: _pr,
					timeline: _tl,
					...rest
				} = a;
				return { ...rest, kind: CAPCUT_KIND, props: {} };
			}),
		};
		// a 조각 of an asset that is now kind capcut must be one too
		const capcutAssets = new Set(
			doc.assets.filter((a) => a.kind === CAPCUT_KIND).map((a) => a.id),
		);
		mapSegments((s) =>
			capcutAssets.has(s.asset_id) && s.kind !== CAPCUT_KIND
				? capcutSegment(s, reason)
				: s,
		);
	};
	const byReason = new Map<string, Set<string>>();
	for (const [id, reason] of refusedPictures) {
		const set = byReason.get(reason) ?? new Set<string>();
		byReason.set(reason, set);
		set.add(id);
	}
	for (const [reason, set] of byReason) demote(set, reason);
	for (let round = 0; round < 12; round++) {
		const checked = validateDocument(doc, kinds);
		if (checked.length === 0) break;
		// A stale sidecar backdrop cannot demote its native picture. Repair after other errors are resolved.
		const errors = checked.filter((e) => !isInvalidBackdropReference(e));
		if (errors.length === 0) {
			doc = clearInvalidBackdrops(doc);
			break;
		}
		// demoting keeps a 조각's time, so these never go away by the rounds below
		const overlaps = errors.filter(
			(e) => e.code === "overlap" && TRACK_OVERLAP_PATH.test(e.path),
		);
		if (overlaps.length > 0) throw overlapImportError(doc.tracks, overlaps);
		const bad = new Set<string>();
		for (const e of errors) {
			const m = /^tracks\[(\d+)\]\.segments\[(\d+)\]/.exec(e.path);
			const a = /^assets\[(\d+)\]/.exec(e.path);
			if (m) {
				const s = doc.tracks[Number(m[1])]?.segments[Number(m[2])];
				if (s) bad.add(s.id);
			} else if (a) {
				const asset = doc.assets[Number(a[1])];
				for (const t of doc.tracks)
					for (const s of t.segments)
						if (s.asset_id === asset?.id) bad.add(s.id);
			} else if (e.code === "overlap" || /^tracks\[(\d+)\]$/.test(e.path)) {
				const tm = /^tracks\[(\d+)\]/.exec(e.path);
				const t = tm ? doc.tracks[Number(tm[1])] : undefined;
				if (t?.main) {
					doc = {
						...doc,
						tracks: doc.tracks.map((x) =>
							x === t ? ((({ main: _m, ...r }) => r)(x) as Track) : x,
						),
					};
					continue;
				}
				throw new DraftImportError(`${e.path}: ${e.message}`);
			} else
				throw new DraftImportError(`${e.path || "document"}: ${e.message}`);
		}
		if (bad.size === 0 && round > 0) continue;
		demote(bad, `core refused: ${errors[0]?.message ?? "invalid"}`);
		if (round === 11)
			throw new DraftImportError("could not make the draft a valid document");
	}
	// the inner assets of a compound 조각 that ended up kind capcut belong to no timeline
	const dropped = new Set<string>();
	for (const [cid, list] of innerAssets)
		if (doc.assets.find((a) => a.id === cid)?.kind !== COMPOUND_KIND)
			for (const a of list) dropped.add(a.id);
	if (dropped.size > 0)
		doc = { ...doc, assets: doc.assets.filter((a) => !dropped.has(a.id)) };
	const final = validateDocument(doc, kinds);
	if (final.length > 0)
		throw new DraftImportError(`${final[0]?.path}: ${final[0]?.message}`);

	const byKind: { [k: string]: number } = {};
	const capcutKind: { id: string; reason: string }[] = [];
	for (const t of doc.tracks)
		for (const s of t.segments) {
			byKind[s.kind] = (byKind[s.kind] ?? 0) + 1;
			if (s.kind === CAPCUT_KIND)
				capcutKind.push({
					id: s.id,
					reason:
						capcutKindReasons.get(s.id) ??
						capcutKindReasons.get(s.asset_id) ??
						"no core kind",
				});
		}
	// what the inner drafts of the compound 조각 that stayed 복합 조각 say (their 조각 ids are unique in the document)
	for (const [cid, r] of innerReports) {
		if (doc.assets.find((a) => a.id === cid)?.kind !== COMPOUND_KIND) continue;
		capcutKind.push(...r.capcutKind);
		undrawn.push(...r.undrawn);
		textNotes.push(...(r.textNotes ?? []));
		mediaMissing += r.mediaMissing;
		mediaPresent += r.mediaPresent;
		mediaRejected += r.mediaRejected;
	}
	return {
		doc,
		report: {
			segments: segCount,
			byKind,
			capcutKind,
			mediaMissing,
			mediaPresent,
			undrawn: undrawn.filter((u) => !capcutKind.some((c) => c.id === u.id)),
			layerConflicts: layerOf.conflicts,
			mediaRejected,
			...(textNotes.length > 0 ? { textNotes } : {}),
		},
	};
}
