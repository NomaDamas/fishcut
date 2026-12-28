// The one builder of a new entry's seed (#1554): `seedFromAsset` (new-entries.ts) with the two pictures it does not
// make on its own, a frozen frame (a photo carrying CapCut's `freeze`, 정지 프레임) and a picture sticker, and the
// look of a job's new subtitles in a draft project (#1715) and a change of it given in CapCut's units (#1716). The CLI's
// commands and the daemon's jobs call this, so one asset gives one seed whoever adds it.
import { createHash } from "node:crypto";
import type { Asset, Segment, VideoDocument } from "../document/index.ts";
import { defined, type Json } from "../kernel/index.ts";
import type {
	SubtitleLook,
	SubtitleLookChange,
} from "../templates/captions.ts";
import {
	entryOf,
	entryPathOf,
	type NewEntrySeed,
	type NoSeed,
	newEntryProps,
	type PictureSeed,
	type SeedOptions,
	seedFields,
	seedFromAsset,
	textPosition,
	textSeed,
} from "./new-entries.ts";
import { readText, writeText } from "./text.ts";
import { styledEntry, TextStyleError } from "./text-edit.ts";

export interface SeedForOptions extends SeedOptions {
	/** CapCut's name of the entry, over the asset's own (the CLI names a frozen frame "Freeze"). */
	readonly name?: string;
	/** The picture is one frame of a video: a photo with CapCut's `freeze` object. */
	readonly freeze?: NonNullable<PictureSeed["freeze"]>;
	/** The picture is a sticker. Its `resource_id` defaults to `stickerResourceId` of its path. */
	readonly sticker?: { readonly resource_id?: string };
}

/** The `resource_id` of a sticker drawn from a local picture: a number made from the path the draft names it by. */
export function stickerResourceId(path: string): string {
	return String(
		BigInt(`0x${createHash("md5").update(path).digest("hex").slice(0, 15)}`),
	);
}

/**
 * The seed of `asset`: `seedFromAsset`'s, made a frozen frame or a sticker when the options say so. A frozen frame
 * keeps no length of its own (`duration_us` 0; CapCut writes a photo's length itself). Undefined when the asset
 * already has CapCut fields; `refused` when the document does not hold what the entry needs.
 */
export function seedFor(
	asset: Asset,
	options: SeedForOptions = {},
): NewEntrySeed | NoSeed | undefined {
	const { name, freeze, sticker, ...base } = options;
	const made = seedFromAsset(asset, base);
	if (made === undefined || "refused" in made) return made;
	if (freeze !== undefined || sticker !== undefined) {
		if (made.entry !== "photo")
			return {
				refused: `asset ${asset.id}: only a picture can be ${freeze !== undefined ? "a frozen frame" : "a sticker"}`,
			};
		if (sticker !== undefined)
			return {
				entry: "sticker",
				path: made.path,
				name: name ?? made.name,
				resource_id: sticker.resource_id ?? stickerResourceId(made.path),
			};
		return {
			...made,
			...(name !== undefined ? { name } : {}),
			duration_us: 0,
			freeze: freeze as NonNullable<PictureSeed["freeze"]>,
		};
	}
	return name !== undefined && "name" in made ? { ...made, name } : made;
}

/**
 * The look of a new subtitle in a draft project (#1715): CapCut's own caption, the entry `capcut caption add` makes
 * (`textSeed("subtitle")`), not the Fishcut subtitle preset, whose font, weight and wrap width CapCut has no field
 * for. Its core values are the entry's as the draft batch reads them (`newEntryProps` at CapCut's caption place), so
 * the commands send nothing the entry does not hold; each subtitle's asset carries the seed of its own words, grouped
 * by its asset id as `seedFromAsset` groups a text. A run's `change` (#1716) is written into that entry by the codec
 * and read back (`writeText`, `readText`), so the values that follow from it (a box's padding follows the size) change
 * with it and the asset says what the draft will read.
 */
export function draftSubtitleLook(
	canvas: VideoDocument["canvas"],
	change: SubtitleLookChange = {},
): SubtitleLook {
	const seed = textSeed("subtitle", "");
	const entry = newEntryProps(seed, canvas, textPosition("subtitle"));
	const { text: _words, ...props } = entry.asset;
	const words: { [key: string]: Json } = {};
	for (const key of [
		"color",
		"font_size",
		"stroke_color",
		"stroke_width",
	] as const) {
		const value = change[key];
		if (value !== undefined) words[key] = value;
	}
	let look: { [key: string]: Json } = props;
	if (Object.keys(words).length > 0) {
		const material = entryOf(seed) as { [key: string]: Json };
		const ctx = { canvasWidth: canvas.width, font: undefined };
		const before = readText(material, ctx);
		if ("refused" in before) throw new TextStyleError(before.refused);
		const written = writeText(
			material,
			before.props,
			{ ...before.props, ...words },
			ctx,
		);
		const after = readText(written.material, ctx);
		if (written.unsupported.length > 0 || "refused" in after)
			throw new TextStyleError(
				`a caption cannot hold ${written.unsupported.join(", ") || "this look"}`,
			);
		look = { ...props };
		for (const key of new Set([
			...Object.keys(before.props),
			...Object.keys(after.props),
		])) {
			if (key === "text") continue;
			const now = after.props[key];
			if (JSON.stringify(now) === JSON.stringify(before.props[key])) continue;
			if (now === undefined) delete look[key];
			else look[key] = now;
		}
	}
	return {
		props: look,
		y: change.y ?? Number(entry.segment.y),
		...(change.x !== undefined ? { x: change.x } : {}),
		fontSize: Number(look.font_size),
		maxWidthPx: Number(look.max_width) * canvas.width,
		capcut: (text, assetId) =>
			seedFields(textSeed("subtitle", text, { group: assetId })) as Json,
	};
}

/** A caption look in CapCut's own units: the flags of `capcut caption add|style` (size, colours, outline, place). */
export interface CaptionLookUnits {
	/** CapCut size units (the number its size box shows). */
	readonly size?: number;
	/** `#RRGGBB`. */
	readonly color?: string;
	/** `#RRGGBB`; with `outlineWidth`. */
	readonly outlineColor?: string;
	/** CapCut's outline width (0.08 is its default); with `outlineColor`. */
	readonly outlineWidth?: number;
	/** CapCut's place: half canvas widths right of the middle, half canvas heights up from it. */
	readonly x?: number;
	readonly y?: number;
}

/**
 * A caption look given in CapCut's units (`capcut caption generate`, #1716) as the change of a job's subtitles in core
 * units (`SubtitleLookChange`): CapCut's caption entry styled as `capcut caption style` styles one and read back by the
 * codec, so the draft is written with the values given. Only what differs from the caption seed is in it. Throws
 * TextStyleError for a value CapCut's entry does not take.
 */
export function draftCaptionLookChange(
	canvas: VideoDocument["canvas"],
	o: CaptionLookUnits,
): SubtitleLookChange {
	if ((o.outlineColor === undefined) !== (o.outlineWidth === undefined))
		throw new TextStyleError(
			"--outline-color and --outline-width go together (a new caption has no outline)",
		);
	if (o.outlineWidth !== undefined && !(o.outlineWidth > 0))
		throw new TextStyleError("--outline-width must be above 0");
	const seed = textSeed("subtitle", "자막");
	const entry = entryOf(seed) as { [key: string]: Json };
	const style = defined({
		size: o.size,
		color: o.color,
		outlineColor: o.outlineColor,
		outlineWidth: o.outlineWidth,
	});
	const styled =
		Object.keys(style).length > 0 ? styledEntry(entry, style) : entry;
	const ctx = { canvasWidth: canvas.width, font: undefined };
	const have = readText(entry, ctx);
	const want = readText(styled, ctx);
	if ("refused" in have || "refused" in want)
		throw new TextStyleError("the caption entry is not readable");
	const change: { -readonly [K in keyof SubtitleLookChange]: Json } = {};
	for (const key of [
		"color",
		"font_size",
		"stroke_color",
		"stroke_width",
	] as const)
		if (JSON.stringify(have.props[key]) !== JSON.stringify(want.props[key]))
			change[key] = want.props[key] as Json;
	if (o.x !== undefined || o.y !== undefined) {
		const at = textPosition("subtitle");
		const place = newEntryProps(seed, canvas, {
			x: o.x ?? at.x,
			y: o.y ?? at.y,
		}).segment;
		if (o.x !== undefined) change.x = Number(place.x);
		if (o.y !== undefined) change.y = Number(place.y);
	}
	return change as SubtitleLookChange;
}

/**
 * Why a frame of `segment` at the timeline time `atUs` cannot become a frozen frame in a draft: it is not a video
 * 조각, the time is outside it, or its asset has no file entry the `freeze` object can name.
 */
export function freezeRefusal(
	doc: VideoDocument,
	segment: Segment,
	atUs: number,
): string | undefined {
	if (segment.kind !== "video")
		return `the 조각 ${segment.id} is ${segment.kind}: only a video 조각 has frames to freeze`;
	if (!(atUs >= segment.at_us && atUs < segment.at_us + segment.duration_us))
		return `${atUs} us is outside the 조각 (${segment.at_us}-${segment.at_us + segment.duration_us} us)`;
	const asset = doc.assets.find((a) => a.id === segment.asset_id);
	if (!asset || entryPathOf(asset) === undefined)
		return `the 조각 ${segment.id} has no video file entry`;
	return undefined;
}

/** The kinds a job's result can be written as a new CapCut entry (`seedFromAsset`). */
const SEEDED_KINDS: ReadonlySet<Asset["kind"]> = new Set([
	"video",
	"image",
	"audio",
	"text",
]);

/**
 * Why a job whose result is an asset of `kind` cannot start on a draft project: CapCut's draft would not take the
 * result. Asked when the job starts, so nothing is made and then refused.
 */
export function resultKindRefusal(kind: Asset["kind"]): string | undefined {
	return SEEDED_KINDS.has(kind)
		? undefined
		: `a result of kind ${kind} has no CapCut entry Fishcut can make (new video, image, audio and text are made)`;
}

/**
 * Why a job whose placeholder goes on track `trackId` cannot start in a draft project (#1554): its result would land
 * on a picture track the draft does not hold as a video track with 조각 of its own. That is a track the job's batch
 * makes (`newTrackType`), one with nothing but placeholders, one CapCut keeps for texts, stickers or filters, or one
 * made in Fishcut whose CapCut type the document does not hold (no `capcut` until the draft is imported again). Where
 * CapCut puts a new picture track among the others is a design not chosen yet. A track of another type (a voice on a
 * sound track) is fine.
 */
export function resultTrackRefusal(
	doc: VideoDocument,
	trackId: string,
	newTrackType: string | undefined,
): string | undefined {
	const track = doc.tracks.find((t) => t.id === trackId);
	if ((track?.type ?? newTrackType) !== "visual") return undefined;
	const why = !track
		? "the job makes a new picture track"
		: track.capcut === undefined
			? `track ${trackId} was made in Fishcut, and its CapCut track type is not known until the draft is imported again`
			: track.capcut.type !== "video"
				? `track ${trackId} is not a video track in CapCut's draft`
				: !track.segments.some((s) => s.kind !== "placeholder")
					? `track ${trackId} has no 조각 of its own in CapCut's draft`
					: undefined;
	return why === undefined
		? undefined
		: `a job whose result goes on a picture track the draft does not hold cannot start in a draft project yet (${why}): where CapCut puts a new picture track among the others is not settled. A job that takes track_id can be aimed at a video track that already has 조각`;
}

/** A track as `resultPlaceRefusal` reads it: its type and, for a track the draft gave, CapCut's own type. */
export interface ResultTrack {
	readonly id: string;
	readonly type: string;
	readonly capcut?: { readonly type?: unknown } | undefined;
}

/**
 * Why CapCut's draft cannot hold a job's result of kind `kind` on `track` (#1554), mirroring the codec's rule that a
 * new entry's list matches its track's type (`withNewEntries`): a sound on a sound track; a picture (video, image) on
 * a track CapCut gave as a video track; a text on a picture track CapCut gave as a text track, or one made in Fishcut.
 * A sound track made in Fishcut is fine (the codec writes a new sound track); a picture track made in Fishcut is not,
 * since where CapCut puts it among the others is not settled. Asked when a job starts, when its placeholder is moved,
 * and for every snapshot that places it when the result arrives. The text branch mirrors the codec's rule for
 * completeness: no job's placeholder holds a text result today (the core refuses one, `result-place-drift.test.ts`).
 */
export function resultPlaceRefusal(
	track: ResultTrack,
	kind: string,
): string | undefined {
	const capcutType = track.capcut?.type;
	if (kind === "audio")
		return track.type !== "audio" ||
			(capcutType !== undefined && capcutType !== "audio")
			? `track ${track.id} is not a sound track, and the result is a sound`
			: undefined;
	if (track.type !== "visual")
		return `track ${track.id} is a sound track, and the result is a ${kind === "text" ? "text" : "picture"}`;
	if (kind === "text")
		return capcutType === undefined || capcutType === "text"
			? undefined
			: `track ${track.id} is not a text track in CapCut's draft`;
	return capcutType === undefined
		? `track ${track.id} was made in Fishcut, and its CapCut track type is not known until the draft is imported again`
		: capcutType !== "video"
			? `track ${track.id} is not a video track in CapCut's draft`
			: undefined;
}
