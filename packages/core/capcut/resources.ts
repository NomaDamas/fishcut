// CapCut draft resource classifier (goal capcut-render, AC-3). Pure: it reads a parsed draft_info.json (plain JSON, not
// the Fishcut document model) and a list of this Mac's CapCut cache roots, and says for every item of the draft's
// `materials` lists (and for every file or id such an item points to) whether Fishcut draws it from the draft's own
// numbers (rendered), draws it from a file found in the cache or app bundle (local-cache), needs a file of the user
// (user-media) or does not draw it (not-supported, also when its file is in the cache: #1483). Nothing here touches
// the disk: the caller passes `exists`. "Drawn" follows the import: the colour and mask tables are look.ts's own, and
// resources.test.ts imports one entry of each effect type, mask shape and not-drawn kind to check the import agrees.
// See README.md.
import { animationHasPreset } from "./animation-rows.ts";
import {
	type CacheCheck,
	type CachePlace,
	cachePlace,
	inCapcutCache,
	locate,
	normalize,
	type PathLocation,
} from "./cache-place.ts";

export { type CacheCheck, type CachePlace, cachePlace, type PathLocation };

import {
	ADJUST_TYPES,
	blendModeOf,
	curvePropsOf,
	LUT_ENTRY_TYPES,
	lutRelPath,
	MASK_TYPES,
	wheelPropsOf,
} from "./look.ts";
import {
	isIdleTracking,
	resolveTracking,
	TRACKING_NOT_DRAWN,
} from "./motion-data.ts";
import { type ReverseUse, reverseMedia, reverseUses } from "./reverse.ts";
import { speedCurvePoints } from "./speed-curve.ts";
import {
	AUDIO_PAN_NOT_READ,
	COMPOUND_DRAWN,
	COMPOUND_PICTURE,
	COMPOUND_UNUSED,
	type CompoundVerdicts,
	compoundVerdicts,
	isPanSet,
	isSpeedCurve,
	REVERSE_NOT_DRAWN,
	SPEED_CURVE_NOT_READ,
} from "./unmapped.ts";

export type ResourceClass =
	| "rendered"
	| "local-cache"
	| "user-media"
	| "not-supported";
export const RESOURCE_CLASSES: readonly ResourceClass[] = [
	"rendered",
	"local-cache",
	"user-media",
	"not-supported",
];

export interface ResourceRecord {
	/** The `materials` key the item sits in. Items of a compound segment's inner draft are prefixed `drafts/`. */
	kind: string;
	/** Item id (the draft's own id, not a resource id). */
	id: string;
	/** The item's `type` field, `""` when it has none. */
	type: string;
	/** `item` is the materials item itself; every other role is a file or id the item points to. */
	role: string;
	/** Row id of docs/capcut/feature-table.md. */
	feature: string;
	class: ResourceClass;
	/** Always set. For not-supported: why. */
	reason: string;
	location: PathLocation;
	/** Path, address or resource id this record is about; `""` when the item has none. */
	ref: string;
	/** Whether the file exists on this Mac. `null` when not checked (in-draft files, addresses, no file). */
	present: boolean | null;
}

export interface ClassifyOptions extends CacheCheck {
	/**
	 * Optional: why Fishcut would refuse to copy this user file as media (media-check.ts `rejectionOf`). A present user
	 * file with a reason is `not-supported: media rejected <why>`, the same reason import gives.
	 */
	rejected?(path: string): string | undefined;
	/** Check a local file against the draft root using the same video checks as import. */
	reverseFile?(path: string): boolean;
	/**
	 * Whether import can draw this sticker file as a still picture (its media path rules and a picture header). Without
	 * it a sticker file that is not a frame sequence counts as drawn.
	 */
	stillPicture?(path: string): boolean;
	/** Read parsed JSON at a relative path within the draft folder. */
	readDraftJson?(relative: string): unknown;
}

export interface DraftResources {
	records: ResourceRecord[];
	/** Segment references (`material_id`, `extra_material_refs`) that point at no item. */
	dangling: number;
	/** Records whose class is not one of the four: always 0, the field makes a regression visible. */
	unclassified: number;
}

type Json = Record<string, unknown>;

const isObj = (x: unknown): x is Json =>
	typeof x === "object" && x !== null && !Array.isArray(x);
const objs = (x: unknown): Json[] => (Array.isArray(x) ? x.filter(isObj) : []);
const str = (x: unknown): string => (typeof x === "string" ? x : "");
const num = (x: unknown): number => (typeof x === "number" ? x : 0);
const nonEmpty = (x: unknown): boolean =>
	Array.isArray(x)
		? x.length > 0
		: isObj(x)
			? Object.keys(x).length > 0
			: x !== null && x !== undefined && x !== "" && x !== false && x !== 0;

// ---- records --------------------------------------------------------------------------------------------

interface Ctx {
	opts: ClassifyOptions;
	prefix: string;
	out: ResourceRecord[];
	/** The compound verdicts of the draft whose materials these are (unmapped.ts, the import's too). */
	compound: CompoundVerdicts;
	reverse: ReadonlyMap<string, ReverseUse>;
	/** Why import leaves a colour lookup entry of that draft undrawn although it reads lookups (`lookupUses`). */
	lookups: ReadonlyMap<string, string>;
	incompleteTracking: ReadonlySet<unknown>;
	/** The depth of that draft's own compound 조각 (1 for the draft). */
	depth: number;
}

interface Item {
	kind: string;
	e: Json;
}

type Where = Partial<Pick<ResourceRecord, "location" | "ref" | "present">>;

/** Records the item (`role` "item") or what it points to as `feature`: give it the class, the reason and where. */
const recorder =
	(ctx: Ctx, it: Item, role: string, feature: string) =>
	(cls: ResourceClass, reason: string, extra: Where = {}): void => {
		ctx.out.push({
			kind: ctx.prefix + it.kind,
			id: str(it.e.id),
			type: str(it.e.type),
			role,
			feature,
			class: cls,
			reason,
			location: extra.location ?? "none",
			ref: extra.ref ?? "",
			present: extra.present ?? null,
		});
	};

/**
 * The item is a file in the CapCut cache or app bundle: local-cache when it is there and Fishcut draws it, else
 * not-supported. With `drawn` false (the import does not read the kind) it is not-supported wherever the file is, and
 * the reason says where it is.
 */
function cachedFile(
	ctx: Ctx,
	it: Item,
	role: string,
	feature: string,
	raw: string,
	what: string,
	resourceId = "",
	drawn = true,
	why = "",
): void {
	const place = cachePlace(raw, ctx.opts);
	const push = recorder(ctx, it, role, feature);
	if (!drawn) {
		const where =
			place.kind === "cache"
				? "in this Mac's CapCut cache"
				: place.kind === "missing"
					? "missing from this Mac's CapCut cache"
					: place.kind === "none"
						? `no local file${resourceId ? ", server resource" : ""}`
						: place.kind === "in-draft"
							? "file inside the draft folder"
							: "user file";
		push(
			"not-supported",
			`${what} is not drawn by Fishcut${why ? `: ${why}` : ""} (${where})`,
			place.kind === "none"
				? { ref: resourceId }
				: place.kind === "in-draft"
					? { location: "in-draft", ref: raw }
					: place.kind === "user"
						? { location: "user", ref: raw, present: place.present }
						: {
								location: place.location,
								ref: raw,
								present: place.kind === "cache",
							},
		);
		return;
	}
	switch (place.kind) {
		case "none":
			push(
				"not-supported",
				`no local file for ${what}${resourceId ? " (server resource)" : ""}`,
				{ ref: resourceId },
			);
			return;
		case "user":
			push(
				"user-media",
				place.present
					? `user file for ${what}`
					: `user file for ${what} is missing`,
				{ location: "user", ref: raw, present: place.present },
			);
			return;
		case "in-draft":
			push("user-media", `${what} file inside the draft folder`, {
				location: "in-draft",
				ref: raw,
			});
			return;
		case "missing":
			push("not-supported", `missing from this Mac's CapCut cache: ${what}`, {
				location: place.location,
				ref: raw,
				present: false,
			});
			return;
		case "cache":
			push(
				"local-cache",
				`${what} found in this Mac's CapCut cache or app bundle`,
				{ location: place.location, ref: raw, present: true },
			);
	}
}

/**
 * A cache file that import opens as a media file (a sticker image, music, a video or photo of the cache). Import opens
 * the path exactly as the draft writes it (media-check.ts `locateMedia`), not the same file under this Mac's own CapCut
 * folder, so a cache path written under another user's folder is not drawn even when this Mac has that file (#1484).
 * The same rule (`inCapcutCache`) marks the imported asset as a CapCut cache file. A file that is at the path as
 * written but outside every CapCut root (the path only looks like CapCut's) is the person's own file, as import treats
 * it.
 */
function mediaInCache(
	ctx: Ctx,
	it: Item,
	role: string,
	feature: string,
	raw: string,
	what: string,
	resourceId = "",
	drawn = true,
): void {
	const looksCached = cachePlace(raw, ctx.opts).kind === "cache";
	const ours = inCapcutCache(raw, ctx.opts);
	if (
		looksCached &&
		!ours &&
		!raw.includes(";") &&
		ctx.opts.exists(normalize(raw))
	) {
		const ref = { location: "user" as const, ref: raw, present: true };
		const rejected = ctx.opts.rejected?.(normalize(raw));
		const push = recorder(ctx, it, role, feature);
		if (!drawn)
			push("not-supported", `${what} is not drawn by Fishcut (user file)`, ref);
		else if (rejected) push("not-supported", `media rejected ${rejected}`, ref);
		else push("user-media", `user file for ${what}`, ref);
		return;
	}
	const elsewhere = looksCached && !ours;
	cachedFile(
		ctx,
		it,
		role,
		feature,
		raw,
		what,
		resourceId,
		drawn && !elsewhere,
		elsewhere
			? "import opens the path as written, and this Mac has the file only under its own CapCut folder"
			: "",
	);
}

/** The item is a file of the user (or one CapCut wrote into the draft for the user). */
function userFile(
	ctx: Ctx,
	it: Item,
	role: string,
	feature: string,
	raw: string,
	what: string,
): void {
	const at = locate(raw, ctx.opts);
	const push = recorder(ctx, it, role, feature);
	if (at.location === "none") {
		push("not-supported", `${what} has no file path`);
	} else if (at.location === "in-draft") {
		push("user-media", `${what} file inside the draft folder`, {
			location: "in-draft",
			ref: raw,
		});
	} else if (
		at.location === "user" &&
		at.present &&
		ctx.opts.rejected?.(normalize(raw))
	) {
		push(
			"not-supported",
			`media rejected ${ctx.opts.rejected?.(normalize(raw))}`,
			{ location: "user", ref: raw, present: true },
		);
	} else if (at.location === "user") {
		push(
			"user-media",
			at.present ? `${what} file present` : `${what} file missing on this Mac`,
			{ location: "user", ref: raw, present: at.present },
		);
	} else if (at.location === "url") {
		push("not-supported", `${what} is a cloud address`, {
			location: "url",
			ref: raw,
		});
	} else {
		mediaInCache(ctx, it, role, feature, raw, what);
	}
}

const rendered = (ctx: Ctx, it: Item, feature: string, reason: string): void =>
	recorder(ctx, it, "item", feature)("rendered", reason);
const unsupported = (
	ctx: Ctx,
	it: Item,
	feature: string,
	reason: string,
	role = "item",
	ref = "",
): void => recorder(ctx, it, role, feature)("not-supported", reason, { ref });

/**
 * The colour lookup entries of one draft that import does not draw, with why. Import (to-document.ts) gives a picture
 * 조각 only the entries it alone names in `extra_material_refs` (named once in the whole draft and not a 조각's
 * `material_id`), and look.ts draws only the first lookup among them. A filter track 조각 draws its `material_id` entry.
 */
function lookupUses(tracks: unknown, effects: unknown): Map<string, string> {
	const lookup = new Set(
		objs(effects)
			.filter((e) => LUT_ENTRY_TYPES.has(str(e.type)))
			.map((e) => str(e.id)),
	);
	const segs = objs(tracks).flatMap((t) => objs(t.segments));
	const refsOf = (s: Json): string[] =>
		Array.isArray(s.extra_material_refs)
			? s.extra_material_refs.filter((r): r is string => typeof r === "string")
			: [];
	const asMaterial = new Set(segs.map((s) => str(s.material_id)));
	const named = new Map<string, number>();
	for (const s of segs)
		for (const r of refsOf(s)) named.set(r, (named.get(r) ?? 0) + 1);
	const out = new Map<string, string>();
	for (const s of segs) {
		let first = true;
		for (const r of refsOf(s)) {
			if (!lookup.has(r) || asMaterial.has(r)) continue;
			// a shared entry is not the 조각's own, so it does not take the first place either
			if (named.get(r) !== 1) {
				out.set(r, "an entry several 조각 share is not given to any of them");
				continue;
			}
			if (!first)
				out.set(
					r,
					"more colour lookup entries are not drawn, only a 조각's first one",
				);
			first = false;
		}
	}
	return out;
}

// ---- kinds ------------------------------------------------------------------------------------------------

/**
 * CapCut adjustment types the import does not draw (look.ts `ADJUST_TYPES` holds the drawn ones). They are values, not
 * bundles: at 0 they change no pixel, any other value is not drawn (look.ts notes `effect type <t> is not drawn`).
 */
export const ADJUST_NOT_DRAWN: readonly string[] = [
	"white",
	"tone",
	"hue",
	"vignette",
	"grain",
	"fade",
	"light_sensation",
	"sharpness",
	"exposure",
];

function mediaItem(ctx: Ctx, it: Item): void {
	const { e } = it;
	const photo = str(e.type) === "photo";
	// a compound 조각's picture entry has no file: it is drawn from its drafts entry, or not, as unmapped.ts judges
	const compound = ctx.compound.byPicture.get(str(e.id));
	if (compound?.drawn) rendered(ctx, it, "compound", COMPOUND_PICTURE);
	else if (compound) unsupported(ctx, it, "compound", compound.reason);
	else
		userFile(
			ctx,
			it,
			"item",
			photo ? "media-photo" : "media-video",
			str(e.path),
			photo ? "photo" : "video",
		);
	const use = ctx.reverse.get(str(e.id));
	const reversed = use && reverseMedia(e, use);
	const available =
		reversed &&
		(ctx.opts.reverseFile?.(reversed) ??
			locate(reversed, ctx.opts).present === true);
	if (use?.reverse || str(e.reverse_path)) {
		const raw = str(e.reverse_path);
		recorder(
			ctx,
			it,
			"reverse_path",
			"reverse",
		)(
			available ? "local-cache" : use?.reverse ? "not-supported" : "rendered",
			available
				? "play the draft's local reversed video"
				: use?.reverse
					? REVERSE_NOT_DRAWN
					: "unused reversed video cache",
			{
				location: locate(raw, ctx.opts).location,
				ref: raw,
				present: !!available,
			},
		);
	}
	if (str(e.reverse_intensifies_path))
		unsupported(
			ctx,
			it,
			"reverse",
			REVERSE_NOT_DRAWN,
			"reverse_intensifies_path",
			str(e.reverse_intensifies_path),
		);
	for (const f of [
		"intensifies_path",
		"intensifies_audio_path",
		"cartoon_path",
	]) {
		if (str(e[f]))
			unsupported(
				ctx,
				it,
				"smart-video",
				`AI result file (${f}) written by CapCut`,
				f,
				str(e[f]),
			);
	}
	if (str(e.live_photo_cover_path))
		userFile(
			ctx,
			it,
			"live_photo_cover_path",
			"media-photo",
			str(e.live_photo_cover_path),
			"live photo cover",
		);
	const freeze = isObj(e.freeze) ? e.freeze : null;
	if (freeze && str(freeze.source_material_path)) {
		userFile(
			ctx,
			it,
			"freeze.source_path",
			"freeze",
			str(freeze.source_material_path),
			"freeze source",
		);
	}
	const stable = e.stable;
	if (isObj(stable) && num(stable.stable_level) > 0 && !str(stable.matrix_path))
		unsupported(
			ctx,
			it,
			"smart-video",
			"CapCut stabilization is enabled, but Fishcut does not reproduce it",
			"stable.stable_level",
		);
	const nested: [string, string[]][] = [
		["matting", ["path"]],
		["stable", ["matrix_path"]],
		["video_algorithm", ["path"]],
		["smart_motion", ["cache_path", "beats_path"]],
		["object_locked", ["cache_path"]],
	];
	for (const [key, fields] of nested) {
		const o = e[key];
		if (!isObj(o)) continue;
		// a cutout (matting) that is off (flag 0) is a stale path: nothing is cut out, so nothing needs the result file
		if (key === "matting" && o.flag === 0) continue;
		// the baked move of smart motion and object lock is in the draft (`keyframes`), so their analysis files are not
		// needed to draw it (motion-data.ts, a hypothesis for AC-2)
		if (
			(key === "smart_motion" || key === "object_locked") &&
			o[key === "smart_motion" ? "motion_enable" : "locked_enable"] === true &&
			Array.isArray(o.keyframes) &&
			o.keyframes.length > 0
		)
			continue;
		for (const f of fields) {
			if (str(o[f]))
				unsupported(
					ctx,
					it,
					"smart-video",
					`AI/analysis result (${key}) written by CapCut`,
					`${key}.${f}`,
					str(o[f]),
				);
		}
	}
	for (const key of ["video_mask_stroke", "video_mask_shadow"]) {
		const o = e[key];
		if (isObj(o) && (num(o.alpha) > 0 || num(o.size) > 0)) {
			unsupported(
				ctx,
				it,
				"video-style",
				`${key} style needs CapCut's style bundle`,
				key,
			);
		}
	}
	if (nonEmpty(e.surface_trackings))
		unsupported(
			ctx,
			it,
			"motion-tracking",
			"surface tracking result",
			"surface_trackings",
		);
}

function audioItem(ctx: Ctx, it: Item): void {
	const t = str(it.e.type);
	const feature =
		t === "music"
			? "music"
			: t === "sound"
				? "sound-effect"
				: t === "record"
					? "audio-record"
					: t === "text_to_audio"
						? "audio-tts"
						: t === "extract_music" || t === "video_original_sound"
							? "audio-extract"
							: "audio-media";
	userFile(ctx, it, "item", feature, str(it.e.path), t || "audio");
}

function textItem(ctx: Ctx, it: Item): void {
	const { e } = it;
	const caption = str(e.type) === "subtitle";
	const hasTemplate =
		(isObj(e.combo_info) && nonEmpty(e.combo_info.text_templates)) ||
		(isObj(e.caption_template_info) &&
			nonEmpty(str(e.caption_template_info.resource_id)));
	// import reads the text from its own numbers whether or not a template is set; the template's look is not drawn
	rendered(
		ctx,
		it,
		caption ? "caption" : "text-basic",
		"styles and layout are in the draft numbers",
	);
	if (hasTemplate)
		cachedFile(
			ctx,
			it,
			"text_template",
			"text-templates",
			str(isObj(e.caption_template_info) ? e.caption_template_info.path : ""),
			"text template",
			str(
				isObj(e.caption_template_info)
					? e.caption_template_info.resource_id
					: "unnamed",
			),
			false,
		);
	if (
		nonEmpty(e.text_curve) ||
		nonEmpty(e.text_loop_on_path) ||
		e.enable_path_typesetting === true
	) {
		unsupported(
			ctx,
			it,
			"text-path",
			"text on a path is not decoded",
			"text_path",
		);
	}
	const fonts = new Set<string>();
	if (str(e.font_path)) fonts.add(str(e.font_path));
	try {
		const content = JSON.parse(str(e.content) || "{}") as unknown;
		if (isObj(content)) {
			for (const s of objs(content.styles)) {
				const effect = isObj(s.effectStyle) ? s.effectStyle : undefined;
				if (effect && (str(effect.path) || str(effect.id)))
					cachedFile(
						ctx,
						it,
						"text_effect",
						"text-effect",
						str(effect.path),
						"text effect bundle",
						str(effect.id),
						false,
					);
				const f = isObj(s.font) ? str(s.font.path) : "";
				if (f) fonts.add(f);
			}
		}
	} catch {
		// a content string that is not JSON has no extra fonts to find
	}
	for (const f of fonts) cachedFile(ctx, it, "font", "text-font", f, "font");
}

function chromaItem(ctx: Ctx, it: Item): void {
	const color = str(it.e.color);
	if (
		color === undefined ||
		!/^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$/.test(color)
	) {
		unsupported(ctx, it, "chroma", "chroma key entry has no usable colour");
		return;
	}
	rendered(ctx, it, "chroma", "colour, strength and edge are draft numbers");
}

function curveItem(ctx: Ctx, it: Item): void {
	const read = curvePropsOf(it.e);
	if (Object.keys(read.props).length > 0)
		rendered(ctx, it, "color-curves", "curve control points are draft numbers");
	else
		unsupported(ctx, it, "color-curves", "curve entry has no usable channels");
}

function wheelItem(ctx: Ctx, it: Item): void {
	const read =
		str(it.e.type) === "primary_color_wheels"
			? wheelPropsOf(it.e, undefined)
			: wheelPropsOf(undefined, it.e);
	if (Object.keys(read.props).length > 0)
		rendered(ctx, it, "color-wheels", "color-wheel values are draft numbers");
	else
		unsupported(
			ctx,
			it,
			"color-wheels",
			"color-wheel entry has no usable values",
		);
}

function effectItem(ctx: Ctx, it: Item): void {
	const { e } = it;
	const t = str(e.type);
	const rid = str(e.resource_id) || str(e.effect_id);
	if (e.is_aigc_filter === true)
		unsupported(ctx, it, "smart-video", "AI generated filter");
	else if (t === "figure" || t === "makeup_root" || t.startsWith("body")) {
		// the retouch at strength 0 changes no pixel (the panel's slider at 0 is off: a hypothesis for AC-2), so
		// there is nothing for the face engine to do and nothing to draw; any other strength needs the engine
		if (e.value === 0)
			rendered(ctx, it, "face-beauty", "strength 0: the retouch draws nothing");
		else unsupported(ctx, it, "face-beauty", "face and body retouch AI engine");
	} else if (Object.hasOwn(ADJUST_TYPES, t))
		rendered(ctx, it, "adjust", "adjust value is a draft number");
	else if (ADJUST_NOT_DRAWN.includes(t)) {
		if (num(e.value) === 0)
			rendered(ctx, it, "adjust", "adjustment at 0 changes no pixel");
		else unsupported(ctx, it, "adjust", `adjustment ${t} is not drawn`);
	} else if (LUT_ENTRY_TYPES.has(t)) {
		// import reads a lookup only from under a "User Data" folder (look.ts), not from the app's default bundle, and
		// only the first one a 조각 owns
		const unused = ctx.lookups.get(str(e.id));
		cachedFile(
			ctx,
			it,
			"item",
			t === "lut" ? "lut" : "filter",
			str(e.path),
			t === "lut" ? "LUT file" : "filter bundle",
			rid,
			lutRelPath(e) !== undefined && unused === undefined,
			unused,
		);
	} else if (t === "mix_mode") {
		if (blendModeOf(e) !== undefined)
			rendered(ctx, it, "blend", "mix mode resource maps to a Canvas2D blend");
		else unsupported(ctx, it, "blend", "mix mode resource is not known");
	} else
		cachedFile(
			ctx,
			it,
			"item",
			"video-effect",
			str(e.path),
			"effect bundle",
			rid,
			false,
		);
	if (
		str(e.algorithm_artifact_path) &&
		!((t === "figure" || t === "makeup_root") && e.value === 0)
	)
		unsupported(
			ctx,
			it,
			"smart-video",
			"AI result file written by CapCut",
			"algorithm_artifact_path",
			str(e.algorithm_artifact_path),
		);
}

function animationItem(ctx: Ctx, it: Item): void {
	for (const a of objs(it.e.animations)) {
		const t = str(a.type);
		const feature =
			t === "in"
				? "animation-in"
				: t === "out"
					? "animation-out"
					: "animation-combo";
		const sub: Item = { kind: it.kind, e: { id: str(a.id), type: t } };
		// import draws an animation only from a core preset (animations.json): any other one is not drawn, whatever the
		// cache holds
		if (!animationHasPreset(t, a.resource_id)) {
			unsupported(
				ctx,
				sub,
				feature,
				`animation motion ${str(a.resource_id)} has no core preset`,
				"animation",
				str(a.resource_id),
			);
			continue;
		}
		cachedFile(
			ctx,
			sub,
			"animation",
			feature,
			str(a.path),
			"animation bundle",
			str(a.resource_id),
		);
	}
}

function maskItem(ctx: Ctx, it: Item): void {
	if (Object.hasOwn(MASK_TYPES, str(it.e.resource_type)))
		rendered(ctx, it, "mask", "basic shape mask from the draft numbers");
	else
		cachedFile(
			ctx,
			it,
			"item",
			"mask",
			str(it.e.path),
			"mask bundle",
			str(it.e.resource_id),
			false,
		);
}

function simple(feature: string, reason: string) {
	return (ctx: Ctx, it: Item) => rendered(ctx, it, feature, reason);
}
/** Left-right balance and channel entries. CapCut's panning field maps to the core pan prop. */
function panItem(list: string) {
	return (ctx: Ctx, it: Item) => {
		if (isPanSet(list, it.e))
			unsupported(ctx, it, "audio-pan", AUDIO_PAN_NOT_READ);
		else
			rendered(
				ctx,
				it,
				"audio-pan",
				list === "audio_pannings"
					? "panning value maps to the core stereo balance"
					: "default channel mapping",
			);
	};
}
/** A kind whose file is a cache bundle that the import does not read: not-supported, the reason says where the file is. */
function notDrawnBundle(feature: string, what: string) {
	return (ctx: Ctx, it: Item) =>
		cachedFile(
			ctx,
			it,
			"item",
			feature,
			str(it.e.path),
			what,
			str(it.e.resource_id),
			false,
		);
}
function allUnsupported(feature: string, reason: string) {
	return (ctx: Ctx, it: Item) => unsupported(ctx, it, feature, reason);
}
/** A kind of draft numbers the import does not read (no sample of its shape yet), so Fishcut does not draw it. */
const NOT_READ = (what: string) =>
	`${what} is not read by the import (no sample of its shape), so it is not drawn`;

const HANDLERS: Record<string, (ctx: Ctx, it: Item) => void> = {
	videos: mediaItem,
	images: mediaItem,
	audios: audioItem,
	texts: textItem,
	effects: effectItem,
	video_effects: notDrawnBundle("video-effect", "effect bundle"),
	transitions: notDrawnBundle("transition", "transition bundle"),
	text_templates: notDrawnBundle("text-templates", "text template"),
	flowers: notDrawnBundle("text-effect", "text effect bundle"),
	stickers: (ctx, it) => {
		// as import: a sticker with a glyph is drawn as that glyph, a still image file as a picture, a frame sequence not
		if (str(it.e.unicode)) rendered(ctx, it, "sticker", "emoji glyph");
		else {
			const animated = it.e.sequence_type === true;
			const picture =
				!animated && (ctx.opts.stillPicture?.(str(it.e.path)) ?? true);
			mediaInCache(
				ctx,
				it,
				"item",
				"sticker",
				str(it.e.path),
				animated
					? "animated sticker"
					: picture
						? "sticker image"
						: "sticker that is not a still picture file",
				str(it.e.resource_id),
				picture,
			);
		}
	},
	material_animations: animationItem,
	common_mask: maskItem,
	speeds: (ctx, it) => {
		if (speedCurvePoints(it.e))
			rendered(
				ctx,
				it,
				"speed-curve",
				"speed points in the draft map onto the target clock",
			);
		else if (isSpeedCurve(it.e))
			unsupported(ctx, it, "speed-curve", SPEED_CURVE_NOT_READ);
		else rendered(ctx, it, "speed-constant", "speed is a draft number");
	},
	canvases: (ctx, it) => {
		if (str(it.e.image))
			userFile(
				ctx,
				it,
				"item",
				"background",
				str(it.e.image),
				"background image",
			);
		else
			rendered(
				ctx,
				it,
				"background",
				"color or blur background from the draft numbers",
			);
	},
	material_colors: (ctx, it) => {
		// CapCut gives every 조각 one; with no colour set it holds nothing to draw, a colour clip is not read
		const e = it.e;
		if (
			e.is_color_clip === true ||
			nonEmpty(str(e.solid_color)) ||
			nonEmpty(e.gradient_colors)
		)
			unsupported(ctx, it, "background", "colour clip entry is not read");
		else rendered(ctx, it, "background", "no colour set: nothing to draw");
	},
	hsl: simple("hsl", "values are draft numbers"),
	primary_color_wheels: wheelItem,
	log_color_wheels: wheelItem,
	chromas: chromaItem,
	color_curves: curveItem,
	hsl_curves: allUnsupported("color-curves", NOT_READ("HSL curves entry")),
	green_screens: allUnsupported("chroma", NOT_READ("chroma key entry")),
	audio_fades: simple("audio-fade", "fade lengths are draft numbers"),
	audio_pannings: panItem("audio_pannings"),
	audio_balances: panItem("audio_balances"),
	audio_pitch_shifts: allUnsupported(
		"audio-pitch",
		NOT_READ("pitch shift entry"),
	),
	sound_channel_mappings: panItem("sound_channel_mappings"),
	loudnesses: simple("audio-loudness", "target loudness is a draft number"),
	audio_track_indexes: simple(
		"editing-metadata",
		"track index, no render output",
	),
	beats: simple("beats", "beat data is an editing aid, no render output"),
	time_marks: simple("editing-metadata", "marker, no render output"),
	multi_language_refs: simple(
		"editing-metadata",
		"language reference, no render output",
	),
	placeholders: simple(
		"editing-metadata",
		"template placeholder, no render output",
	),
	placeholder_infos: simple(
		"editing-metadata",
		"template placeholder, no render output",
	),
	vocal_separations: (ctx, it) => {
		if (num(it.e.choice) === 0 && !str(it.e.production_path))
			rendered(ctx, it, "audio-separation", "off: nothing to draw");
		else unsupported(ctx, it, "audio-separation", "vocal separation AI result");
	},
	realtime_denoises: (ctx, it) => {
		if (it.e.is_denoise === true)
			unsupported(
				ctx,
				it,
				"audio-denoise",
				"denoise model of the app bundle is not reproduced",
			);
		else rendered(ctx, it, "audio-denoise", "off: nothing to draw");
	},
	audio_effects: (ctx, it) => {
		if (str(it.e.resource_id) || str(it.e.path))
			unsupported(
				ctx,
				it,
				"audio-voice-effect",
				"voice effect engine is not reproduced",
			);
		else rendered(ctx, it, "audio-voice-effect", "no effect selected");
	},
	video_trackings: (ctx, it) => {
		if (it.e.enable_video_tracking !== true)
			rendered(ctx, it, "motion-tracking", "off: nothing to draw");
		else if (isIdleTracking(it.e))
			rendered(ctx, it, "motion-tracking", "no tracker: nothing to draw");
		else if (ctx.incompleteTracking.has(it.e))
			unsupported(ctx, it, "motion-tracking", TRACKING_NOT_DRAWN);
		else
			rendered(
				ctx,
				it,
				"motion-tracking",
				"tracked boxes are usable in the draft",
			);
	},
	drafts: (ctx, it) => {
		// the inner draft is drawn as a nested timeline (#1368) when unmapped.ts's verdict, the import's, says so; its own
		// resources are listed with the drafts/ prefix and classified like the outer draft's (a missing inner file is
		// user-media absent, an effect is local-cache ...)
		const verdict = ctx.compound.byEntry.get(str(it.e.id));
		if (!verdict) rendered(ctx, it, "compound", COMPOUND_UNUSED);
		else if (verdict.drawn) rendered(ctx, it, "compound", COMPOUND_DRAWN);
		else unsupported(ctx, it, "compound", verdict.reason);
		const inner = it.e.draft;
		if (isObj(inner) && isObj(inner.materials)) {
			collect(inner.materials, {
				...ctx,
				prefix: `${ctx.prefix}drafts/`,
				compound: compoundVerdicts(
					inner,
					ctx.depth + 1,
					verdict?.drawn ? verdict.outer : undefined,
				),
				reverse: reverseUses(inner.tracks),
				lookups: lookupUses(inner.tracks, inner.materials.effects),
				incompleteTracking: resolveTracking({
					info: inner,
					readJson: ctx.opts.readDraftJson,
				}).incomplete,
				depth: ctx.depth + 1,
			});
		}
		const f = str(it.e.draft_file_path);
		if (f)
			recorder(
				ctx,
				it,
				"draft_file_path",
				"compound",
			)(
				verdict && !verdict.drawn ? "not-supported" : "rendered",
				verdict && !verdict.drawn
					? verdict.reason
					: "the inner draft is read from the entry's draft; the subdraft files are kept as they are",
				{ location: "in-draft", ref: f },
			);
	},
	handwrites: allUnsupported(
		"unmapped",
		"unanalyzed kind handwrites: no sample in the snapshot",
	),
	manual_deformations: allUnsupported(
		"face-beauty",
		"face and body retouch AI engine",
	),
	manual_beautys: allUnsupported(
		"face-beauty",
		"face and body retouch AI engine",
	),
	plugin_effects: allUnsupported(
		"video-effect",
		"plugin effect from the server",
	),
	digital_humans: allUnsupported(
		"ai-server",
		"AI digital human is a server result",
	),
	digital_human_model_dressing: allUnsupported(
		"ai-server",
		"AI digital human is a server result",
	),
	smart_crops: allUnsupported("smart-video", "AI smart crop result"),
	ai_translates: allUnsupported(
		"ai-server",
		"AI translation or dubbing is a server result",
	),
	smart_relights: allUnsupported("smart-video", "AI relight result"),
	vocal_beautifys: allUnsupported("audio-voice-effect", "voice beautify AI"),
	tail_leaders: allUnsupported("ai-server", "end card is a server template"),
	shapes: allUnsupported(
		"unmapped",
		"unanalyzed kind shapes: no sample in the snapshot",
	),
	video_shadows: allUnsupported(
		"video-style",
		"unanalyzed kind video_shadows: no sample in the snapshot",
	),
	video_strokes: allUnsupported(
		"video-style",
		"unanalyzed kind video_strokes: no sample in the snapshot",
	),
	video_radius: allUnsupported(
		"video-style",
		"unanalyzed kind video_radius: no sample in the snapshot",
	),
};

/** Every `materials` key this module has a rule for. Any other key with items becomes `unknown kind <key>`. */
export const KNOWN_KINDS: readonly string[] = Object.keys(HANDLERS);

function collect(materials: Json, ctx: Ctx): void {
	for (const [kind, value] of Object.entries(materials)) {
		if (Array.isArray(value)) {
			const listed = new Set<string>();
			for (const e of objs(value)) {
				// CapCut writes one entry into a list more than once: it is one resource, counted once
				if (typeof e.id === "string") {
					if (listed.has(e.id)) continue;
					listed.add(e.id);
				}
				const handler = HANDLERS[kind];
				if (handler) handler(ctx, { kind, e });
				else unsupported(ctx, { kind, e }, "unmapped", `unknown kind ${kind}`);
			}
			const loose = value.length - objs(value).length;
			for (let i = 0; i < loose; i++) {
				unsupported(
					ctx,
					{ kind, e: {} },
					"unmapped",
					`unknown kind ${kind}: item is not an object`,
				);
			}
		} else if (nonEmpty(value)) {
			unsupported(
				ctx,
				{ kind, e: {} },
				"unmapped",
				`unknown kind ${kind}: not a list`,
			);
		}
	}
}

/** Classify every resource of one parsed draft_info.json. */
export function classifyDraft(
	draft: unknown,
	opts: ClassifyOptions,
): DraftResources {
	const d = isObj(draft) ? draft : {};
	const materials = isObj(d.materials) ? d.materials : {};
	const ctx: Ctx = {
		opts,
		prefix: "",
		out: [],
		compound: compoundVerdicts(d),
		reverse: reverseUses(d.tracks),
		lookups: lookupUses(d.tracks, materials.effects),
		incompleteTracking: resolveTracking({
			info: d,
			readJson: opts.readDraftJson,
		}).incomplete,
		depth: 1,
	};
	collect(materials, ctx);
	const ids = new Set<string>();
	for (const v of Object.values(materials))
		for (const e of objs(v)) ids.add(str(e.id));
	let dangling = 0;
	for (const track of objs(d.tracks)) {
		for (const seg of objs(track.segments)) {
			const refs = Array.isArray(seg.extra_material_refs)
				? seg.extra_material_refs
				: [];
			for (const r of [seg.material_id, ...refs]) {
				if (typeof r === "string" && r !== "" && !ids.has(r)) dangling++;
			}
		}
	}
	// a kind this module has no rule for is shown as not-supported/unmapped, but it is not classified: it counts as
	// unclassified so that AC-3 fails until a rule (or an unsupported.md entry with a reason) exists for it
	const unclassified = ctx.out.filter(
		(r) =>
			!RESOURCE_CLASSES.includes(r.class) ||
			r.reason === "" ||
			r.reason.startsWith("unknown kind "),
	).length;
	return { records: ctx.out, dangling, unclassified };
}

export interface ClassSummary {
	total: number;
	byClass: Record<ResourceClass, number>;
	byKind: Record<string, Record<ResourceClass, number>>;
	notSupportedReasons: Record<string, number>;
}

/** One count per class, all 0. */
export const zeroCounts = (): Record<ResourceClass, number> => ({
	rendered: 0,
	"local-cache": 0,
	"user-media": 0,
	"not-supported": 0,
});

export function summarize(records: readonly ResourceRecord[]): ClassSummary {
	const s: ClassSummary = {
		total: records.length,
		byClass: zeroCounts(),
		byKind: {},
		notSupportedReasons: {},
	};
	for (const r of records) {
		s.byClass[r.class]++;
		const kindCounts = s.byKind[r.kind] ?? zeroCounts();
		s.byKind[r.kind] = kindCounts;
		kindCounts[r.class]++;
		if (r.class === "not-supported") {
			const key = `${r.feature}: ${r.reason}`;
			s.notSupportedReasons[key] = (s.notSupportedReasons[key] ?? 0) + 1;
		}
	}
	return s;
}
