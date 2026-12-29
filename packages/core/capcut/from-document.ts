// Core document -> CapCut draft folder (goal capcut-render row 5 part B). The writer starts from the draft the
// document was imported from (the donor) and rebuilds draft_info.json from the document:
//   - a mapped field whose core value equals the value its base copy maps to is written as the base copy (the donor's
//     own bytes); a changed one is written new, in CapCut's spelling (docs/capcut/field-map.md);
//   - a node the core made (a split half) gets an uppercase UUID derived from its core id, and its own copies of the
//     segment-owned entries and of the asset, spelled like the node they were copied from;
//   - a deleted 조각 takes the entries it owned with it; everything else stays byte-identical (spell.ts);
//   - Fishcut-only data goes to the `fishcut` namespace file (namespace.ts), written only when there is some.
import { REVERSE_PROVIDER } from "../commands/segment-tools.ts";
import {
	type Asset,
	CAPCUT_KIND,
	COMPOUND_KIND,
	type Props,
	type Segment,
	type Track,
	type VideoDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { CROP_EDGES, VOLUME_MAX } from "../kinds/builtin.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { animationEntryOf } from "./animation.ts";
import { CAPCUT_CACHE_PROVIDER } from "./cache-place.ts";
import {
	type DraftFile,
	type DraftFolder,
	DraftReadError,
	jsonOf,
} from "./draft/draft-folder.ts";
import { CAPCUT_ID, derivedId, projectIdOf } from "./ids.ts";
import {
	decodeString,
	encodeString,
	type JsonDoc,
	type JsonNode,
	member,
	parseJson,
	serializeJson,
	toJs,
} from "./json-lossless.ts";
import { draftLayers } from "./layers.ts";
import {
	ADJUST_TYPES,
	adjustTypeOf,
	BLEND_PROPS,
	blendModeOf,
	CHROMA_PROPS,
	CURVE_PROPS,
	HSL_PROPS,
	isCapcutBlendMode,
	LOG_WHEEL_PROPS,
	LOOK_PROPS,
	LUT_PROPS,
	lookProps,
	lutEntryOf,
	lutRelPath,
	MASK_PROPS,
	maskConfig,
	maskShapeSame,
	newAdjustEntry,
	newBlendEntry,
	newChromaEntry,
	newCurveEntry,
	newWheelEntry,
	PRIMARY_WHEEL_PROPS,
	patchBlendEntry,
	patchChromaEntry,
	patchCurveEntry,
	patchHslEntry,
	patchWheelEntry,
	WHEEL_PROPS,
} from "./look.ts";
import {
	type AudioFields,
	asInt,
	asObj,
	audioFieldsOf,
	audioPanningFieldsOf,
	canvasOf,
	codePoints,
	fractionToFps,
	isMainTrack,
	isObj,
	MAPPED_ASSET_PROPS,
	mappedSegmentProps,
	type Obj,
	readAudioFields,
	textOfContent,
	WRITABLE_KINDS,
	without,
} from "./mapping.ts";
import {
	commonKeyframesOf,
	keyframeFrame,
	keyframesOf,
	mappedColumns,
	sameColumns,
	withColumns,
} from "./motion.ts";
import {
	bakedMotions,
	composeMotions,
	placementOf,
	resolveTracking,
} from "./motion-data.ts";
import {
	emptyNamespace,
	isEmptyNamespace,
	isNamespace,
	jsonEquals,
	NAMESPACE_FILE,
	NAMESPACE_SCHEMA,
	NAMESPACE_VERSION,
	type NodeData,
	serializeNamespace,
} from "./namespace.ts";
import { withNewEntries } from "./new-entries.ts";
import {
	BACKDROP_PROPS,
	fillEntry,
	PICTURE_PROPS,
	pictureClip,
	pictureProps,
} from "./picture.ts";
import type { CacheCheck } from "./resources.ts";
import { writtenClockSignatures } from "./source-clock.ts";
import { segmentSpeedEntries, writeSpeedCurve } from "./speed-curve.ts";
import { type DonorHints, type Plain, spell } from "./spell.ts";
import { type FontLookup, pyJson, readText, writeText } from "./text.ts";
import { fontReadWith } from "./text-fonts.ts";
import { COMPOUND_UNMAPPED, compoundVerdicts } from "./unmapped.ts";

function pick(
	props: { readonly [k: string]: unknown },
	keys: readonly string[],
) {
	return Object.fromEntries(
		keys.filter((k) => props[k] !== undefined).map((k) => [k, props[k]]),
	);
}

/** The document holds something a CapCut draft cannot (yet) take. Lists every cause. */
export class DraftWriteUnsupported extends Error {
	constructor(readonly causes: readonly string[]) {
		super(`cannot write this document as a CapCut draft: ${causes.join("; ")}`);
	}
}

/**
 * The draft carries a `fishcut.json` this code cannot read (another version or schema, not JSON). The import leaves it
 * aside, and a write would rebuild the file from the document, dropping its values: so nothing is written. Not
 * transient: trying again gives the same answer.
 */
export class DraftNamespaceUnknown extends Error {
	constructor(
		readonly file: string,
		readonly why: string,
	) {
		super(
			`${file} is a Fishcut-only file this Fishcut cannot read (${why}), so nothing was written: a write would drop its values. Edit the draft with the Fishcut that wrote that file, or, if its values may go, delete the file yourself and run the edit again`,
		);
	}
}

/** Why the draft's `fishcut.json` cannot be read; undefined when there is none or it is one this code reads. */
function unreadableNamespace(source: DraftFolder): string | undefined {
	const f = source.files.find((x) => x.path === NAMESPACE_FILE);
	if (!f) return undefined;
	if (f.kind !== "json") return "it is not JSON";
	const v = toJs(f.doc.root);
	if (isNamespace(v)) return undefined;
	const o = asObj(v);
	if (o?.schema !== NAMESPACE_SCHEMA)
		return `its schema is ${JSON.stringify(o?.schema ?? null)}`;
	return `its version is ${JSON.stringify(o.version ?? null)}; this Fishcut reads version ${NAMESPACE_VERSION} only`;
}

const kinds = createDefaultKinds();
const segDefaults = (kind: string) => kinds.get(kind)?.segmentDefaults() ?? {};
const assetDefaults = (kind: string) => kinds.get(kind)?.assetDefaults() ?? {};

const LIST_KEYS = new Set(["lists_order", "shared_entries", "materials_other"]);

/** `content` of a CapCut text material with every style range naming the font file `path`. */
function withFontPath(content: string, path: string): string {
	const raw = JSON.parse(content) as Obj;
	const styles = Array.isArray(raw.styles) ? (raw.styles as Obj[]) : [];
	return pyJson(
		{
			...raw,
			styles: styles.map((s) => ({ ...s, font: { path, id: "" } })),
		},
		content,
	);
}

/** `content` of a CapCut text material with its `text` replaced; style ranges that ended at the old end follow. */
export function replaceContentText(content: string, text: string): string {
	const doc = parseJson(content);
	const root = doc.root;
	if (root.t !== "obj") return content;
	const t = member(root, "text");
	if (t?.value.t !== "str") return content;
	const oldLen = codePoints(decodeString(t.value.raw));
	const newLen = codePoints(text);
	t.value.raw = encodeString(text);
	const styles = member(root, "styles")?.value;
	if (styles?.t === "arr")
		for (const e of styles.items) {
			if (e.value.t !== "obj") continue;
			const range = member(e.value, "range")?.value;
			if (range?.t !== "arr" || range.items.length !== 2) continue;
			const end = range.items[1]?.value;
			if (end?.t === "num" && Number(end.raw) === oldLen)
				end.raw = String(newLen);
		}
	return serializeJson(doc);
}

/** A `loudnesses` entry with the core 음량 맞춤 values: on with the target, or off (the target CapCut kept stays). */
function patchLoudness(v: Obj, base: AudioFields, want: AudioFields): Obj {
	const out: Obj = { ...v };
	if (want.target !== undefined) {
		out.enable = true;
		out.target_loudness = want.target;
	} else out.enable = false;
	if (want.source !== base.source) {
		const param = asObj(v.loudness_param) ?? {};
		out.loudness_param =
			want.source === undefined
				? null
				: { ...param, avg_loudness: want.source };
	}
	return out;
}

/** The end of the last of `spans` (start, length): 0 when there is none. */
const lastEnd = (spans: readonly (readonly [number, number])[]): number =>
	spans.reduce((m, [start, length]) => Math.max(m, start + length), 0);

function visitInstanceIds(value: Json, visit: (id: string) => void): void {
	if (Array.isArray(value))
		for (const item of value) visitInstanceIds(item, visit);
	else if (isObj(value)) {
		if (typeof value.id === "string") visit(value.id);
		for (const child of Object.values(value)) visitInstanceIds(child, visit);
	}
}

/**
 * A copy of a node that CapCut keys by id must not share any instance id with the original (CapCut never sees two owners
 * of one id): every nested object with an uppercase-UUID `id` gets a new one derived from `salt`, and every string that
 * names an old one follows. A supplied root id also remaps references to the original root. Resource ids stay.
 */
export function freshenIds(value: Json, salt: string, rootId?: string): Json {
	const map = new Map<string, string>();
	const original = asObj(value)?.id;
	if (rootId !== undefined && typeof original === "string")
		map.set(original, rootId);
	visitInstanceIds(value, (id) => {
		if (CAPCUT_ID.test(id) && !map.has(id))
			map.set(id, derivedId("nested", salt, id));
	});
	if (map.size === 0) return value;
	const swap = (v: Json): Json => {
		if (typeof v === "string") return map.get(v) ?? v;
		if (Array.isArray(v)) return v.map(swap);
		if (isObj(v))
			return Object.fromEntries(
				Object.entries(v).map(([k, x]) => [k, swap(x)]),
			);
		return v;
	};
	return swap(value);
}

/**
 * CapCut's fields for a track the core made (a paste onto a busy spot opens an overlay track): the type follows what
 * its first 조각 is (the material list its asset came from), `flag: 2` marks a picture overlay like CapCut's own.
 */
function newTrackFields(t: Track, assets: ReadonlyMap<string, Asset>): Obj {
	const first = t.segments[0];
	const list = first
		? asObj(assets.get(first.asset_id)?.capcut)?.list
		: undefined;
	const type =
		t.type === "audio" || list === "audios"
			? "audio"
			: list === "texts"
				? "text"
				: list === "stickers"
					? "sticker"
					: list === "effects"
						? "filter"
						: "video";
	return {
		type,
		flag: type === "video" ? 2 : 0,
		attribute: 0,
		name: "",
		is_default_name: true,
	};
}

interface PoolEntry {
	readonly id: string;
	readonly value: Obj;
	readonly donor: JsonNode | undefined;
}

export interface WriteOptions {
	/** Keep files the CapCut app regenerates (`.bak`, `.tmp`) as they are in the source. Always true today. */
	readonly keepGenerated?: boolean;
	/**
	 * The folder of a CapCut effect bundle in this Mac's CapCut cache, or undefined when it is not there: a CapCut
	 * animation the draft does not have yet is written only with its bundle's path (animation.ts).
	 */
	readonly effectBundle?: (resourceId: string) => string | undefined;
	/** This Mac's CapCut cache, as the import saw it: an animation the import did not draw is kept as it is. */
	readonly cache?: CacheCheck;
	/** Where the fonts of a text are (text.ts): import and write must agree on it. */
	readonly fonts?: FontLookup;
	/**
	 * The document's font names follow each text's font file (a draft project, text-fonts.ts): the default font's name on
	 * a text whose file is on this Mac says the file came after the text was read, not that somebody changed the font.
	 */
	readonly fontNamesFollow?: boolean;
}

export function documentToDraft(
	input: VideoDocument,
	source: DraftFolder,
	options: WriteOptions = {},
): DraftFolder {
	const bag = input.capcut;
	const causes: string[] = [];
	if (!bag)
		throw new DraftWriteUnsupported([
			"the document has no CapCut fields (it was not imported from a draft)",
		]);
	const unreadable = unreadableNamespace(source);
	if (unreadable !== undefined)
		throw new DraftNamespaceUnknown(
			`${source.root}/${NAMESPACE_FILE}`,
			unreadable,
		);
	const tl = jsonOf(source, source.timelinePath);
	if (tl?.root.t !== "obj")
		throw new DraftReadError(`no timeline file ${source.timelinePath}`);
	const donorRoot = tl.root;
	const donorInfo = asObj(toJs(donorRoot)) as Obj;
	const donorCompounds = compoundVerdicts(donorInfo);
	const draftId = typeof donorInfo.id === "string" ? donorInfo.id : "";
	// nodes the core made (an inserted 조각, its asset, a new track) get their CapCut shape first (new-entries.ts)
	const made = withNewEntries(input, donorInfo);
	const doc = made.doc;

	// donor lookups
	const donorNodes = new Map<string, JsonNode>();
	const index = (n: JsonNode | undefined) => {
		if (n?.t !== "arr") return;
		for (const e of n.items)
			if (e.value.t === "obj") {
				const id = member(e.value, "id")?.value;
				if (id?.t === "str") donorNodes.set(decodeString(id.raw), e.value);
			}
	};
	// followers of a tracked object, by segment id (motion-data.ts)
	const { followers } = resolveTracking({
		info: donorInfo,
		readJson: (rel) => {
			const f = jsonOf(source, rel);
			return f ? toJs(f.root) : undefined;
		},
	});
	const donorTracksNode = member(donorRoot, "tracks")?.value;
	index(donorTracksNode);
	const donorMatNode = member(donorRoot, "materials")?.value;
	const donorTrackIds = new Set(donorNodes.keys());
	if (donorTracksNode?.t === "arr")
		for (const t of donorTracksNode.items) {
			if (t.value.t !== "obj") continue;
			index(member(t.value, "segments")?.value);
		}
	const donorSegIds = new Set(
		[...donorNodes.keys()].filter((k) => !donorTrackIds.has(k)),
	);
	const donorMats = new Map<string, JsonNode>();
	if (donorMatNode?.t === "obj")
		for (const m of donorMatNode.members) {
			if (m.value.t !== "arr") continue;
			for (const e of m.value.items)
				if (e.value.t === "obj") {
					const id = member(e.value, "id")?.value;
					if (id?.t === "str") donorMats.set(decodeString(id.raw), e.value);
				}
		}
	// who owned which entry in the donor, and how many 조각 used each material
	const donorOwner = new Map<string, string>();
	// a new node is spelled like its CapCut template, as an imported one is spelled like the draft
	for (const [id, n] of made.nodes)
		if (!donorNodes.has(id)) donorNodes.set(id, n);
	for (const [id, n] of made.entries)
		if (!donorMats.has(id)) donorMats.set(id, n);
	const donorUse = new Map<string, number>();
	const donorSegs = new Map<string, Obj>();
	for (const t of (donorInfo.tracks as Json[]) ?? [])
		for (const s of (asObj(t)?.segments as Json[]) ?? []) {
			const so = asObj(s) as Obj;
			const sid = so.id as string;
			donorSegs.set(sid, so);
			for (const r of [
				so.material_id,
				...((so.extra_material_refs as Json[]) ?? []),
			])
				if (typeof r === "string") {
					if (!donorOwner.has(r)) donorOwner.set(r, sid);
					donorUse.set(r, (donorUse.get(r) ?? 0) + 1);
				}
		}

	const ids: { [coreId: string]: string } = {};
	const outId = (coreId: string, purpose: "seg" | "track"): string => {
		if (
			donorTrackIds.has(coreId) ||
			donorSegIds.has(coreId) ||
			CAPCUT_ID.test(coreId)
		)
			return coreId;
		const id = derivedId(purpose, draftId, coreId);
		ids[coreId] = id;
		return id;
	};

	const assetsById = new Map<string, Asset>(doc.assets.map((a) => [a.id, a]));
	const refsOf = new Map<string, string[]>();
	const presentSegs = new Set<string>();
	for (const t of doc.tracks)
		for (const s of t.segments) {
			presentSegs.add(outId(s.id, "seg"));
			let refs = refsOf.get(s.asset_id);
			if (refs === undefined) {
				refs = [];
				refsOf.set(s.asset_id, refs);
			}
			refs.push(s.id);
		}

	const hints: DonorHints = new WeakMap();
	const pool = new Map<string, Map<string, PoolEntry>>(); // list -> id -> entry (insertion order = new items' order)
	const addPool = (list: string, e: PoolEntry) => {
		let l = pool.get(list);
		if (!l) {
			l = new Map();
			pool.set(list, l);
		}
		l.set(e.id, e);
	};
	// A copied shared audio entry must not take an existing id, even an orphan the source draft preserves.
	let occupiedAudioEntryIds: Set<string> | undefined;
	const cloneSharedAudioEntry = (
		value: Obj,
		sid: string,
		originalId: string,
		list: string,
	) => {
		const reserved = occupiedAudioEntryIds ?? new Set<string>();
		if (!occupiedAudioEntryIds) {
			const reserve = (id: string) => reserved.add(id.toUpperCase());
			visitInstanceIds(donorInfo, reserve);
			visitInstanceIds(doc as unknown as Json, reserve);
			occupiedAudioEntryIds = reserved;
		}
		for (let attempt = 0; attempt < 16; attempt++) {
			const id =
				attempt === 0
					? derivedId("entry", sid, originalId)
					: derivedId("entry", sid, originalId, String(attempt));
			const clone = freshenIds(value, id, id) as Obj;
			const copiedIds: string[] = [];
			visitInstanceIds(clone, (key) => {
				if (CAPCUT_ID.test(key)) copiedIds.push(key);
			});
			const distinct = new Set(copiedIds);
			if (
				distinct.size !== copiedIds.length ||
				copiedIds.some((key) => reserved.has(key))
			)
				continue;
			for (const key of distinct) reserved.add(key);
			return { id, value: clone, donor: donorMats.get(originalId) };
		}
		causes.push(
			`${sid}: cannot assign distinct ids to the copied shared ${list} entry`,
		);
		return undefined;
	};
	const claimed = new Set<string>();
	const keyframeClones: { [list: string]: Json[] } = {};
	const keyframesById = new Map<string, { list: string; value: Obj }>();
	for (const [list, items] of Object.entries(asObj(bag.keyframes) ?? {})) {
		if (!Array.isArray(items)) continue;
		for (const item of items) {
			const value = asObj(item);
			if (value && typeof value.id === "string" && !keyframesById.has(value.id))
				keyframesById.set(value.id, { list, value });
		}
	}
	const emittedAssets: { matId: string; asset: Asset }[] = [];

	/** The font a text's values are compared in: the one they were read with, else the entry's (a name set by hand). */
	const readFont = (entry: Obj, props: Props, fonts: FontLookup) => {
		const was = fontReadWith(entry, props, doc.canvas.width, fonts);
		return was && (was.font || options.fontNamesFollow)
			? was.font
			: fonts(entry);
	};
	const materialOf = (a: Asset, matId: string): Obj | undefined => {
		const ab = a.capcut;
		if (!ab) {
			causes.push(`asset ${a.id} has no CapCut fields`);
			return undefined;
		}
		const { list: _l, ...rest } = ab as Obj;
		const value: Obj = { ...rest, id: matId };
		const p = a.props;
		if (
			(a.kind === "video" || a.kind === "image" || a.kind === COMPOUND_KIND) &&
			(ab as Obj).list !== "stickers"
		) {
			if ((a.name ?? "") !== ((rest.material_name as string | undefined) ?? ""))
				value.material_name = a.name ?? "";
			for (const k of ["width", "height"] as const)
				if (p[k] !== rest[k]) value[k] = p[k] as Json;
			if (a.kind === "video" || a.kind === COMPOUND_KIND) {
				if (p.duration_us !== rest.duration)
					value.duration = p.duration_us as Json;
				if (
					typeof rest.has_audio === "boolean" &&
					p.has_audio !== rest.has_audio
				)
					value.has_audio = p.has_audio as Json;
			}
		} else if (a.kind === "audio") {
			if ((a.name ?? "") !== ((rest.name as string | undefined) ?? ""))
				value.name = a.name ?? "";
			if (p.duration_us !== rest.duration)
				value.duration = p.duration_us as Json;
		} else if (a.kind === "text") {
			const base = textOfContent(rest.content);
			if (
				typeof p.text === "string" &&
				p.text !== base &&
				typeof rest.content === "string"
			)
				value.content = replaceContentText(rest.content, p.text);
			// the look: what the core text props say against what the draft's own material maps to (text.ts)
			const ctx = {
				canvasWidth: doc.canvas.width,
				font: options.fonts ? readFont(rest, p, options.fonts) : undefined,
			};
			const read = readText(rest, ctx);
			if (!("refused" in read)) {
				const w = writeText(
					value,
					{ ...assetDefaults("text"), ...read.props },
					p,
					ctx,
				);
				Object.assign(value, w.material);
				for (const k of w.unsupported)
					causes.push(
						`${a.id}: the text prop ${k} cannot be written to CapCut's fields`,
					);
			}
			// the font file: the entry and every style range name it, as CapCut writes a font picked from a file
			const baseFile =
				typeof rest.font_path === "string" && rest.font_path.startsWith("/")
					? rest.font_path
					: undefined;
			if (p.font_file !== baseFile) {
				const file = p.font_file;
				if (typeof file !== "string" || !file.startsWith("/"))
					causes.push(
						`${a.id}: font_file can change to another font file (an absolute path), not be removed`,
					);
				else if (typeof value.content === "string") {
					value.font_path = file;
					value.font_id = "";
					value.font_resource_id = "";
					value.font_name = "";
					value.content = withFontPath(value.content, file);
				}
			}
		}
		return value;
	};

	const tracksOut: Obj[] = [];
	const trackCap = new Map<string, Obj>();
	const matUse = new Map<string, number>();
	const cropOf = new Map<string, string>(); // material id -> crop written (JSON)
	const donorCanvas = canvasOf(donorInfo.canvas_config, donorInfo.fps);
	const sharedOf = (list: string, id: string): Obj | undefined => {
		const items = asObj(bag.shared_entries)?.[list];
		return Array.isArray(items)
			? (items.map((x) => asObj(x)).find((x) => x?.id === id) ?? undefined)
			: undefined;
	};
	for (const [ti, t] of doc.tracks.entries()) {
		const tcap: Obj =
			(t.capcut as Obj | undefined) ?? newTrackFields(t, assetsById);
		trackCap.set(t.id, tcap);
		const segsOut: Obj[] = [];
		for (const s of t.segments) {
			if (!WRITABLE_KINDS.has(s.kind)) {
				causes.push(
					`${s.id}: kind ${s.kind} has no CapCut material (only video, image, audio, text, compound, adjustment and capcut are written)`,
				);
				continue;
			}
			if (!s.capcut) {
				causes.push(
					`${s.id}: a 조각 without CapCut fields (new 조각 are made by split, not by adding yet)`,
				);
				continue;
			}
			const sid = outId(s.id, "seg");
			const { owned_entries: owned, ...sbag } = s.capcut as Obj;
			const out: Obj = { ...sbag, id: sid };
			const donorSeg = donorNodes.get(sid);
			// a compound 조각 is a video 조각 in the draft (its picture entry is a videos entry, docs/capcut/field-map.md)
			const kind = s.kind === COMPOUND_KIND ? "video" : s.kind;
			// the draft's own compound 조각 only, as unmapped.ts judged it on import (a new one has no CapCut shape yet)
			if (s.kind === COMPOUND_KIND) {
				const v = donorSeg ? donorCompounds.bySegment.get(sid) : undefined;
				if (!v) causes.push(`${s.id}: ${COMPOUND_UNMAPPED}`);
				else if (!v.drawn) causes.push(`${s.id}: ${v.reason}`);
			}
			// asset -> material id (clone when a copy of the 조각 shares a material CapCut kept one per 조각)
			const a = assetsById.get(s.asset_id);
			if (!a) {
				causes.push(`${s.id}: asset ${s.asset_id} is missing`);
				continue;
			}
			const ab = asObj(a.capcut);
			if (
				s.kind === "video" &&
				a.provenance?.provider === REVERSE_PROVIDER &&
				typeof ab?.reverse_path === "string" &&
				ab.reverse_path
			)
				out.reverse = true;
			if (ab && ab.list === null) {
				out.material_id = (ab.material_id as Json) ?? "";
			} else {
				const refs = refsOf.get(a.id) ?? [];
				let matId = a.id;
				if (refs.length > 1 && (donorUse.get(a.id) ?? 0) <= 1) {
					const ownerCore = donorOwner.get(a.id);
					const keep =
						refs.find((r) => outId(r, "seg") === ownerCore) ?? refs[0];
					if (keep !== s.id) matId = derivedId("mat", a.id, sid);
				}
				out.material_id = matId;
				if (!matUse.has(matId)) {
					matUse.set(matId, 1);
					const made = materialOf(a, matId);
					// an adjustment layer's strength is the `value` of its colour lookup entry
					if (made && s.kind === "adjustment") {
						// only when the core differs from what the reader made of the entry: an entry whose table the
						// reader cannot find (a path outside User Data) keeps its own value
						const baseLut = lookProps({
							effects: [made],
							mask: undefined,
						}).props;
						if (
							!jsonEquals(pick(baseLut, LUT_PROPS), pick(s.props, LUT_PROPS))
						) {
							const k = s.props.lut_intensity;
							const want = typeof k === "number" ? k : 1;
							const have = typeof made.value === "number" ? made.value : 1;
							if (want !== have) made.value = want;
						}
					}
					const value =
						made && matId !== a.id
							? ({ ...(freshenIds(made, matId) as Obj), id: matId } as Obj)
							: made;
					if (value && ab) {
						addPool(String(ab.list), {
							id: matId,
							value,
							donor: donorMats.get(a.id),
						});
						emittedAssets.push({ matId, asset: a });
					}
				}
			}
			// entries the 조각 owns
			const refsOut: Json[] = [];
			const entries = Array.isArray(owned) ? owned : [];
			// audio fields: the entries that hold them are patched, or made, when the core values differ from the base copy
			const soundTimed = kind === "video" || kind === "audio";
			const ownedOf = (list: string): Obj | undefined => {
				for (const x of entries) {
					const o = asObj(x);
					if (o && o.list === list && "value" in o) return asObj(o.value);
				}
				return undefined;
			};
			const speed = writeSpeedCurve(s, sbag, segmentSpeedEntries(doc, s));
			const patchedSpeed = speed && "entry" in speed ? speed : undefined;
			if (speed && "refused" in speed) causes.push(`${s.id}: ${speed.refused}`);
			if (patchedSpeed) out.speed = patchedSpeed.entry.speed as number;
			const firstFade = entries
				.map(asObj)
				.find((e) => e?.list === "audio_fades");
			const fade =
				typeof firstFade?.ref === "string"
					? sharedOf("audio_fades", firstFade.ref)
					: asObj(firstFade?.value);
			const firstPanning = entries
				.map(asObj)
				.find((e) => e?.list === "audio_pannings");
			const panning =
				typeof firstPanning?.ref === "string"
					? sharedOf("audio_pannings", firstPanning.ref)
					: asObj(firstPanning?.value);
			const baseAudio = readAudioFields(
				fade,
				ownedOf("loudnesses"),
				sbag,
				panning,
			);
			const wantAudio = audioFieldsOf(s.props);
			const fadeFields = {
				fade_in_duration: wantAudio.fade_in_us,
				fade_out_duration: wantAudio.fade_out_us,
			};
			const panFields = audioPanningFieldsOf(wantAudio.pan);
			const fadesChanged =
				soundTimed &&
				(wantAudio.fade_in_us !== baseAudio.fade_in_us ||
					wantAudio.fade_out_us !== baseAudio.fade_out_us);
			const loudChanged =
				soundTimed &&
				(wantAudio.target !== baseAudio.target ||
					wantAudio.source !== baseAudio.source);
			const panChanged =
				soundTimed && (wantAudio.pan ?? 0) !== (baseAudio.pan ?? 0);
			// CapCut's automatic beat marks of an audio 조각 (its beats entry); nothing is drawn
			const wantBeats = s.props.ai_beats === true;
			const beatsChanged =
				kind === "audio" &&
				(ownedOf("beats")?.enable_ai_beats === true) !== wantBeats;
			const patched = new Set<string>();
			/** A shared fade or panning entry this 조각 changes: it gets its own copy, and `mark` says the field is written. */
			const ownCopy = (ref: string, value: Obj, list: string, mark: string) => {
				const clone = cloneSharedAudioEntry(value, sid, ref, list);
				if (clone) {
					refsOut.push(clone.id);
					addPool(list, clone);
				}
				patched.add(mark);
			};
			// colour adjustments and the mask (look.ts): the entries are patched, made or dropped when the core differs
			const lookPicture = kind === "video" || kind === "image";
			const ownedList = (list: string) =>
				entries
					.map((x) => asObj(x))
					.filter((x) => x?.list === list && x !== undefined && "value" in x)
					.map((x) => asObj((x as Obj).value));
			const baseLook = lookPicture
				? lookProps({
						effects: ownedList("effects"),
						mask: ownedList("common_mask")[0],
						chroma: ownedList("chromas")[0],
						curves: ownedList("color_curves")[0],
						primaryWheels: ownedList("primary_color_wheels")[0],
						logWheels: ownedList("log_color_wheels")[0],
						hsl: ownedList("hsl")[0],
						enableHsl: sbag.enable_hsl,
						enableCurves: sbag.enable_color_curves,
						enableWheels: sbag.enable_color_wheels,
						enableAdjust: sbag.enable_adjust,
					}).props
				: {};
			const wantLook = pick(s.props, LOOK_PROPS);
			// each group is written only when its own core values differ from what the reader made of the base entries: the
			// other entries keep their bytes (a disabled group, a table or mask shape the reader cannot draw, a clamped value)
			const groupChanged = (props: readonly string[]) =>
				lookPicture &&
				!jsonEquals(pick(baseLook, props), pick(wantLook, props));
			const lutChanged = groupChanged(LUT_PROPS);
			const hslChanged = groupChanged(HSL_PROPS);
			const chromaChanged = groupChanged(CHROMA_PROPS);
			const curvesChanged = groupChanged(CURVE_PROPS);
			const wheelsChanged = groupChanged(WHEEL_PROPS);
			const blendChanged = groupChanged(BLEND_PROPS);
			const maskChanged = groupChanged(MASK_PROPS);
			const changedAdjust = new Set(
				Object.values(ADJUST_TYPES).filter((p) => groupChanged([p])),
			);
			const changedMask = new Set(MASK_PROPS.filter((p) => groupChanged([p])));
			const lookChanged =
				lookPicture && !jsonEquals(pick(baseLook, LOOK_PROPS), wantLook);
			/** Whether the core gives any of `props` a value. */
			const wants = (props: readonly string[]) =>
				props.some((p) => wantLook[p] !== undefined);
			const adjustSeen = new Set<string>();
			// the lists of the look entries the 조각 owns (when its look changed)
			const seen = new Set<unknown>();
			let blendSeen = false;
			let lutSeen = false;
			const lutBase = lookPicture
				? lutEntryOf(ownedList("effects"))
				: undefined;
			for (const raw of entries) {
				const e = asObj(raw);
				if (!e) continue;
				if (e.list === null) {
					refsOut.push((e.ref as Json) ?? "");
					continue;
				}
				if (!("value" in e)) {
					if (
						e === firstFade &&
						fadesChanged &&
						fade &&
						typeof e.ref === "string"
					)
						ownCopy(e.ref, { ...fade, ...fadeFields }, "audio_fades", "f");
					else if (
						e === firstPanning &&
						panChanged &&
						panning &&
						typeof e.ref === "string"
					)
						ownCopy(e.ref, { ...panning, ...panFields }, "audio_pannings", "p");
					else refsOut.push(e.ref as Json);
					continue;
				}
				let v = asObj(e.value) as Obj;
				if (lookChanged) seen.add(e.list);
				if (patchedSpeed?.previous === v && e.list === "speeds")
					v = patchedSpeed.entry;
				if (lookChanged && e.list === "effects" && lutBase && v === lutBase) {
					lutSeen = true;
					if (lutChanged) {
						if (wantLook.lut === undefined) continue;
						if (wantLook.lut !== lutRelPath(v))
							causes.push(
								`${s.id}: the colour lookup changed, but a lookup's table lives in the local CapCut cache and an entry cannot swap it`,
							);
						else {
							const want = (wantLook.lut_intensity as number | undefined) ?? 1;
							if (want !== v.value) v = { ...v, value: want };
						}
					}
				}
				if (lookChanged && e.list === "effects") {
					const prop = ADJUST_TYPES[String(v.type)];
					if (prop !== undefined) {
						adjustSeen.add(prop);
						// a disabled group stays as it is until the user changes a 조정: then the entries are made to
						// match the core, which shows only what the core holds
						const reenabled =
							sbag.enable_adjust === false && changedAdjust.size > 0;
						if (changedAdjust.has(prop) || reenabled) {
							const want = (wantLook[prop] as number | undefined) ?? 0;
							if (want !== v.value) v = { ...v, value: want };
						}
					}
				}
				if (lookChanged && e.list === "hsl" && hslChanged)
					v = patchHslEntry(v, wantLook);
				if (lookChanged && e.list === "chromas" && chromaChanged) {
					if (wantLook.chroma_color === undefined) continue;
					v = patchChromaEntry(v, wantLook);
				}
				if (lookChanged && e.list === "color_curves" && curvesChanged) {
					if (!wants(CURVE_PROPS)) continue;
					v = patchCurveEntry(v, wantLook);
				}
				if (
					lookChanged &&
					wheelsChanged &&
					(e.list === "primary_color_wheels" || e.list === "log_color_wheels")
				) {
					if (!wants(WHEEL_PROPS)) continue;
					const family = e.list === "primary_color_wheels" ? "primary" : "log";
					v = patchWheelEntry(v, wantLook, family);
				}
				if (lookChanged && e.list === "effects" && v.type === "mix_mode") {
					blendSeen = true;
					if (blendChanged) {
						const mode = wantLook.blend;
						if (typeof mode !== "string" || mode === "normal") continue;
						if (!isCapcutBlendMode(mode))
							causes.push(
								`${s.id}: blend mode ${mode} has no CapCut mix mode resource`,
							);
						else if (blendModeOf(v) !== mode) v = patchBlendEntry(v, mode);
					}
				}
				if (lookChanged && e.list === "common_mask" && maskChanged) {
					if (wantLook.mask === undefined) continue;
					if (!maskShapeSame(v, wantLook.mask))
						causes.push(
							`${s.id}: the mask shape changed, but a mask's shape resource lives in the local CapCut cache and an entry cannot swap it`,
						);
					else v = { ...v, config: maskConfig(s.props, v.config, changedMask) };
				}
				if (beatsChanged && e.list === "beats" && !patched.has("b")) {
					patched.add("b");
					v = { ...v, enable_ai_beats: wantBeats };
				}
				if (fadesChanged && e.list === "audio_fades" && !patched.has("f")) {
					patched.add("f");
					v = { ...v, ...fadeFields };
				}
				if (loudChanged && e.list === "loudnesses" && !patched.has("l")) {
					patched.add("l");
					v = patchLoudness(v, baseAudio, wantAudio);
				}
				if (panChanged && e.list === "audio_pannings" && !patched.has("p")) {
					patched.add("p");
					v = { ...v, ...panFields };
				}
				const oldId = v.id as string;
				const own = donorOwner.get(oldId);
				let id = oldId;
				if (
					!(
						own === sid ||
						((own === undefined || !presentSegs.has(own)) &&
							!claimed.has(oldId))
					)
				)
					id = derivedId("entry", sid, oldId);
				if (claimed.has(id)) id = derivedId("entry", sid, oldId);
				claimed.add(id);
				refsOut.push(id);
				const fresh = id !== oldId;
				addPool(String(e.list), {
					id,
					value: fresh
						? ({ ...(freshenIds(v, id) as Obj), id } as Obj)
						: { ...v, id },
					donor: donorMats.get(oldId),
				});
			}
			const madeEntry = (list: string, value: Obj, name = list) => {
				const id = derivedId("entry", sid, `new-${name}`);
				claimed.add(id);
				refsOut.push(id);
				addPool(list, { id, value: { ...value, id }, donor: undefined });
			};
			if (patchedSpeed && !patchedSpeed.previous)
				madeEntry("speeds", patchedSpeed.entry);
			if (lookChanged) {
				for (const prop of changedAdjust) {
					const want = wantLook[prop];
					if (adjustSeen.has(prop) || typeof want !== "number" || want === 0)
						continue;
					const type = adjustTypeOf(prop) as string;
					madeEntry("effects", newAdjustEntry(type, want), `effects-${type}`);
				}
				if (hslChanged && wants(HSL_PROPS) && !seen.has("hsl"))
					causes.push(
						`${s.id}: a new HSL entry needs the colour-correction bundle of the local CapCut cache; give the 조각 an HSL adjustment in CapCut first`,
					);
				if (chromaChanged && wants(CHROMA_PROPS) && !seen.has("chromas")) {
					if (typeof wantLook.chroma_color !== "string")
						causes.push(
							`${s.id}: a new chroma key needs a colour before its strength or edge can be written`,
						);
					else madeEntry("chromas", newChromaEntry(wantLook));
				}
				if (curvesChanged && wants(CURVE_PROPS) && !seen.has("color_curves")) {
					madeEntry("color_curves", newCurveEntry(wantLook));
					out.enable_color_curves = true;
				}
				if (wheelsChanged) {
					const primarySeen = seen.has("primary_color_wheels");
					const logSeen = seen.has("log_color_wheels");
					const wantsPrimary = wants(PRIMARY_WHEEL_PROPS);
					const wantsLog =
						wants(LOG_WHEEL_PROPS) ||
						wantLook.log_range_down !== undefined ||
						wantLook.log_range_up !== undefined;
					if (wantsPrimary && !primarySeen)
						madeEntry(
							"primary_color_wheels",
							newWheelEntry(wantLook, "primary"),
						);
					if (wantsLog && !logSeen)
						madeEntry("log_color_wheels", newWheelEntry(wantLook, "log"));
					if (
						(sbag.enable_color_wheels === false && (primarySeen || logSeen)) ||
						wantsPrimary ||
						wantsLog
					)
						out.enable_color_wheels = true;
				}
				if (
					blendChanged &&
					typeof wantLook.blend === "string" &&
					wantLook.blend !== "normal" &&
					!blendSeen
				) {
					if (isCapcutBlendMode(wantLook.blend))
						madeEntry("effects", newBlendEntry(wantLook.blend));
					else
						causes.push(
							`${s.id}: blend mode ${wantLook.blend} has no CapCut mix mode resource`,
						);
				}
				if (lutChanged && wantLook.lut !== undefined && !lutSeen)
					causes.push(
						`${s.id}: a new colour lookup needs a table from the local CapCut cache; give the 조각 a filter or LUT in CapCut first`,
					);
				if (
					maskChanged &&
					wantLook.mask !== undefined &&
					!seen.has("common_mask")
				)
					causes.push(
						`${s.id}: a new mask needs a shape resource from the local CapCut cache; give the 조각 a mask in CapCut first`,
					);
				if (sbag.enable_adjust === false && wants([...changedAdjust]))
					out.enable_adjust = true;
				if (
					sbag.enable_hsl === false &&
					seen.has("hsl") &&
					hslChanged &&
					wants(HSL_PROPS)
				)
					out.enable_hsl = true;
				if (
					sbag.enable_color_curves === false &&
					seen.has("color_curves") &&
					curvesChanged &&
					wants(CURVE_PROPS)
				)
					out.enable_color_curves = true;
			}
			if (beatsChanged && !patched.has("b"))
				causes.push(
					`${s.id}: the 조각 owns no beats entry to hold the automatic beat marks (an audio 조각 CapCut made has one)`,
				);
			if (fadesChanged && !patched.has("f"))
				madeEntry("audio_fades", {
					type: "audio_fade",
					fade_type: 0,
					...fadeFields,
				});
			if (loudChanged && !patched.has("l"))
				madeEntry(
					"loudnesses",
					patchLoudness(
						{
							type: "loudness",
							enable: false,
							time_range: null,
							file_id: "",
							target_loudness: 0.0,
							loudness_param: null,
						},
						baseAudio,
						wantAudio,
					),
				);
			if (panChanged && !patched.has("p"))
				madeEntry("audio_pannings", {
					type: "audio_panning",
					...panFields,
				});
			out.extra_material_refs = refsOut;

			// mapped fields
			const tr = asObj(sbag.target_timerange);
			if (!tr || tr.start !== s.at_us || tr.duration !== s.duration_us)
				out.target_timerange = {
					...(tr ?? {}),
					start: s.at_us,
					duration: s.duration_us,
				};
			const timed = kind === "video" || kind === "audio";
			const sr = asObj(sbag.source_timerange);
			if (timed && s.source && sr) {
				const bs = asInt(sr.start);
				const bd = asInt(sr.duration);
				const nd = s.source.out_us - s.source.in_us;
				if (bs !== s.source.in_us || bd !== nd)
					out.source_timerange = { ...sr, start: s.source.in_us, duration: nd };
				const baseDur = asInt(tr?.duration) ?? 0;
				const baseRatio = baseDur > 0 && bd !== undefined ? bd / baseDur : 1;
				const ratio = s.duration_us > 0 ? nd / s.duration_us : 1;
				if (
					!patchedSpeed &&
					Math.abs(ratio - baseRatio) > 1e-6 * Math.max(1, Math.abs(baseRatio))
				) {
					out.speed = ratio;
					for (const r of refsOut) {
						const pe = [...pool.values()]
							.map((l) => l.get(r as string))
							.find((x) => x);
						if (pe && pe.value.type === "speed" && pe.value.mode === 0)
							(pe as { value: Obj }).value = { ...pe.value, speed: ratio };
					}
				}
			}
			// a CapCut 조각 keeps its source range only in the CapCut field, so after a split or trim the core cannot say
			// which part of the source a piece plays: writing the base range would make each piece play the whole of it
			if (kind === CAPCUT_KIND && sr && tr && tr.duration !== s.duration_us)
				causes.push(
					`${s.id}: a CapCut 조각 with a source range changed its length (split or trim), and the core does not know which part of the source it plays now`,
				);
			if (timed && wantAudio.keep_pitch !== baseAudio.keep_pitch)
				out.is_tone_modify = !wantAudio.keep_pitch;
			if (
				timed &&
				typeof sbag.volume === "number" &&
				typeof s.props.volume === "number" &&
				s.props.volume !== Math.min(sbag.volume, VOLUME_MAX)
			)
				out.volume = s.props.volume;
			// placement of a picture (picture.ts): written only where the core differs from what the base maps to
			if (
				(kind === "video" || kind === "image" || kind === "text") &&
				ab &&
				donorCanvas
			) {
				const main = isMainTrack(ti, tcap);
				const fillE = entries
					.map((x) => asObj(x))
					.find((x) => x?.list === "canvases");
				const baseFill =
					fillE && "value" in fillE
						? asObj(fillE.value)
						: typeof fillE?.ref === "string"
							? sharedOf("canvases", fillE.ref)
							: undefined;
				const base = pictureProps({
					clip: sbag.clip,
					crop: ab.crop,
					fill: main ? baseFill : undefined,
					width: asInt(ab.width) ?? 1,
					height: asInt(ab.height) ?? 1,
					canvasWidth: donorCanvas.width,
					canvasHeight: donorCanvas.height,
				});
				if ("refused" in base)
					causes.push(
						`${s.id}: its CapCut placement cannot be read (${base.refused})`,
					);
				else {
					if (
						!jsonEquals(
							pick(s.props, PICTURE_PROPS),
							pick(base.props, PICTURE_PROPS),
						)
					) {
						const w = pictureClip(
							s.props,
							{ clip: sbag.clip, crop: ab.crop },
							{
								width: (a.props.width as number) ?? 1,
								height: (a.props.height as number) ?? 1,
								canvasWidth: doc.canvas.width,
								canvasHeight: doc.canvas.height,
							},
						);
						out.clip = w.clip;
						if (w.crop) {
							const matId = out.material_id as string;
							const pe = pool.get(String(ab.list))?.get(matId);
							const key = JSON.stringify(w.crop);
							const prior = cropOf.get(matId);
							if (prior !== undefined && prior !== key)
								causes.push(
									`${s.id}: shares its picture entry with another 조각 that has a different crop`,
								);
							else if (pe) {
								cropOf.set(matId, key);
								(pe as { value: Obj }).value = { ...pe.value, crop: w.crop };
							}
						}
					}
					if (
						main &&
						!jsonEquals(
							pick(s.props, BACKDROP_PROPS),
							pick(base.props, BACKDROP_PROPS),
						)
					) {
						const canv = pool.get("canvases");
						const fid = refsOut.find(
							(r) => typeof r === "string" && canv?.has(r),
						) as string | undefined;
						const pe = fid === undefined ? undefined : canv?.get(fid);
						if (!pe || !baseFill)
							causes.push(
								`${s.id}: the background fill changed but the 조각 has no own canvases entry to write it in`,
							);
						else {
							const next = fillEntry(s.props, pe.value);
							if (typeof next === "string") causes.push(`${s.id}: ${next}`);
							else (pe as { value: Obj }).value = next;
						}
					}
				}
			}
			// keyframes of a picture (motion.ts): written only where the core differs from what the base maps to
			// (a text has no source: its keyframe times are 조각 times, which the frame without a source gives)
			if ((kind === "video" || kind === "image" || kind === "text") && ab) {
				const bs = asObj(sbag.source_timerange);
				const bIn = asInt(bs?.start);
				const bDur = asInt(bs?.duration);
				const baseFrame = keyframeFrame({
					clip: sbag.clip,
					crop: ab.crop,
					duration: asInt(tr?.duration) ?? s.duration_us,
					...(bIn !== undefined && bDur !== undefined
						? { source: { start: bIn, duration: bDur } }
						: {}),
				});
				const now = mappedColumns(s.keyframes);
				// the draft's baked motion and tracking lie over the own keyframes (motion-data.ts): the base columns are
				// what the reader makes of them, and an edit of such a 조각's keyframes cannot be written back
				const baseOwn = keyframesOf(sbag.common_keyframes, baseFrame).columns;
				const motions = [
					...bakedMotions(ab, {
						...(bIn !== undefined &&
						bDur !== undefined &&
						baseFrame.duration > 0
							? { source: { start: bIn, speed: bDur / baseFrame.duration } }
							: {}),
					}),
					...(followers.get(s.id) ?? []),
				];
				const basePlaced =
					motions.length > 0 && donorCanvas
						? pictureProps({
								clip: sbag.clip,
								crop: ab.crop,
								fill: undefined,
								width: asInt(ab.width) ?? 1,
								height: asInt(ab.height) ?? 1,
								canvasWidth: donorCanvas.width,
								canvasHeight: donorCanvas.height,
							})
						: undefined;
				const composed =
					basePlaced && !("refused" in basePlaced)
						? composeMotions(
								baseOwn,
								placementOf(basePlaced.props),
								baseFrame.duration,
								motions,
							)
						: baseOwn;
				// a composition the reader could not draw (a value out of range) left the own columns
				const laidOver =
					typeof composed !== "string" && !sameColumns(composed, baseOwn);
				const baseCols = typeof composed === "string" ? baseOwn : composed;
				if (laidOver && !sameColumns(now, baseCols)) {
					causes.push(
						`${s.id}: its keyframes are laid over by smart motion, object lock or motion tracking and cannot be rewritten`,
					);
				} else if (!sameColumns(now, baseCols)) {
					const cropped = CROP_EDGES.some(
						(k) => typeof s.props[k] === "number" && (s.props[k] as number) > 0,
					);
					const frame = {
						...keyframeFrame({
							clip: sbag.clip,
							crop: undefined,
							duration: s.duration_us,
							...(s.source && bs
								? {
										source: {
											start: s.source.in_us,
											duration: s.source.out_us - s.source.in_us,
										},
									}
								: {}),
						}),
						...(cropped ? { blocked: "a cropped picture" } : {}),
					};
					const w = commonKeyframesOf(now, sbag.common_keyframes, frame, sid);
					if (typeof w === "string") causes.push(`${s.id}: ${w}`);
					else out.common_keyframes = w;
				}
			}
			// animations of a picture or a text (animation.ts): the 조각's material_animations entry follows the core's slots.
			// A text's new animation is written with CapCut's text shape (material_type sticker), the same bundles.
			if (kind === "video" || kind === "image" || kind === "text") {
				const lists = pool.get("material_animations");
				const aid = refsOut.find(
					(r) => typeof r === "string" && lists?.has(r),
				) as string | undefined;
				const shared = refsOut.find(
					(r) =>
						typeof r === "string" &&
						!lists?.has(r) &&
						sharedOf("material_animations", r) !== undefined,
				) as string | undefined;
				const pe = aid === undefined ? undefined : lists?.get(aid);
				const base =
					pe?.value ??
					(shared ? sharedOf("material_animations", shared) : undefined);
				const w = animationEntryOf(
					s.props,
					base,
					s.duration_us,
					derivedId("material_animations", sid),
					options.effectBundle,
					options.cache,
					kind === "text" ? "text" : "picture",
				);
				if (w.refused) causes.push(`${s.id}: ${w.refused}`);
				else if (w.entry && !jsonEquals(w.entry, base ?? null)) {
					if (pe) (pe as { value: Obj }).value = w.entry;
					else if (shared)
						causes.push(
							`${s.id}: its animation entry is shared with another 조각 and cannot change for one`,
						);
					else if (
						Array.isArray(w.entry.animations) &&
						w.entry.animations.length > 0
					) {
						const id = w.entry.id as string;
						addPool("material_animations", {
							id,
							value: w.entry,
							donor: undefined,
						});
						refsOut.push(id);
					}
				}
			}
			if (!donorSeg) {
				// a copy: its own keyframes (inline ones and the draft-level entries its keyframe_refs name)
				const refs = Array.isArray(out.keyframe_refs) ? out.keyframe_refs : [];
				out.keyframe_refs = refs.map((r) => {
					if (typeof r !== "string") return r;
					const entry = keyframesById.get(r);
					if (entry) {
						const nid = derivedId("keyframe", sid, r);
						const clone = { ...(freshenIds(entry.value, nid) as Obj), id: nid };
						keyframeClones[entry.list] = [
							...(keyframeClones[entry.list] ?? []),
							clone,
						];
						return nid;
					}
					return r;
				});
				for (const k of Object.keys(out))
					if (
						![
							"id",
							"material_id",
							"extra_material_refs",
							"keyframe_refs",
						].includes(k)
					)
						out[k] = freshenIds(out[k] as Json, sid);
			}
			if (donorSeg) hints.set(out, donorSeg);
			else {
				// a copy of a 조각: spell like the one whose entries it carries
				const from = [...entries]
					.map((x) => asObj(asObj(x)?.value)?.id)
					.map((i) => (typeof i === "string" ? donorOwner.get(i) : undefined))
					.find((o) => o !== undefined);
				const n = from === undefined ? undefined : donorNodes.get(from);
				if (n) hints.set(out, n);
			}
			segsOut.push(out);
		}
		const tid = outId(t.id, "track");
		const tout: Obj = { ...tcap, id: tid, segments: segsOut };
		if (t.name !== (tcap.name ?? "")) tout.name = t.name;
		const dn = donorNodes.get(tid);
		if (dn) hints.set(tout, dn);
		tracksOut.push(tout);
	}
	if (causes.length > 0) throw new DraftWriteUnsupported(causes);
	reorderVideoTracks(doc, tracksOut, trackCap);

	// shared and unreferenced entries stay where they were
	const shared = asObj(bag.shared_entries) ?? {};
	for (const [list, items] of Object.entries(shared))
		if (Array.isArray(items))
			for (const it of items) {
				const o = asObj(it);
				if (o && typeof o.id === "string")
					addPool(list, { id: o.id, value: o, donor: donorMats.get(o.id) });
			}
	const order = asObj(bag.lists_order) ?? {};
	const materials: Obj = { ...(asObj(bag.materials_other) ?? {}) };
	const lists = new Set([...Object.keys(order), ...pool.keys()]);
	for (const list of lists) {
		const p = pool.get(list) ?? new Map<string, PoolEntry>();
		const done = new Set<string>();
		const items: Json[] = [];
		const put = (e: PoolEntry) => {
			done.add(e.id);
			if (e.donor) hints.set(e.value, e.donor);
			items.push(e.value);
		};
		for (const id of Array.isArray(order[list])
			? (order[list] as Json[])
			: []) {
			const e = typeof id === "string" ? p.get(id) : undefined;
			if (e) put(e);
		}
		for (const e of p.values()) if (!done.has(e.id)) put(e);
		materials[list] = items;
	}

	// the draft object
	const info: Obj = {};
	for (const [k, v] of Object.entries(bag)) if (!LIST_KEYS.has(k)) info[k] = v;
	info.tracks = tracksOut;
	if (Object.keys(keyframeClones).length > 0) {
		const kf = { ...(asObj(info.keyframes) ?? {}) };
		for (const [list, clones] of Object.entries(keyframeClones))
			kf[list] = [
				...(Array.isArray(kf[list]) ? (kf[list] as Json[]) : []),
				...clones,
			];
		info.keyframes = kf;
	}
	info.materials = materials;
	// the main track's magnet is CapCut's config.maintrack_adsorb (the main mark itself follows the track list)
	const first = doc.tracks[0];
	const firstCap = first ? trackCap.get(first.id) : undefined;
	if (first?.main && isMainTrack(0, firstCap)) {
		const cfg0 = asObj(info.config);
		if (cfg0 && (cfg0.maintrack_adsorb !== false) !== first.main.magnet)
			info.config = { ...cfg0, maintrack_adsorb: first.main.magnet };
	}
	const baseCanvas = canvasOf(info.canvas_config, info.fps);
	if (!baseCanvas || !jsonEquals(baseCanvas, doc.canvas)) {
		info.canvas_config = {
			...(asObj(info.canvas_config) ?? {}),
			width: doc.canvas.width,
			height: doc.canvas.height,
		};
		info.fps = fractionToFps(doc.canvas.fps);
	}
	const donorEnd = lastEnd(
		((donorInfo.tracks as Json[]) ?? []).flatMap((t) =>
			((asObj(t)?.segments as Json[]) ?? []).map((s) => {
				const tr = asObj(asObj(s)?.target_timerange);
				return [asInt(tr?.start) ?? 0, asInt(tr?.duration) ?? 0] as const;
			}),
		),
	);
	const newEnd = lastEnd(
		doc.tracks.flatMap((t) =>
			t.segments.map((s) => [s.at_us, s.duration_us] as const),
		),
	);
	if (newEnd !== donorEnd) info.duration = newEnd;

	const newRoot = spell(info as Plain, donorRoot, hints);
	const newTl: JsonDoc = { root: newRoot, tail: tl.tail };

	// meta
	const files: DraftFile[] = source.files.map((f) => f);
	const put = (path: string, file: DraftFile) => {
		const i = files.findIndex((f) => f.path === path);
		if (i >= 0) files[i] = file;
		else files.push(file);
	};
	put(source.timelinePath, {
		kind: "json",
		path: source.timelinePath,
		doc: newTl,
	});
	if (source.rootMirrorsTimeline && source.timelinePath !== "draft_info.json")
		put("draft_info.json", {
			kind: "json",
			path: "draft_info.json",
			doc: parseJson(serializeJson(newTl)),
		});
	const metaFile = files.find((f) => f.path === "draft_meta_info.json");
	if (metaFile?.kind === "json" && metaFile.doc.root.t === "obj") {
		const copy = parseJson(serializeJson(metaFile.doc));
		const root = copy.root;
		if (root.t === "obj") {
			const nm = member(root, "draft_name");
			if (nm?.value.t === "str" && decodeString(nm.value.raw) !== doc.name)
				nm.value.raw = encodeString(doc.name);
			const dur = member(root, "tm_duration");
			if (dur?.value.t === "num" && newEnd !== donorEnd)
				dur.value.raw = String(newEnd);
		}
		if (serializeJson(copy) !== serializeJson(metaFile.doc))
			put("draft_meta_info.json", {
				kind: "json",
				path: "draft_meta_info.json",
				doc: copy,
			});
	}

	// Fishcut-only data
	const ns = emptyNamespace();
	const nsSet = (
		group: "tracks" | "segments" | "assets",
		id: string,
		data: NodeData,
	) => {
		const g = ns[group] ?? {};
		ns[group] = g;
		g[id] = data;
	};
	const docNs: { [k: string]: Json } = {};
	if (doc.id !== projectIdOf(draftId, source.root)) docNs.id = doc.id;
	if (doc.frame !== undefined) docNs.frame = doc.frame;
	if (doc.style !== undefined) docNs.style = doc.style;
	if (doc.template_snapshot)
		docNs.template_snapshot = doc.template_snapshot as unknown as Json;
	if (doc.slots.length > 0) docNs.slots = doc.slots as unknown as Json;
	if (!jsonEquals(doc.script, { lines: [] }))
		docNs.script = doc.script as unknown as Json;
	if (doc.notes !== undefined) docNs.notes = doc.notes as unknown as Json;
	if (doc.guides !== undefined) docNs.guides = doc.guides as unknown as Json;
	if (doc.grid !== undefined) docNs.grid = doc.grid as unknown as Json;
	if (doc.language !== undefined) docNs.language = doc.language;
	if (doc.derived_from !== undefined)
		docNs.derived_from = doc.derived_from as unknown as Json;
	const loose = doc.assets.filter((a) => !a.capcut);
	if (loose.length > 0) docNs.assets = loose as unknown as Json;
	if (Object.keys(docNs).length > 0) ns.document = docNs;
	if (Object.keys(ids).length > 0) ns.ids = ids;
	const cfg = asObj(info.config);
	const derivedLayers = draftLayers(
		tracksOut,
		(to) => to?.type !== "audio",
	).layers;
	let ti = 0;
	const outPosition = new Map(tracksOut.map((to, i) => [to.id, i]));
	for (const t of doc.tracks) {
		const d: NodeData = {};
		if (t.muted) d.muted = true;
		if (t.hidden) d.hidden = true;
		if (t.locked) d.locked = true;
		const layerAt = outPosition.get(outId(t.id, "track"));
		if (
			t.type === "visual" &&
			t.layer !== (layerAt === undefined ? undefined : derivedLayers[layerAt])
		)
			d.layer = t.layer ?? null;
		const cap = trackCap.get(t.id) as Obj;
		const derivedMain =
			ti === 0 && cap.type === "video" && cap.flag === 0
				? { magnet: cfg?.maintrack_adsorb !== false }
				: undefined;
		if (!jsonEquals(t.main ?? null, derivedMain ?? null))
			d.main = (t.main ?? null) as Json;
		if (Object.keys(d).length > 0) nsSet("tracks", outId(t.id, "track"), d);
		const mainTrack = isMainTrack(ti, cap);
		ti++;
		for (const s of t.segments) {
			const sd: NodeData = {};
			const mapped = mappedSegmentProps(s.kind, mainTrack);
			if (
				!jsonEquals(
					without(s.props, mapped),
					without(segDefaults(s.kind), mapped),
				)
			)
				sd.props = without(s.props, mapped) as Json;
			if (s.timing !== "measured") sd.timing = s.timing;
			if (s.anchors) sd.anchors = s.anchors as unknown as Json;
			// a picture's placement columns live in the draft (motion.ts); the others are Fishcut-only
			const ownKeyframes =
				s.keyframes &&
				(s.kind === "video" ||
					s.kind === "image" ||
					s.kind === "text" ||
					s.kind === COMPOUND_KIND)
					? withColumns(s, {}).keyframes
					: s.keyframes;
			if (ownKeyframes) {
				const filtered = { ...ownKeyframes };
				if (s.kind === "video" || s.kind === "audio") delete filtered.speed;
				if (Object.keys(filtered).length > 0)
					sd.keyframes = filtered as unknown as Json;
			}
			if (s.edited) sd.edited = s.edited as unknown as Json;
			if (s.disabled) sd.disabled = true;
			if (s.stage3d_cut) sd.stage3d_cut = s.stage3d_cut as unknown as Json;
			if (Object.keys(sd).length > 0) nsSet("segments", outId(s.id, "seg"), sd);
		}
	}
	// Inner native drafts are kept verbatim. Store their clocks beside the outer clocks, keyed by global
	// native segment id. Loose Fishcut assets already carry their whole timeline in document.assets.
	const priorFile = jsonOf(source, NAMESPACE_FILE);
	const prior = priorFile ? toJs(priorFile.root) : undefined;
	const priorSegments = isNamespace(prior) ? prior.segments : undefined;
	const clocked = new Map<string, { clock: Json; priorNative?: string }>();
	// Keep an opaque clip's clock through an offline copy, including children of an opaque compound.
	// The signature check below discards it when the native segment disappeared or changed.
	for (const [id, fields] of Object.entries(priorSegments ?? {})) {
		const old = asObj(fields.source_clock);
		if (old && isObj(old.clock) && typeof old.native === "string")
			clocked.set(id, { clock: old.clock, priorNative: old.native });
	}
	const rememberClock = (s: Segment, id: string) => {
		if (s.source_clock)
			clocked.set(id, { clock: s.source_clock as unknown as Json });
		else if (s.kind !== CAPCUT_KIND) clocked.delete(id);
	};
	for (const t of doc.tracks)
		for (const s of t.segments)
			if (s.source_clock || clocked.size) rememberClock(s, outId(s.id, "seg"));
	for (const a of doc.assets)
		if (a.capcut && a.timeline) {
			// Inner CapCut ids are retained even for donors that do not use UUIDs.
			for (const t of a.timeline.tracks)
				for (const s of t.segments) rememberClock(s, s.id);
		}
	const signatures = writtenClockSignatures(info, new Set(clocked.keys()));
	for (const [id, { clock, priorNative }] of clocked) {
		const native = signatures.get(id);
		if (priorNative !== undefined && priorNative !== native) continue;
		if (!native)
			throw new DraftWriteUnsupported([
				`${id}: no native segment for its split source clock`,
			]);
		const sd: NodeData = ns.segments?.[id] ?? {};
		sd.source_clock = { native, clock };
		nsSet("segments", id, sd);
	}
	for (const { matId, asset } of emittedAssets) {
		const ad: NodeData = {};
		const mapped = MAPPED_ASSET_PROPS[asset.kind] ?? [];
		if (
			!jsonEquals(
				without(asset.props, mapped),
				without(assetDefaults(asset.kind), mapped),
			)
		)
			ad.props = without(asset.props, mapped) as Json;
		// the CapCut cache mark is not Fishcut's own value: import makes it again from the draft path (#1484)
		if (asset.provenance && asset.provenance.provider !== CAPCUT_CACHE_PROVIDER)
			ad.provenance = asset.provenance as unknown as Json;
		if (Object.keys(ad).length > 0) nsSet("assets", matId, ad);
	}
	const had = files.some((f) => f.path === NAMESPACE_FILE);
	if (!isEmptyNamespace(ns))
		put(NAMESPACE_FILE, {
			kind: "json",
			path: NAMESPACE_FILE,
			doc: parseJson(serializeNamespace(ns)),
		});
	else if (had)
		files.splice(
			files.findIndex((f) => f.path === NAMESPACE_FILE),
			1,
		);
	return { ...source, files } as DraftFolder;
}

export type { Segment, Track };

/**
 * Overlay order (feature `overlay-order`): when the document draws the video tracks in another order than their
 * `render_index` says, the draft is changed to say it. CapCut draws each 조각 by `render_index`, lowest first, and
 * lists the tracks in `tracks[]` order with `track_render_index` as the position: the video tracks (the main track
 * stays first and lowest) are put in the document's layer order, each 조각 gets its track's rank as `render_index`
 * (0 for the main track, then 1, 2 ...) and every `track_render_index` follows the new list. Documents whose order
 * already matches the draft are not touched, so an unedited draft writes back byte for byte.
 */
function reorderVideoTracks(
	doc: VideoDocument,
	tracksOut: Obj[],
	trackCap: Map<string, Obj>,
): void {
	const slots: number[] = [];
	for (const [i, t] of doc.tracks.entries()) {
		const cap = trackCap.get(t.id);
		if (t.type === "visual" && cap?.type === "video" && cap.flag !== 0)
			slots.push(i);
	}
	if (slots.length < 2) return;
	const derived = draftLayers(tracksOut, (to) => to?.type !== "audio").layers;
	const byDoc = [...slots].sort(
		(a, b) =>
			(doc.tracks[a]?.layer ?? 0) - (doc.tracks[b]?.layer ?? 0) || a - b,
	);
	const byDraft = [...slots].sort(
		(a, b) => (derived[a] ?? 0) - (derived[b] ?? 0) || a - b,
	);
	if (byDoc.every((x, k) => x === byDraft[k])) return;
	// the main track (first, flag 0) is rank 0 and stays where it is; the others take ranks 1..n in document order
	const base = tracksOut.findIndex(
		(to) => to.type === "video" && (asObj(to)?.flag as number) === 0,
	);
	const first = base >= 0 ? 1 : 0;
	const moved = byDoc.map((i) => tracksOut[i] as Obj);
	for (const [k, to] of moved.entries())
		for (const so of (to.segments as Json[]) ?? []) {
			const o = asObj(so);
			if (o && typeof o.render_index === "number") o.render_index = first + k;
		}
	slots.forEach((slot, k) => {
		tracksOut[slot] = moved[k] as Obj;
	});
	tracksOut.forEach((to, i) => {
		for (const so of (to.segments as Json[]) ?? []) {
			const o = asObj(so);
			if (o && typeof o.track_render_index === "number")
				o.track_render_index = i;
		}
	});
}
