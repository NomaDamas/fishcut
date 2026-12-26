// New 조각 for a draft project (#1482): the one rewrite of a command batch, so a text or a file put into a draft project
// reaches the draft the same way from the screen and from the CLI. The daemon runs it on every forward path of a draft
// project (apply, a drag's commit), the CLI on its preview, `--dry-run` and `--out`.
//
//   - an asset placed without CapCut fields gets the seed `seedFromAsset` makes from the document, and the core values
//     of its entry (`newEntryProps`) under the props the command sent. An asset only added to the pool (`asset.add`)
//     stays as sent: unplaced it is Fishcut's own record in fishcut.json, which CapCut has no place for. Placing it
//     by id swaps in the seeded copy under the same id (`asset.delete`, then the placement with the asset inline);
//   - a text or sticker seed gets its `track_render_index` (`nextTrackRenderIndex`, one per new 조각 of the batch);
//   - a placed 조각 is `measured`: in a draft it is where CapCut has it, as the importer reads every 조각;
//   - when it places a new 조각 on a picture track, the picture tracks get `track.set_layer` to the order CapCut's own
//     fields give, read back from the written draft without fishcut.json, so the history and the draft agree;
//   - a text whose words or font file the batch changes gets the font names its entry has then (`fontFixes`, #2712).
//
// Pure: the caller hands in how to apply commands, write a draft and read it back.
import type { Command } from "../../commands/index.ts";
import {
	type Asset,
	findSegment,
	type Locator,
	type Props,
	type VideoDocument,
} from "../../document/index.ts";
import type { Json } from "../../kernel/index.ts";
import { sourceTime } from "../../planner/speed.ts";
import { CAPCUT_ID, derivedId } from "../ids.ts";
import { asObj } from "../mapping.ts";
import { NAMESPACE_FILE } from "../namespace.ts";
import {
	nativeReverseAsset,
	nativeReverseTarget,
	reverseCopyRel,
} from "../native-reverse.ts";
import {
	entryPathOf,
	type NewEntrySeed,
	type NoSeed,
	newEntryProps,
	nextTrackRenderIndex,
	seedFields,
	seedOf,
	textPosition,
} from "../new-entries.ts";
import {
	freezeRefusal,
	resultKindRefusal,
	resultPlaceRefusal,
	resultTrackRefusal,
	type SeedForOptions,
	seedFor,
} from "../seed-for.ts";
import type { FontLookup } from "../text.ts";
import {
	fontNameOf,
	isDefaultFont,
	sameFont,
	textFontChange,
	textFontName,
} from "../text-fonts.ts";
import type { DraftFolder } from "./draft-folder.ts";

export interface DraftBatchIo {
	/** The document after `commands`, or undefined when they do not apply (the caller's own apply reports why). */
	apply(
		doc: VideoDocument,
		commands: readonly Command[],
	): VideoDocument | undefined;
	/** The draft the writer makes of `doc`; it may throw (the caller's own write reports why). */
	write(doc: VideoDocument): DraftFolder;
	/** The document an import of `draft` gives. */
	read(draft: DraftFolder): VideoDocument;
	/** The font finder the draft is read and written with; without it a text keeps the font names it has. */
	readonly fonts?: FontLookup;
}

export interface DraftBatch {
	readonly commands: readonly Command[];
	/** Assets the document does not hold enough for to make a CapCut entry: nothing may be applied. */
	readonly refused: readonly string[];
}

type Params = { [k: string]: Json };

export function draftBatch(
	doc: VideoDocument,
	commands: readonly Command[],
	io: DraftBatchIo,
): DraftBatch {
	const refused: string[] = [];
	const seeded = new Map<string, NewEntrySeed>();
	for (const a of doc.assets) {
		const s = seedOf(a);
		if (s) seeded.set(a.id, s);
	}
	let renderIndex = nextTrackRenderIndex(doc);

	/** The asset with its seed and the core values of its entry; undefined when it needs none. */
	const seedAsset = (
		raw: Params,
		options: SeedForOptions = {},
	): Params | undefined => {
		const asset = raw as unknown as Asset;
		let seed = seedOf(asset);
		if (!seed) {
			const made = seedFor(asset, options);
			if (made === undefined) return undefined;
			if ("refused" in made) {
				refused.push(made.refused);
				return undefined;
			}
			seed = made;
		}
		if (
			(seed.entry === "text" ||
				seed.entry === "subtitle" ||
				seed.entry === "sticker") &&
			seed.track_render_index === undefined
		)
			seed = { ...seed, track_render_index: renderIndex++ };
		if (typeof asset.id === "string") seeded.set(asset.id, seed);
		const np = newEntryProps(seed, doc.canvas, placeOf(seed));
		return {
			...raw,
			props: { ...np.asset, ...(asObj(raw.props) ?? {}) } as Json,
			capcut: seedFields(seed) as Json,
		};
	};
	/** The core 조각 values of a new entry under the props the command sent. */
	const segmentProps = (
		seed: NewEntrySeed | undefined,
		sent: Json | undefined,
	): Json =>
		(seed
			? {
					...newEntryProps(seed, doc.canvas, placeOf(seed)).segment,
					...(asObj(sent) ?? {}),
				}
			: (sent ?? {})) as Json;

	const out: Command[] = [];
	// the assets as the batch goes: the document's, then the ones it adds to the pool
	const pool = new Map<string, Params>(
		doc.assets.map((a) => [a.id, a as unknown as Params]),
	);
	/** A pool asset without CapCut fields, seeded for its first placement; undefined when it needs no seed. */
	const placeById = (id: string): Params | undefined => {
		const known = pool.get(id);
		if (!known || known.capcut !== undefined) return undefined;
		const asset = seedAsset(known);
		if (asset) {
			pool.set(id, asset);
			out.push({ type: "asset.delete", params: { asset_id: id } });
		}
		return asset;
	};

	// the tracks the batch makes, by type: a job's placeholder may go on one (resultTrackRefusal)
	const newTrackTypes = new Map<string, string>();
	for (const c of commands) {
		const p = (c.params ?? {}) as Params;
		if (c.type === "track.add" && typeof p.id === "string")
			newTrackTypes.set(p.id, String(p.type));
	}
	for (const c of commands) {
		const p = (c.params ?? {}) as Params;
		const inline = asObj(p.asset) as Params | undefined;
		const assetId = typeof p.asset_id === "string" ? p.asset_id : undefined;
		// a job's start (#1554): a result CapCut's draft cannot take is refused now, before anything is made
		const forKind =
			inline?.kind === "placeholder"
				? asObj(inline.props)?.for_kind
				: undefined;
		const kindWhy =
			typeof forKind === "string"
				? resultKindRefusal(forKind as Asset["kind"])
				: undefined;
		if (kindWhy !== undefined) refused.push(`작업 결과: ${kindWhy}`);
		const onTrack =
			inline?.kind === "placeholder" && typeof p.track_id === "string"
				? p.track_id
				: undefined;
		const trackWhy =
			onTrack === undefined
				? undefined
				: resultTrackRefusal(doc, onTrack, newTrackTypes.get(onTrack));
		if (trackWhy !== undefined) refused.push(`작업 결과: ${trackWhy}`);
		else if (onTrack !== undefined && typeof forKind === "string") {
			// the kind too: a sound on a picture track, a picture on a sound track
			const track = doc.tracks.find((t) => t.id === onTrack) ?? {
				id: onTrack,
				type: newTrackTypes.get(onTrack) ?? "visual",
			};
			const placeWhy = resultPlaceRefusal(track, forKind);
			if (placeWhy !== undefined)
				refused.push(`작업 결과: ${placeWhy}; the job cannot start`);
		}
		// a job that replaces a 조각's asset by its result (rerender, regenerate_cut): the 조각 would keep its kind on a
		// placeholder asset the codec has no entry for. Refused before a seed is asked, so the reason is this one
		if (
			c.type === "asset.replace" &&
			((assetId !== undefined && pool.get(assetId)?.kind === "placeholder") ||
				inline?.kind === "placeholder")
		) {
			refused.push(
				"작업 결과: a job that replaces a 조각's asset by its result (render again, regenerate a cut, a voice made again on its 조각) cannot start in a draft project yet",
			);
			out.push(c);
			continue;
		}
		if (c.type === "asset.add") {
			if (typeof p.id === "string") pool.set(p.id, p);
			out.push(c);
		} else if (c.type === "segment.insert" || c.type === "asset.replace") {
			const asset = inline
				? seedAsset(inline)
				: assetId !== undefined
					? placeById(assetId)
					: undefined;
			const { asset_id: _id, ...rest } = p;
			const params: Params = asset
				? { ...(inline ? p : rest), asset: asset as Json }
				: p;
			if (c.type === "asset.replace") {
				out.push({ ...c, params });
				continue;
			}
			const seed = asset
				? seedOf(asset as unknown as Asset)
				: assetId !== undefined
					? seeded.get(assetId)
					: undefined;
			out.push({
				...c,
				params: {
					...params,
					props: segmentProps(seed, p.props),
					timing: p.timing ?? "measured",
				},
			});
		} else if (
			(c.type === "segment.freeze" || c.type === "segment.reverse") &&
			inline !== undefined &&
			inline.capcut === undefined
		) {
			// a job's frozen frame or reversed file (#1554): CapCut's own shape of each, as the CLI writes them
			const made =
				c.type === "segment.freeze"
					? frozenFrame(doc, p, inline, seedAsset)
					: reversedFile(doc, p, inline);
			if (typeof made === "string") refused.push(made);
			out.push(
				made === undefined || typeof made === "string"
					? c
					: { ...c, params: { ...p, asset: made as Json } },
			);
		} else out.push(c);
	}
	if (refused.length === 0)
		refused.push(...placeholderPlaceRefusals(doc, out, io));
	if (refused.length > 0) return { commands: out, refused };
	const fonts = fontFixes(doc, out, io);
	if (typeof fonts === "string") return { commands: out, refused: [fonts] };
	out.push(...fonts);
	return { commands: [...out, ...layerFixes(doc, out, io)], refused };
}

/**
 * `text.set_style` for every text whose font names are not its entry's after the batch (#2712): other words the font
 * has no glyph for, another font file (`text font`), a new text, a font that came to this Mac or left it. CapCut has no
 * field for a font's name, so a batch that sets one by hand is refused, whichever name it is.
 */
function fontFixes(
	doc: VideoDocument,
	commands: readonly Command[],
	io: DraftBatchIo,
): Command[] | string {
	if (!io.fonts) return [];
	const applied = io.apply(doc, commands);
	if (!applied) return [];
	const before = new Map(doc.assets.map((a) => [a.id, a]));
	const after = new Map(applied.assets.map((a) => [a.id, a]));
	const fixes: Command[] = [];
	const seen = new Set<string>();
	for (const s of applied.tracks.flatMap((t) => t.segments)) {
		const asset = after.get(s.asset_id);
		if (asset?.kind !== "text" || seen.has(asset.id)) continue;
		seen.add(asset.id);
		const was = before.get(asset.id);
		const name = fontNameOf(asset.props);
		// a new text's own font name (a preset's) is the writer's to refuse, with the rest of its look
		if (!was && !isDefaultFont(name)) continue;
		const named = was && fontNameOf(was.props);
		const follows =
			!named ||
			sameFont(named, name) ||
			sameFont(textFontName(asset, named, io.fonts) ?? name, name);
		if (!follows)
			return `${asset.id}: the text prop font_family/font_weight (use \`text font\`) cannot be written to CapCut's fields`;
		const change = textFontChange(asset, applied.canvas.width, io.fonts);
		if (change)
			fixes.push({
				type: "text.set_style",
				params: { segment_id: s.id, props: change as Params },
			});
	}
	return fixes;
}

/**
 * Where a job's placeholder 조각 would sit after the batch (#1554): a move, a paste or a drag's commit that puts one
 * on a track its result could not be written on (`resultPlaceRefusal`) is refused now, while the job's work is not
 * lost, rather than the result at its end (`Project.writeBack` asks the same of every committed snapshot). The batch
 * is applied on a trial, so every command that can carry a 조각 to another track answers alike; only a 조각 the batch
 * placed or moved is asked. A placeholder whose job ended without a result (failed, or the daemon restarted) is
 * asked too: the document cannot tell it from a running one, and deleting it stays open.
 */
function placeholderPlaceRefusals(
	doc: VideoDocument,
	commands: readonly Command[],
	io: DraftBatchIo,
): string[] {
	const running = new Map(
		doc.assets
			.filter((a) => a.kind === "placeholder")
			.map((a) => [a.id, String(a.props.for_kind ?? "video")]),
	);
	if (running.size === 0) return [];
	const applied = io.apply(doc, commands);
	if (!applied) return [];
	const trackOf = new Map(
		doc.tracks.flatMap((t) => t.segments.map((s) => [s.id, t.id])),
	);
	const out: string[] = [];
	for (const t of applied.tracks)
		for (const s of t.segments) {
			const kind = running.get(s.asset_id);
			if (kind === undefined || trackOf.get(s.id) === t.id) continue;
			const why = resultPlaceRefusal(t, kind);
			if (why !== undefined)
				out.push(
					`작업 결과: a job's placeholder 조각 ${s.id} would sit where its result cannot be written (${why}). Leave it on a track the draft holds`,
				);
		}
	return out;
}

/**
 * The picture of `segment.freeze` as CapCut's 정지 프레임: a photo with CapCut's `freeze` object naming the video entry
 * and the source time of the frame (`seedFor`, named "Freeze" as the CLI names it). A refusal's reason as a string;
 * undefined when the command names no 조각 (the command answers that itself).
 */
function frozenFrame(
	doc: VideoDocument,
	p: Params,
	inline: Params,
	seedAsset: (raw: Params, options: SeedForOptions) => Params | undefined,
): Params | string | undefined {
	const found =
		typeof p.segment_id === "string"
			? findSegment(doc, p.segment_id)
			: undefined;
	if (!found || typeof p.at_us !== "number") return undefined;
	const { segment } = found;
	const why = freezeRefusal(doc, segment, p.at_us);
	if (why !== undefined) return `정지 화면: ${why}`;
	const video = doc.assets.find((a) => a.id === segment.asset_id) as Asset;
	// the entry's name is the asset's (from-document writes it): CapCut's own name for a frozen frame
	return seedAsset(
		{ ...inline, name: "Freeze" },
		{
			name: "Freeze",
			freeze: {
				source_entry_id: video.id,
				source_path: entryPathOf(video) as string,
				timestamp_us: sourceTime(segment, p.at_us - segment.at_us),
			},
		},
	);
}

/**
 * The asset of `segment.reverse` as CapCut's own reverse: the 조각's video entry with `reverse_path` naming the copy
 * of the reversed file in the draft (`nativeReverseAsset`). The file must be the whole source reversed, without
 * sound (the daemon's `media.reverse` makes it so in a draft project). A refusal's reason as a string.
 */
function reversedFile(
	doc: VideoDocument,
	p: Params,
	inline: Params,
): Params | string | undefined {
	const found =
		typeof p.segment_id === "string"
			? findSegment(doc, p.segment_id)
			: undefined;
	if (!found) return undefined;
	const target = nativeReverseTarget(doc, found.segment);
	if ("refused" in target) return `거꾸로 재생: ${target.message}`;
	const source = asObj(inline.source) as unknown as Locator | undefined;
	if (!source?.sha256)
		return "거꾸로 재생: the reversed file has no file of its own";
	const made = asObj(asObj(inline.provenance)?.params);
	if (made?.in_us !== 0 || made.out_us !== target.duration)
		return "거꾸로 재생: CapCut's reversed copy is the whole file reversed, and this file is a part of it";
	return nativeReverseAsset(target, {
		sha256: source.sha256,
		rel: reverseCopyRel(source.sha256),
		source,
	}) as Params;
}

/**
 * A job's finished asset as a draft project takes it (#1554): with the seed `seedFor` makes and the core values of its
 * entry under its own props, as a placed asset of a batch gets them, and the core 조각 values of the entry (`segment`)
 * for the 조각 the job's placeholder held. Undefined when the asset already has CapCut fields; `refused` when the
 * document does not hold what the entry needs.
 */
export function seededResult(
	asset: Asset,
	canvas: VideoDocument["canvas"],
	options: SeedForOptions = {},
): { readonly asset: Asset; readonly segment: Props } | NoSeed | undefined {
	const seed = seedFor(asset, options);
	if (seed === undefined || "refused" in seed) return seed;
	const np = newEntryProps(seed, canvas, placeOf(seed));
	return {
		asset: {
			...asset,
			props: { ...np.asset, ...asset.props },
			capcut: seedFields(seed),
		},
		segment: np.segment,
	};
}

/** Where a new text or sticker sits (CapCut units): a caption low, a text above the middle, a sticker centred. */
function placeOf(seed: NewEntrySeed): { x: number; y: number } | undefined {
	return seed.entry === "text" || seed.entry === "subtitle"
		? textPosition(seed.entry)
		: undefined;
}

/**
 * When the batch made a picture track or put a new 조각 on one: `track.set_layer` for every picture track whose layer
 * the written draft's own fields give otherwise (#1370). The core puts a new track on top, CapCut draws by each 조각's
 * `render_index`, so the others move too. A batch that only moves layers gets no fix: a move CapCut cannot show is
 * the judgement's to refuse, not this pass's to undo.
 */
function layerFixes(
	doc: VideoDocument,
	commands: readonly Command[],
	io: DraftBatchIo,
): Command[] {
	const applied = io.apply(doc, commands);
	if (!applied) return [];
	const oldTracks = new Set(doc.tracks.map((t) => t.id));
	const oldSegments = new Set(
		doc.tracks.flatMap((t) => t.segments.map((s) => s.id)),
	);
	const pictures = applied.tracks.filter((t) => t.type === "visual");
	const placed = pictures.some(
		(t) =>
			!oldTracks.has(t.id) || t.segments.some((s) => !oldSegments.has(s.id)),
	);
	if (!placed) return [];
	let back: VideoDocument;
	try {
		// without fishcut.json: the layers CapCut's own fields give (the namespace would repeat the core's)
		const draft = io.write(applied);
		back = io.read({
			...draft,
			files: draft.files.filter((f) => f.path !== NAMESPACE_FILE),
		});
	} catch {
		return [];
	}
	const layerOf = new Map(
		back.tracks
			.filter((t) => t.type === "visual")
			.map((t) => [t.id.toLowerCase(), t.layer]),
	);
	const draftId =
		typeof applied.capcut?.id === "string" ? applied.capcut.id : "";
	const fixes: Command[] = [];
	for (const t of pictures) {
		// the id the writer gives the track (from-document.ts `outId`)
		const id = CAPCUT_ID.test(t.id) ? t.id : derivedId("track", draftId, t.id);
		const layer = layerOf.get(id.toLowerCase());
		if (layer !== undefined && layer !== t.layer)
			fixes.push({
				type: "track.set_layer",
				params: { track_id: t.id, layer },
			});
	}
	return fixes;
}
