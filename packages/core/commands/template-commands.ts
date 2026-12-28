// Commands that build from template data (frames, script styles, text styles). They are ordinary commands: one
// class each, registered in createDefaultCommands, undoable as one entry, the same for the editor and the CLI.
//   frame.apply      the frame's tracks (timeless layout)
//   frame.set_title  the top title (the whole video, #1012) and the title card, bound to script words (#830)
//   segment.set_enlarged  크게 보이기 (#1672): a screen segment over the frame's enlarged region; the title rule
//                    empties the title lines for its span
//   subtitles.build  subtitle chunks from the script words, by the style's numeric rules
//   text.insert_combo  a text combo's texts on new 글자 tracks (text-combo.ts)
//   captions.add_translation  translated subtitles on a 자막 <language> track (caption-translation.ts)

import {
	allTracks,
	byStart,
	createAsset,
	createSegment,
	createTrack,
	DOCUMENT_ID,
	type Keyframe,
	type MainTrack,
	mainTrackOf,
	type Props,
	resizeGuides,
	type ScriptLine,
	type ScriptWord,
	type Segment,
	type Timing,
	type Track,
	type VideoDocument,
	type WordAnchor,
} from "../document/index.ts";
import { defined, type Json } from "../kernel/index.ts";
import { estimateWordTimes } from "../providers/speech/estimate.ts";
import {
	ENLARGED_PROP,
	enlargedFrame,
	enlargeProblem,
} from "../templates/enlarged.ts";
import {
	aspectName,
	BUNDLED_TEMPLATES,
	type CardSpec,
	type Frame,
	findFrame,
	findPreset,
	findStyle,
	frameAspects,
	frameForCanvas,
	frameMainTrackId,
	frameOfDocument,
	regionTransform,
	round6,
	type Style,
	styleFrames,
	styleOfDocument,
	type TrackRole,
	toUnitY,
} from "../templates/index.ts";
import { templateSnapshot } from "../templates/snapshot.ts";
import {
	chunkWords,
	subtitleLines,
	type TimedWord,
} from "../templates/subtitles.ts";
import { AddCaptionTranslationCommand } from "./caption-translation.ts";
import { CommandHandler, type CommandRegistry } from "./command.ts";
import {
	dropUnusedAssets,
	locateAsset,
	locateSegment,
	markEdited,
	setTrack,
	updateSegment,
} from "./edit.ts";
import type { Params } from "./params.ts";
import {
	clipKeyframes,
	hasMeasuredWords,
	measuredWordTimes,
	retimeAnchored,
	type WordTimes,
} from "./script.ts";
import { InsertTextComboCommand } from "./text-combo.ts";
import { fitTitleSpans, titleSpanEnd } from "./title-span.ts";
import { badParam, type CommandContext, conflict, notFound } from "./types.ts";

export function frameParam(
	p: Params,
	doc: VideoDocument,
	key = "frame",
): Frame {
	const id = p.string(key);
	const frame =
		doc.frame === id ? (frameOfDocument(doc) ?? findFrame(id)) : findFrame(id);
	if (!frame) notFound(key, `frame "${id}" does not exist`);
	return frame;
}

function styleParam(
	p: Params,
	frame: Frame,
	doc: VideoDocument,
): Style | undefined {
	const id = p.optString("style");
	if (id === undefined) return undefined;
	const style =
		(doc.frame === frame.id && doc.style === id
			? styleOfDocument(doc)
			: undefined) ??
		findStyle(id, frame.id) ??
		findStyle(id);
	if (!style) notFound("style", `style "${id}" does not exist`);
	if (!styleFrames(style).includes(frame.id))
		badParam(
			"style",
			`style "${id}" is made for frame ${styleFrames(style).join(", ")}, not "${frame.id}"`,
		);
	return style;
}

function presetProps(doc: VideoDocument, id: string): Props {
	const preset = findPreset(id, doc);
	if (!preset) throw new Error(`text style preset "${id}" is missing`);
	return { ...preset.props, style_preset: id };
}

export function frameTrack(
	doc: VideoDocument,
	frame: Frame,
	role: TrackRole,
	n = 0,
): Track {
	const spec = frame.tracks.filter((t) => t.role === role)[n];
	const track = spec && doc.tracks.find((t) => t.id === spec.id);
	if (!track)
		notFound(
			"frame",
			`the document has no ${role} track of frame "${frame.id}"; run frame.apply first`,
		);
	return track;
}

/** Word times to lay new segments out with: measured once aligned, estimated from the script before. */
interface WordClock {
	readonly times: ReadonlyMap<string, WordTimes>;
	readonly timing: Timing;
}

export function wordClock(
	doc: VideoDocument,
	language: string,
	rate: number | undefined,
): WordClock {
	const { lines } = doc.script;
	return hasMeasuredWords(doc)
		? { times: measuredWordTimes(lines), timing: "measured" }
		: { times: estimateWordTimes(lines, language, rate), timing: "estimated" };
}

export const anchor = (
	word: { readonly id: string },
	edge: WordAnchor["edge"] = "start",
	offset_us = 0,
): WordAnchor => ({ word_id: word.id, edge, offset_us });

interface NewSegment {
	readonly id: string;
	readonly track: Track;
	/** The segment is of the asset's kind. */
	readonly asset: { kind: string; props: Props; name?: string };
	readonly props: Props;
	/** Word anchors; none for a segment placed by time, from 0 (the whole-video title, #1012). */
	readonly anchors?: { start?: WordAnchor; end?: WordAnchor };
	readonly duration_us?: number;
	readonly keyframes?: { [prop: string]: Keyframe[] };
}

/** Every id the document uses. */
export function reservedIds(doc: VideoDocument): Set<string> {
	return new Set([
		...doc.assets.map((a) => a.id),
		...allTracks(doc).flatMap((t) => [t.id, ...t.segments.map((s) => s.id)]),
		...doc.script.lines.flatMap((l) => [l.id, ...l.words.map((w) => w.id)]),
		...doc.slots.map((s) => s.id),
		...(doc.notes ?? []).map((n) => n.id),
	]);
}

/** Keep the usual subtitle ID when free. A compact stem leaves room for the suffix without shortening the line ID. */
function claimSubtitleId(preferred: string, reserved: Set<string>): string {
	let id = preferred;
	for (let n = 2; reserved.has(id); n++) {
		id = `${preferred}.${n}`;
		if (!DOCUMENT_ID.test(id))
			id = id.replace(/^seg_sub_/, "sub:").replace(/^asset_sub_/, "suba:");
	}
	reserved.add(id);
	return id;
}

/** Replace segments on tracks: drop `removeIds` (and their now unused assets), then add the new ones. */
function placeSegments(
	doc: VideoDocument,
	ctx: CommandContext,
	removeIds: ReadonlySet<string>,
	added: readonly NewSegment[],
	clock: WordClock,
	avoidIdCollisions = false,
): VideoDocument {
	const dropped: string[] = [];
	let tracks = doc.tracks.map((t) => {
		if (!t.segments.some((s) => removeIds.has(s.id))) return t;
		for (const s of t.segments)
			if (removeIds.has(s.id)) dropped.push(s.asset_id);
		return { ...t, segments: t.segments.filter((s) => !removeIds.has(s.id)) };
	});
	let next: VideoDocument = { ...doc, tracks };
	next = dropUnusedAssets(next, dropped);
	const reserved = avoidIdCollisions ? reservedIds(next) : undefined;
	const assets = [...next.assets];
	const byTrack = new Map<string, Segment[]>();
	for (const n of added) {
		const id = reserved ? claimSubtitleId(n.id, reserved) : n.id;
		const preferredAssetId = `asset_${n.id.replace(/^seg_/, "")}`;
		const asset = createAsset(ctx.kinds, {
			id: reserved
				? claimSubtitleId(preferredAssetId, reserved)
				: preferredAssetId,
			kind: n.asset.kind,
			...(n.asset.name ? { name: n.asset.name } : {}),
			props: n.asset.props,
		});
		assets.push(asset);
		let seg: Segment = {
			...createSegment(ctx.kinds, {
				id,
				kind: n.asset.kind,
				asset_id: asset.id,
				at_us: 0,
				duration_us: n.duration_us ?? 1,
				props: n.props,
			}),
			...(n.anchors ? { anchors: n.anchors } : {}),
		};
		seg = retimeAnchored(seg, clock.times, false, clock.timing);
		if (n.keyframes) seg = clipKeyframes({ ...seg, keyframes: n.keyframes });
		const list = byTrack.get(n.track.id) ?? [];
		list.push(seg);
		byTrack.set(n.track.id, list);
	}
	tracks = next.tracks.map((t) => {
		const more = byTrack.get(t.id);
		if (!more) return t;
		return {
			...t,
			segments: [...t.segments, ...more].sort(byStart),
		};
	});
	return { ...next, tracks, assets };
}

function line(
	doc: VideoDocument,
	p: Params,
	key: string,
	fallback: number,
): ScriptLine {
	const id = p.optString(key);
	const lines = doc.script.lines;
	const found =
		id === undefined ? lines.at(fallback) : lines.find((l) => l.id === id);
	if (!found || found.words.length === 0)
		notFound(
			key,
			id === undefined
				? "the script needs more lines first (script.set)"
				: `script line "${id}" does not exist or has no words`,
		);
	return found;
}

export const first = (l: ScriptLine): ScriptWord => l.words[0] as ScriptWord;
const last = (l: ScriptLine): ScriptWord => l.words.at(-1) as ScriptWord;

const ESTIMATE = {
	language:
		"Script language for planned times before narration (default: the style's, else ko)",
	rate: "Syllables per second for planned times (default: the style's voice rate)",
};

/** An empty track of the frame, as its spec says. */
const newFrameTrack = (t: Frame["tracks"][number], main?: MainTrack): Track =>
	createTrack({
		id: t.id,
		type: t.type,
		name: t.name,
		...defined({ layer: t.layer, main }),
	});

export class FrameApplyCommand extends CommandHandler {
	readonly type = "frame.apply";
	readonly description =
		"Add a frame's tracks (layout roles: screen, title, subtitle, card, narration, bgm, sfx); tracks that already exist stay. The document takes the frame's canvas size and frame rate (or the aspect's size)";
	readonly params = {
		frame: "Frame id, e.g. letterbox",
		aspect:
			'Optional canvas shape the frame offers, e.g. "16:9" for fullscreen (default: the frame\'s own, 9:16)',
		style:
			"Optional style id the document is started with (it must fit the frame); recorded as doc.style, which the style check reads. Default: the style already recorded when it fits this frame, else a new skill frame's default, else none",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const frame = frameParam(p, doc);
		const aspect = p.optString("aspect");
		const style = styleParam(p, frame, doc);
		p.done();
		// the document takes the frame's canvas (size and frame rate: product-stage is 60 fps), or an aspect's size
		let size: { width: number; height: number } = frame.canvas;
		if (aspect !== undefined && aspect !== aspectName(frame.canvas)) {
			const a = frame.aspects?.[aspect];
			if (!a)
				badParam(
					"aspect",
					`frame "${frame.id}" takes ${frameAspects(frame).join(", ")}, not "${aspect}"`,
				);
			size = a.canvas;
		}
		const canvas = {
			width: size.width,
			height: size.height,
			fps: { ...frame.canvas.fps },
		};
		const same =
			doc.canvas.width === canvas.width &&
			doc.canvas.height === canvas.height &&
			doc.canvas.fps.num === canvas.fps.num &&
			doc.canvas.fps.den === canvas.fps.den;
		const have = new Set(doc.tracks.map((t) => t.id));
		// the frame's screen track is the main track (glossary 메인 트랙) when this command adds it to a document that
		// has none yet; a new, empty track has no gaps, so its magnet is on
		const main = mainTrackOf(doc) ? undefined : frameMainTrackId(frame);
		const added = frame.tracks
			.filter((t) => !have.has(t.id))
			.map((t) =>
				newFrameTrack(t, t.id === main ? { magnet: true } : undefined),
			);
		// the document records its frame (frameOfDocument reads it; track ids are shared between frames)
		const previous = styleOfDocument(doc);
		const keep =
			style ??
			(previous && styleFrames(previous).includes(frame.id)
				? previous
				: doc.frame !== frame.id && !BUNDLED_TEMPLATES.frames.includes(frame)
					? findStyle(frame.default_style, frame.id)
					: undefined);
		if (
			same &&
			added.length === 0 &&
			doc.frame === frame.id &&
			doc.style === keep?.id
		)
			return placeBanner(doc, ctx, frame);
		const { style: _old, template_snapshot: oldSnapshot, ...rest } = doc;
		const snapshot =
			doc.frame === frame.id && doc.style === keep?.id
				? oldSnapshot
				: templateSnapshot(
						frame,
						keep,
						doc.frame === frame.id ? doc : undefined,
					);
		const next = {
			...rest,
			...(keep ? { style: keep.id } : {}),
			...(snapshot ? { template_snapshot: snapshot } : {}),
			frame: frame.id,
			...(same ? {} : { ...resizeGuides(doc, doc.canvas, canvas), canvas }),
			tracks: [...doc.tracks, ...added],
		};
		return placeBanner(next, ctx, frame);
	}
}

/**
 * The frame's banner pieces (post-app's bars, body and post meta line), one segment each on its empty banner track.
 * Placed by time like the title lines (#1012): 0 .. the end of everything else, which the title rule keeps after
 * every edit; a document with nothing else yet gets the frame's tail length. A banner track that already has a
 * segment (placed before, or a person's) stays as it is.
 */
function placeBanner(
	doc: VideoDocument,
	ctx: CommandContext,
	frame: Frame,
): VideoDocument {
	const pieces = (frame.banner ?? []).filter(
		(b) => doc.tracks.find((t) => t.id === b.track)?.segments.length === 0,
	);
	if (pieces.length === 0) return doc;
	const end = titleSpanEnd(doc);
	const duration = end > 0 ? end : frame.title.tail_us;
	const added = pieces.map((b): NewSegment => {
		const track = doc.tracks.find((t) => t.id === b.track) as Track;
		const id = `seg_${b.track.replace(/^trk_/, "")}`;
		if (b.preset !== undefined)
			return {
				id,
				track,
				asset: {
					kind: "text",
					name: b.name,
					props: { ...presetProps(doc, b.preset), text: b.text ?? "" },
				},
				props: { y: round6(toUnitY(frame, b.center_y ?? 0)) },
				duration_us: duration,
			};
		const region = b.region ?? {
			x: 0,
			y: 0,
			w: frame.canvas.width,
			h: frame.canvas.height,
		};
		const size = { width: region.w, height: region.h };
		const fit = regionTransform(frame, region, size);
		return {
			id,
			track,
			asset: {
				kind: "solid",
				name: b.name,
				props: { color: b.color ?? "#FFFFFF", ...size },
			},
			props: { x: fit.x, y: fit.y },
			duration_us: duration,
		};
	});
	return placeSegments(doc, ctx, new Set(), added, {
		times: new Map(),
		timing: "estimated",
	});
}

/**
 * The card's pieces: white panel, two lines closing in at the pop, the title spinning in, and a backing over the
 * screen region so the first scene stays hidden around the card. Until the next line's first word each piece is a
 * segment of its own (`seg_card_*`); the last `end_offset_us` is the opening (카드 열림), a segment per piece
 * (`seg_card_*_open`) in its final look with an inverted band mask (CapCut "미러" 마스크) over the frame, whose
 * height grows from the card's centre line and uncovers the screen region. The opening segments start at the next
 * line's first word, so their keyframes start there however the word times move.
 */
function cardSegments(
	doc: VideoDocument,
	frame: Frame,
	card: CardSpec,
	title: readonly string[],
	anchors: { start: WordAnchor; mid: WordAnchor; end: WordAnchor },
): NewSegment[] {
	const region = frame.regions[card.region as "screen"];
	const [b0top, b0bottom] = card.band_before;
	const [b1top, b1bottom] = card.band_after;
	const pop = card.pop_us;
	const grown = pop + card.grow_us;
	const easeOut: [number, number, number, number] = [0.215, 0.61, 0.355, 1];
	const backOut: [number, number, number, number] = [0.34, 1.56, 0.64, 1];
	const kf = (
		at_us: number,
		value: number,
		interp: Keyframe["interp"] = "linear",
		bezier?: [number, number, number, number],
	): Keyframe => ({
		at_us,
		value: round6(value),
		interp,
		...(bezier ? { bezier } : {}),
	});
	const panelSize = { width: region.w, height: region.h };
	const panel = regionTransform(frame, region, panelSize);
	const bandY = (top: number, bottom: number) =>
		toUnitY(frame, region.y + (top + bottom) / 2);
	const lineY = (y: number) => toUnitY(frame, region.y + y);
	const lineSize = { width: region.w, height: card.line_thickness };
	const lineFit = regionTransform(
		frame,
		{ ...region, h: card.line_thickness },
		lineSize,
	);
	const reveal = (): Keyframe[] => [
		kf(0, 0.02, "bezier", easeOut),
		kf(card.line_reveal_us, 1),
	];
	const move = (from: number, to: number): Keyframe[] => [
		kf(0, from, "hold"),
		kf(pop, from, "bezier", easeOut),
		kf(grown, to),
	];
	const s0 = card.enter_scale / card.pop_scale;
	const s1 = 1 / card.pop_scale;
	const scale = (): Keyframe[] => [
		kf(0, s0, "bezier", backOut),
		kf(card.enter_us, s1, "hold"),
		kf(pop, s1, "bezier", backOut),
		kf(pop + card.pop_settle_us, 1),
	];
	const solid = (color: string, size: { width: number; height: number }) => ({
		kind: "solid",
		props: { color, width: size.width, height: size.height },
	});
	const introAnchors = { start: anchors.start, end: anchors.mid };
	const openAnchors = { start: anchors.mid, end: anchors.end };
	// the gap: centred on the card's final band, wide enough to uncover the whole screen region at the end
	const gapY = region.y + (b1top + b1bottom) / 2;
	const gapHalf = Math.max(gapY - region.y, region.y + region.h - gapY);
	const gapFull = (2 * gapHalf) / frame.canvas.height;
	const openMask = {
		mask: "band",
		mask_invert: true,
		mask_y: round6(toUnitY(frame, gapY)),
	};
	// mask_height must stay above 0, so the gap starts as a hair
	const openKeyframes = {
		mask_height: [
			kf(0, 0.0001, "bezier", [...card.open_ease]),
			kf(card.end_offset_us, gapFull),
		],
	};
	// Each piece twice: `intro` with its own keyframes until the next line's first word, then `open` in its final look
	// under the opening mask. `look` is the piece's final props; `kfs` its intro keyframes (the backing has none).
	const pieces: {
		name: string;
		track: number;
		asset: NewSegment["asset"];
		props: Props;
		look: Props;
		kfs?: NewSegment["keyframes"];
	}[] = [
		{
			name: "back",
			track: 4,
			asset: { ...solid(frame.background, panelSize), name: "제목 카드 뒷판" },
			props: { x: panel.x, y: panel.y },
			look: { x: panel.x, y: panel.y },
		},
		{
			name: "panel",
			track: 0,
			asset: { ...solid(card.panel_color, panelSize), name: "제목 카드 판" },
			props: { x: panel.x, y: panel.y },
			look: {
				x: panel.x,
				y: round6(bandY(b1top, b1bottom)),
				scale_y: round6((b1bottom - b1top) / region.h),
			},
			kfs: {
				scale_y: move(
					(b0bottom - b0top) / region.h,
					(b1bottom - b1top) / region.h,
				),
				y: move(bandY(b0top, b0bottom), bandY(b1top, b1bottom)),
			},
		},
		{
			name: "line_top",
			track: 1,
			asset: { ...solid(card.ink, lineSize), name: "제목 카드 위 선" },
			props: { x: lineFit.x },
			look: { x: lineFit.x, y: round6(lineY(b1top)) },
			kfs: { y: move(lineY(b0top), lineY(b1top)), scale_x: reveal() },
		},
		{
			name: "line_bottom",
			track: 2,
			asset: { ...solid(card.ink, lineSize), name: "제목 카드 아래 선" },
			props: { x: lineFit.x },
			look: { x: lineFit.x, y: round6(lineY(b1bottom)) },
			kfs: { y: move(lineY(b0bottom), lineY(b1bottom)), scale_x: reveal() },
		},
		{
			name: "title",
			track: 3,
			asset: {
				kind: "text",
				props: {
					...presetProps(doc, card.title_preset),
					text: title.join("\n"),
				},
			},
			props: { x: panel.x, y: panel.y },
			look: { x: panel.x, y: panel.y },
			kfs: {
				scale_x: scale(),
				scale_y: scale(),
				rotation: [
					kf(0, card.enter_rotation, "bezier", easeOut),
					kf(card.enter_us, 0),
				],
				opacity: [kf(0, 0), kf(card.fade_in_us, 1)],
			},
		},
	];
	const piece = (p: (typeof pieces)[number], opening: boolean): NewSegment => ({
		id: `seg_card_${p.name}${opening ? "_open" : ""}`,
		track: frameTrack(doc, frame, "card", p.track),
		asset: p.asset,
		props: opening ? { ...p.look, ...openMask } : p.props,
		anchors: opening ? openAnchors : introAnchors,
		...(opening
			? { keyframes: openKeyframes }
			: p.kfs
				? { keyframes: p.kfs }
				: {}),
	});
	return [
		...pieces.map((p) => piece(p, false)),
		...pieces.map((p) => piece(p, true)),
	];
}

/** A document made before the card's backing track existed gets the card tracks of the frame it lacks. */
function withCardTracks(doc: VideoDocument, frame: Frame): VideoDocument {
	if (!frame.card) return doc;
	const have = new Set(doc.tracks.map((t) => t.id));
	const missing = frame.tracks.filter(
		(t) => t.role === "card" && !have.has(t.id),
	);
	if (missing.length === 0) return doc;
	return {
		...doc,
		tracks: [...doc.tracks, ...missing.map((t) => newFrameTrack(t))],
	};
}

export class FrameTitleCommand extends CommandHandler {
	readonly type = "frame.set_title";
	readonly description =
		"Set the frame's top title (one preset per line) and its title card. The title lines run the whole video, from 0 to the end of everything else, and keep following that end after every later edit; the card is bound to script words, from the title line's first word to the next line's first word + the frame's offset, and over that last stretch it opens from its centre line (a keyframed inverted band mask) to show the screen behind it. The line chosen as the next one is not recorded, only the anchors are: script.set and script.insert_line keep a card that sat on the first line with words after the title line on whatever line is there after the edit (#1953); the screen cuts and subtitles bound to the old line do not move with it. Running it again replaces both";
	readonly params = {
		frame: "Frame id, e.g. letterbox",
		style: "Optional style id (planned-time language and rate)",
		lines:
			'Title lines, e.g. ["첫 줄", "둘째 줄"] (the frame\'s title line count)',
		line_id: "Script line read as the title (default: the first line)",
		next_line_id: "Line after the card (default: the second line)",
		sfx_segment_id:
			"Optional audio segment (e.g. the card chime) to bind to the title line's first word + the frame's card_sfx offset",
		...ESTIMATE,
	};

	run(input: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const frame = frameParam(p, input);
		const style = styleParam(p, frame, input);
		const doc = withCardTracks(input, frame);
		const t = frame.regions.title;
		if (!t) badParam("frame", `frame "${frame.id}" has no title lines`);
		const raw = p.raw("lines");
		if (
			!Array.isArray(raw) ||
			raw.length !== t.lines ||
			!raw.every((t) => typeof t === "string" && t.trim() !== "")
		)
			badParam("lines", `lines must be ${t.lines} non-empty strings`);
		const title = raw as string[];
		const titleLine = line(doc, p, "line_id", 0);
		const nextLine = line(doc, p, "next_line_id", 1);
		const sfxId = p.optString("sfx_segment_id");
		const language = p.optString("language") ?? style?.language ?? "ko";
		const rate = p.has("rate") ? p.number("rate") : style?.voice.rate;
		p.done();
		const clock = wordClock(doc, language, rate);
		const titleStart = anchor(first(titleLine));
		const added: NewSegment[] = [];
		const y0 = t.center_y - (t.pitch * (title.length - 1)) / 2;
		// the whole video (#1012): placed by time, not words; the document rule (fitTitleSpans) runs it to the end
		// of everything else. This length only stands while there is nothing else: the script's last word + tail.
		const lastLine = doc.script.lines.at(-1);
		const spoken = lastLine?.words.length
			? clock.times.get(last(lastLine).id)?.end_us
			: undefined;
		const provisional = Math.max(1, (spoken ?? 0) + frame.title.tail_us);
		title.forEach((text, i) => {
			added.push({
				id: `seg_title_${i + 1}`,
				track: frameTrack(doc, frame, "title", i),
				asset: {
					kind: "text",
					props: {
						...presetProps(
							doc,
							frame.title.presets[i] ?? frame.title.presets[0] ?? "",
						),
						text,
					},
				},
				props: { y: round6(toUnitY(frame, y0 + i * t.pitch)) },
				duration_us: provisional,
			});
		});
		if (frame.card)
			added.push(
				...cardSegments(doc, frame, frame.card, title, {
					start: titleStart,
					mid: anchor(first(nextLine)),
					end: anchor(first(nextLine), "start", frame.card.end_offset_us),
				}),
			);
		// running it again replaces the title lines whole: every piece on the frame's title tracks goes, the rule's pieces
		// around enlarged segments (#1672) and a person's cut included, or they would overlap the new line
		const ids = new Set(added.map((a) => a.id));
		for (const spec of frame.tracks.filter((x) => x.role === "title"))
			for (const s of doc.tracks.find((x) => x.id === spec.id)?.segments ?? [])
				ids.add(s.id);
		const next = placeSegments(doc, ctx, ids, added, clock);
		return sfxId === undefined
			? next
			: bindSfx(next, ctx, frame, sfxId, titleStart, clock);
	}
}

/** #830: the chime plays at the title line's first word + offset, as an anchor (no 0.6 s literal). */
export function bindSfx(
	doc: VideoDocument,
	ctx: CommandContext,
	frame: Frame,
	segmentId: string,
	titleStart: WordAnchor,
	clock: WordClock,
): VideoDocument {
	const offset_us = frame.audio.card_sfx?.offset_us ?? frame.card?.pop_us ?? 0;
	const { trackIndex, track, index, segment } = locateSegment(
		doc,
		segmentId,
		"params.sfx_segment_id",
	);
	const bound = retimeAnchored(
		{ ...segment, anchors: { start: { ...titleStart, offset_us } } },
		clock.times,
		ctx.kinds.get(segment.kind)?.timed ?? false,
		clock.timing,
	);
	return setTrack(doc, trackIndex, {
		...track,
		segments: track.segments.with(index, bound).sort(byStart),
	});
}

/** The id of a line's n-th subtitle chunk (n from 1). `subtitleChunkLine` reads it back. */
function subtitleChunkId(lineId: string, n: number): string {
	return `seg_sub_${lineId}_${n}`;
}

/**
 * The script line a subtitle chunk belongs to: the line of the word its start anchor is bound to (its end anchor
 * when the start has none), because a chunk follows its words. A chunk with no anchor into the script is the line
 * in its id (`subtitleChunkId`), so a chunk made loose from its words still goes with its line. Undefined for a
 * chunk of no line (a hand-made one).
 */
function subtitleChunkLine(
	seg: Segment,
	lineOfWord: ReadonlyMap<string, string>,
): string | undefined {
	for (const a of [seg.anchors?.start, seg.anchors?.end]) {
		const line = a && lineOfWord.get(a.word_id);
		if (line) return line;
	}
	const match = /^(?:seg_sub_(.+)_\d+(?:\.\d+)?|sub:(.+)_\d+\.\d+)$/.exec(
		seg.id,
	);
	return match?.[1] ?? match?.[2];
}

export class SubtitlesBuildCommand extends CommandHandler {
	readonly type = "subtitles.build";
	readonly description =
		"Rebuild the frame's subtitle track from the script words: one line (two on the HyperFrames frames, one again for a one-line style), at most max_words words, about target_us each, no wider than the subtitle box. Each chunk is bound to its words (anchors) and takes its line's speaker colour from the style (voice.speakers.<id>.caption_color). The first chunk after the title card starts when the card ends. The covered line is skipped unless explicitly requested in `lines`. Without `lines` every chunk of the track is replaced, a hand-fixed one too; with `lines` only the chunks of those script lines are (a chunk is its line's by the word its start anchor is bound to), and the chunks of the other lines and the ones bound to no line stay as they are";
	readonly params = {
		frame: "Frame id, e.g. letterbox",
		style:
			"Style id for the numeric rules (subtitle max_words, target_us) and planned times",
		lines:
			"Optional script line ids: rebuild only these lines' chunks and keep the rest of the track (default: every line not covered by the title card, and the whole track is replaced). An id the script does not have is rejected (not_found)",
		max_words: "Override the style's max_words",
		target_us: "Override the style's target_us",
		...ESTIMATE,
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const base = frameParam(p, doc);
		const style = styleParam(p, base, doc);
		// a document on another canvas shape (fullscreen 16:9) uses that shape's subtitle place and preset
		const frame = frameForCanvas(base, doc.canvas);
		const box = frame.regions.subtitle;
		const subtitle = frame.subtitle;
		if (!box || !subtitle)
			badParam("frame", `frame "${frame.id}" has no subtitles`);
		const only = p.raw("lines");
		if (
			only !== undefined &&
			!(Array.isArray(only) && only.every((x) => typeof x === "string"))
		)
			badParam("lines", "lines must be a list of line ids");
		const maxWords =
			p.optInt("max_words") ?? style?.numeric.subtitle?.max_words ?? 5;
		const target =
			p.optInt("target_us") ?? style?.numeric.subtitle?.target_us ?? 1_500_000;
		const language = p.optString("language") ?? style?.language ?? "ko";
		const rate = p.has("rate") ? p.number("rate") : style?.voice.rate;
		p.done();
		if (maxWords < 1) badParam("max_words", "max_words must be at least 1");
		const track = frameTrack(doc, frame, "subtitle");
		const preset = presetProps(doc, subtitle.preset);
		const clock = wordClock(doc, language, rate);
		// the card (if the document has one) hides its lines' subtitles; the chunk after it waits for it
		const cardSegs = doc.tracks
			.filter((t) =>
				frame.tracks.some((f) => f.id === t.id && f.role === "card"),
			)
			.flatMap((t) => t.segments)
			.filter((s) => s.anchors?.start && s.anchors.end)
			.sort(byStart);
		// the card starts with its first segment and ends with the last one (the opening)
		const cardStart = cardSegs[0]?.anchors?.start?.word_id;
		const cardEnd = cardSegs.at(-1)?.anchors?.end;
		const coveredLine = doc.script.lines.find((l) =>
			l.words.some((w) => w.id === cardStart),
		)?.id;
		for (const id of (only as string[] | undefined) ?? [])
			if (!doc.script.lines.some((l) => l.id === id))
				notFound("lines", `script line "${id}" does not exist`);
		const lines = doc.script.lines.filter((l) =>
			only !== undefined
				? (only as string[]).includes(l.id)
				: l.id !== coveredLine,
		);
		const y = round6(toUnitY(frame, box.center_y));
		const added: NewSegment[] = [];
		for (const l of lines) {
			// a line's speaker paints its chunks (hey-claude: voice.speakers.<id>.caption_color)
			const color = l.speaker
				? style?.voice.speakers?.[l.speaker]?.caption_color
				: undefined;
			const words: TimedWord[] = [];
			for (const w of l.words) {
				const t = clock.times.get(w.id);
				if (t) words.push({ id: w.id, text: w.text, ...t });
			}
			if (words.length === 0) continue;
			let chunks = chunkWords(words, {
				max_words: maxWords,
				target_us: target,
				// a chunk may wrap to the frame's subtitle lines (the HyperFrames frames: two), one for a one-line style
				max_width_px:
					box.max_width * subtitleLines(box, style?.numeric.subtitle),
				font_size: Number(preset.font_size ?? 58),
			});
			const delayed = (c: TimedWord[]) =>
				cardEnd !== undefined && c[0]?.id === cardEnd.word_id;
			// a first chunk the card would leave too short joins the next one when that still fits
			if (chunks.length >= 2 && delayed(chunks[0] as TimedWord[]) && cardEnd) {
				const c0 = chunks[0] as TimedWord[];
				const end = (chunks[1] as TimedWord[])[0]?.start_us ?? 0;
				const startAt = (c0[0]?.start_us ?? 0) + cardEnd.offset_us;
				const merged = [...c0, ...(chunks[1] as TimedWord[])];
				if (end - startAt < 500_000 && merged.length <= maxWords)
					chunks = [merged, ...chunks.slice(2)];
			}
			chunks.forEach((c, k) => {
				const head = c[0] as TimedWord;
				const nextHead = chunks[k + 1]?.[0];
				added.push({
					id: subtitleChunkId(l.id, k + 1),
					track,
					asset: {
						kind: "text",
						props: {
							...preset,
							...(color ? { color } : {}),
							text: c.map((w) => w.text).join(" "),
						},
					},
					props: { y },
					anchors: {
						start: anchor(
							head,
							"start",
							delayed(c) && cardEnd ? cardEnd.offset_us : 0,
						),
						end: nextHead
							? anchor(nextHead)
							: anchor(c.at(-1) as TimedWord, "end"),
					},
				});
			});
		}
		// no `lines`: the whole track is made again; with `lines` only those lines' chunks go and the rest stays (#1811)
		const lineOfWord = new Map<string, string>();
		for (const l of doc.script.lines)
			for (const w of l.words) lineOfWord.set(w.id, l.id);
		const rebuilt = new Set(only as string[] | undefined);
		const remove = new Set(
			track.segments
				.filter(
					(s) =>
						only === undefined ||
						rebuilt.has(subtitleChunkLine(s, lineOfWord) ?? ""),
				)
				.map((s) => s.id),
		);
		return placeSegments(doc, ctx, remove, added, clock, true);
	}
}

/** The transform fields a fit sets; a keyframe column on one of them would override the fit. */
const PLACEMENT = ["x", "y", "scale_x", "scale_y"] as const;

/**
 * 크게 보이기 (glossary, #1672): a picture or clip on the frame's screen track fills the frame's enlarged region
 * (letterbox: y 160..1630, over the title lines) or goes back to its screen region. It places the segment with the
 * same fit the screen step uses (`regionTransform`: the whole picture inside the region at its own aspect) and keeps
 * the mark in the segment's own `enlarged` prop. It does not touch the title: the document rule (`fitTitleSpans`)
 * runs in the same apply and empties the title lines for the segment's span, so one command is one history entry.
 */
export class SetEnlargedCommand extends CommandHandler {
	readonly type = "segment.set_enlarged";
	readonly description =
		"크게 보이기: show a picture or clip of the frame's screen track over the frame's enlarged region (true: fitted to the region and marked; the title lines are empty for its span), or back in the screen region (false). Rejected (bad_params) for a document without a frame, a segment off the frame's screen track, a kind other than video and image, and an asset without width and height";
	readonly params = {
		segment_id: "Picture or video segment on the frame's screen track",
		enlarged:
			"true shows it over the enlarged region, false puts it back in the screen region",
	};

	run(doc: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const loc = locateSegment(doc, p.string("segment_id"));
		const on = p.optBoolean("enlarged");
		p.done();
		if (on === undefined) badParam("enlarged", "enlarged is required");
		const problem = enlargeProblem(doc, loc.track, loc.segment);
		if (problem !== undefined) badParam("segment_id", problem);
		const frame = enlargedFrame(doc) as Frame;
		const s = loc.segment;
		const moving = PLACEMENT.filter((f) => (s.keyframes?.[f]?.length ?? 0) > 0);
		if (moving.length > 0)
			conflict(
				"segment_id",
				`segment "${s.id}" has keyframes on ${moving.join(", ")}; remove them first (keyframe.remove), the fit sets those values`,
			);
		const asset = locateAsset(doc, s.asset_id).asset;
		const fit = regionTransform(
			frame,
			on ? frame.regions.enlarged : frame.regions.screen,
			{ width: Number(asset.props.width), height: Number(asset.props.height) },
		);
		const props: { [field: string]: Json } = { ...s.props, ...fit };
		if (on) props[ENLARGED_PROP] = true;
		else delete props[ENLARGED_PROP];
		const keys = new Set([...Object.keys(s.props), ...Object.keys(props)]);
		if ([...keys].every((k) => s.props[k] === props[k])) return doc;
		const next = markEdited(
			{ ...s, props },
			ctx.actor,
			[...PLACEMENT, ENLARGED_PROP].map((f) => `props.${f}`),
		);
		return updateSegment(doc, loc, next);
	}
}

export function registerTemplateCommands(
	registry: CommandRegistry,
): CommandRegistry {
	return registry
		.addRule(fitTitleSpans)
		.register(new FrameApplyCommand())
		.register(new FrameTitleCommand())
		.register(new SetEnlargedCommand())
		.register(new SubtitlesBuildCommand())
		.register(new InsertTextComboCommand())
		.register(new AddCaptionTranslationCommand());
}
