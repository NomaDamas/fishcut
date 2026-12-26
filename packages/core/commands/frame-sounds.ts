// The two sounds a frame is made with, each laid by one command (#2812), so the screen, the CLI, the built-in AI and
// the daemon's `frame.default_sound` put them in the same place:
//   frame.set_bgm       배경 음악 under the whole video: from 0 to the end of everything else, the same file again and
//                       again when it is shorter, at the frame's level under the voice and with no fade-out (the
//                       production rule, .agents/skills/fishcut/references/audio-mix.md). Without an asset it fits the
//                       music that is there to that end again
//   frame.set_card_sfx  the title card's sound: the title line's first word + the frame's `card_sfx` offset (#830)

import {
	type Asset,
	byStart,
	createSegment,
	DOCUMENT_ID,
	endOf,
	type Segment,
	type VideoDocument,
} from "../document/index.ts";
import { averageSpeed } from "../planner/speed.ts";
import { audioMixProfile, bgmBelowVoiceDb } from "../templates/audio-mix.ts";
import { cardBinding } from "../templates/card-anchor.ts";
import {
	type Frame,
	styleOfDocument,
	type TrackRole,
	trackOf,
} from "../templates/index.ts";
import { CommandHandler, type CommandRegistry } from "./command.ts";
import {
	addAsset,
	dropUnusedAssets,
	endedAfter,
	insertSegments,
	locateAsset,
	locateTrack,
	readAsset,
	setTrack,
	withoutSlotTargets,
} from "./edit.ts";
import type { Params } from "./params.ts";
import {
	anchor,
	bindSfx,
	first,
	frameParam,
	frameTrack,
	reservedIds,
	wordClock,
} from "./template-commands.ts";
import { titleSpanEnd } from "./title-span.ts";
import { badParam, type CommandContext, conflict, notFound } from "./types.ts";

/** The id of the music's first piece and of the card's sound, when the ones there have no id to keep. */
const BGM = "seg_bgm";
export const CARD_SFX = "seg_card_sfx";

/** Most times one file is laid after another: past this the file is a tick, not music, and the document only grows. */
const MAX_TURNS = 500;

/**
 * The end of everything but the music: what the music runs to. The whole-video title lines are left out too: they
 * follow the end of everything else, the music included (#1012), so counting them would make longer music look like
 * the video's own end.
 */
export function contentEnd(doc: VideoDocument, frame: Frame): number {
	const bgm = trackOf(frame, "bgm")?.id;
	return titleSpanEnd({
		...doc,
		tracks: doc.tracks.filter((t) => t.id !== bgm),
	});
}

/** Two ends closer than half a frame are the same picture. */
const halfFrame = (doc: VideoDocument): number =>
	(5e5 * doc.canvas.fps.den) / doc.canvas.fps.num;

export interface BgmFit {
	/** Where the rest of the video ends (narration, screens, subtitles). */
	readonly end_us: number;
	/** Where the music ends now. */
	readonly bgm_end_us: number;
	/** fits: ends with the video (within half a frame), or there is nothing yet to end with; short/long: before/after it. */
	readonly state: "fits" | "short" | "long";
	/** False when the music only starts after that end: there is no piece to cut or to go on from. */
	readonly fittable: boolean;
}

/**
 * Does the music still end with the video? The narration, a new script or moved pictures change the end after the music
 * was laid; `frame.set_bgm` without an asset fits it again. Undefined without music.
 */
export function bgmFit(doc: VideoDocument, frame: Frame): BgmFit | undefined {
	const track = trackOf(frame, "bgm")?.id;
	const music = doc.tracks.find((t) => t.id === track)?.segments ?? [];
	if (music.length === 0) return undefined;
	const end_us = contentEnd(doc, frame);
	const bgm_end_us = Math.max(...music.map(endOf));
	const over = bgm_end_us - end_us;
	const slack = halfFrame(doc);
	const state =
		end_us === 0 || Math.abs(over) <= slack
			? "fits"
			: over < 0
				? "short"
				: "long";
	const fittable = music.some((s) => s.at_us < end_us - slack);
	return { end_us, bgm_end_us, state, fittable };
}

const SOUND = {
	asset:
		"New audio asset description, added to the pool (same fields as asset.add)",
	asset_id: "Or an audio asset the document has",
};

/** The sound a command is given: a new asset, or one the document has. */
function soundParam(
	doc: VideoDocument,
	p: Params,
	ctx: CommandContext,
): { readonly doc: VideoDocument; readonly asset: Asset } | undefined {
	const inline = p.optNested("asset");
	const id = p.optString("asset_id");
	if (inline && id !== undefined)
		badParam("asset_id", "give asset_id or asset, not both");
	if (!inline && id === undefined) return undefined;
	const asset = inline
		? readAsset(inline, ctx.kinds)
		: locateAsset(doc, id as string).asset;
	if (asset.kind !== "audio")
		badParam(
			inline ? "asset" : "asset_id",
			`a sound is an audio asset, this one is ${asset.kind}`,
		);
	return { doc: inline ? addAsset(doc, asset) : doc, asset };
}

/** The frame's track for this sound; a frame that has none says so. */
function soundTrack(doc: VideoDocument, frame: Frame, role: TrackRole) {
	if (!trackOf(frame, role))
		badParam("frame", `frame "${frame.id}" has no ${role} track`);
	return locateTrack(doc, frameTrack(doc, frame, role).id);
}

/** A free id: `stem`, or `stem.2`, `stem.3`... */
function claimId(stem: string, taken: Set<string>): string {
	let id = stem;
	for (let n = 2; taken.has(id); n++) id = `${stem}.${n}`;
	taken.add(id);
	return id;
}

const lengthOf = (asset: Asset | undefined): number | undefined =>
	typeof asset?.props.duration_us === "number"
		? asset.props.duration_us
		: undefined;

const fade = (s: Segment | undefined, prop: "fade_in_us" | "fade_out_us") =>
	Number(s?.props[prop] ?? 0);

/** `s` with this fade-out, cut to what its fade-in leaves (the kind refuses fades longer than their segment). */
function endingIn(s: Segment, fadeOut: number): Segment {
	const fade_in_us = Math.min(fade(s, "fade_in_us"), s.duration_us);
	const fade_out_us = Math.min(fadeOut, s.duration_us - fade_in_us);
	return fade_in_us === fade(s, "fade_in_us") &&
		fade_out_us === fade(s, "fade_out_us")
		? s
		: { ...s, props: { ...s.props, fade_in_us, fade_out_us } };
}

/**
 * `music` (in time order) made to end at `end`. What plays past it is cut. Music that stops before it goes on to its
 * file's end and then begins again where the song was first let in, as often as it takes: each time with the level and
 * the speed of the last piece. The fade-in stays with the start and the fade-out with the end.
 */
function fitted(
	doc: VideoDocument,
	music: readonly Segment[],
	end: number,
	taken: Set<string>,
): readonly Segment[] {
	const slack = halfFrame(doc);
	const kept = music.filter((s) => s.at_us < end - slack);
	const tail = kept.at(-1);
	if (!tail)
		conflict(
			"frame",
			"the music starts after everything else ends; move it to the front first",
		);
	const fadeOut = fade(music.at(-1), "fade_out_us");
	const over = endOf(tail) - end;
	if (over >= -slack) {
		if (over <= slack && kept.length === music.length) return music;
		const last = over > slack ? endedAfter(tail, end - tail.at_us) : tail;
		return kept.with(-1, endingIn(last, fadeOut));
	}

	const file = lengthOf(doc.assets.find((a) => a.id === tail.asset_id));
	if (!tail.source || file === undefined)
		// a placeholder has no file to come to the end of
		return kept.with(-1, endingIn(endedAfter(tail, end - tail.at_us), fadeOut));

	const speed = averageSpeed(tail);
	// a speed curve ends with its piece, so only a plain speed goes on to the file's end
	const curved =
		(tail.keyframes?.speed ?? tail.source_clock?.speed ?? []).length > 0;
	const rest = curved ? 0 : Math.floor((file - tail.source.out_us) / speed);
	const whole =
		rest > 0
			? endedAfter(tail, Math.min(tail.duration_us + rest, end - tail.at_us))
			: tail;
	const from = (kept.find((s) => s.asset_id === tail.asset_id) ?? tail).source
		?.in_us as number;
	const turn = Math.max(1, Math.round((file - from) / speed));
	const left = end - slack - endOf(whole);
	if (left / turn > MAX_TURNS)
		badParam(
			"asset",
			`the sound lasts ${(turn / 1e6).toFixed(3)} s and would have to play ${Math.ceil(left / turn)} times to reach the end; give music`,
		);
	const pieces = [...kept.slice(0, -1), whole];
	const stem = (music[0] as Segment).id;
	for (let at = endOf(whole); at < end - slack; ) {
		const duration_us = Math.min(turn, end - at);
		const next = claimId(stem, taken);
		pieces.push({
			// a name too long to be numbered gives way to the plain one
			id: DOCUMENT_ID.test(next) ? next : claimId(BGM, taken),
			kind: tail.kind,
			asset_id: tail.asset_id,
			at_us: at,
			duration_us,
			source: {
				in_us: from,
				out_us:
					duration_us === turn
						? file
						: Math.min(file, from + Math.round(duration_us * speed)),
			},
			timing: tail.timing,
			props: { ...tail.props, fade_in_us: 0, fade_out_us: 0 },
			...(tail.disabled ? { disabled: true } : {}),
		});
		at += duration_us;
	}
	return pieces.map((s, i) =>
		i === pieces.length - 1
			? endingIn(s, fadeOut)
			: s === whole
				? endingIn(s, 0)
				: s,
	);
}

export class SetBgmCommand extends CommandHandler {
	readonly type = "frame.set_bgm";
	readonly description =
		"Lay 배경 음악 on the frame's BGM track under the whole video: from 0 to the end of everything else, the same file again when it is shorter (one segment per time, the last one cut on the end), at the frame's level under the voice (`audio.bgm.under_db`, else the mix profile's) and with no fade-out. It takes the place of the music that is there. Without asset and asset_id it fits the music that is there to that end again: pieces after the end go, music that stops before it goes on and repeats, and the level, the start and the fades a person set stay";
	readonly params = {
		frame: "Frame id, e.g. letterbox",
		...SOUND,
	};

	run(input: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const frame = frameParam(p, input);
		const sound = soundParam(input, p, ctx);
		p.done();
		const doc = sound?.doc ?? input;
		const { index, track } = soundTrack(doc, frame, "bgm");
		const old = [...track.segments].sort(byStart);
		const taken = reservedIds(doc);
		let music: readonly Segment[] = old;
		if (sound) {
			const length = lengthOf(sound.asset) as number;
			const under = bgmBelowVoiceDb(
				doc.template_snapshot?.mix ??
					audioMixProfile(styleOfDocument(doc)?.audio.mix_profile),
				frame,
			);
			music = [
				createSegment(ctx.kinds, {
					id: old[0]?.id ?? claimId(BGM, taken),
					kind: sound.asset.kind,
					asset_id: sound.asset.id,
					at_us: 0,
					duration_us: length,
					source: { in_us: 0, out_us: length },
					props: { volume: Math.round(10 ** (-under / 20) * 1e4) / 1e4 },
				}),
			];
			// the pieces that go give their names back
			for (const s of old.slice(1)) taken.delete(s.id);
		} else if (old.length === 0)
			notFound("asset", "there is no music to fit; give asset or asset_id");
		const end = contentEnd(doc, frame);
		const segments = end > 0 ? fitted(doc, music, end, taken) : music;
		if (segments === old) return input;
		const stays = new Set(segments.map((s) => s.id));
		const gone = new Set(old.filter((s) => !stays.has(s.id)).map((s) => s.id));
		return dropUnusedAssets(
			withoutSlotTargets(setTrack(doc, index, { ...track, segments }), gone),
			old.map((s) => s.asset_id),
		);
	}
}

export class SetCardSfxCommand extends CommandHandler {
	readonly type = "frame.set_card_sfx";
	readonly description =
		"Put the title card's sound on the frame's sfx track: the whole sound, bound to the first word of the line the card is on + the frame's `card_sfx` offset (letterbox: 0.6 s, when the card has popped out). It takes the place of the card's sound that is there; the other sound effects stay. Needs the placed title (frame.set_title)";
	readonly params = {
		frame: "Frame id, e.g. letterbox",
		...SOUND,
	};

	run(input: VideoDocument, p: Params, ctx: CommandContext): VideoDocument {
		const frame = frameParam(p, input);
		if (!frame.card) badParam("frame", `frame "${frame.id}" has no title card`);
		const sound =
			soundParam(input, p, ctx) ??
			badParam("asset", "asset or asset_id is required");
		p.done();
		const card = cardBinding(
			input,
			new Set(frame.tracks.filter((t) => t.role === "card").map((t) => t.id)),
		);
		if (!card)
			notFound(
				"frame",
				"the video has no title card yet; place the title first (frame.set_title)",
			);
		const { doc, asset } = sound;
		const { index, track } = soundTrack(doc, frame, "sfx");
		const old = track.segments.filter((s) => s.id.startsWith(CARD_SFX));
		const id = old[0]?.id ?? claimId(CARD_SFX, reservedIds(doc));
		const length = lengthOf(asset) as number;
		const placed = insertSegments(
			setTrack(doc, index, {
				...track,
				segments: track.segments.filter((s) => !old.includes(s)),
			}),
			index,
			[
				createSegment(ctx.kinds, {
					id,
					kind: asset.kind,
					asset_id: asset.id,
					at_us: 0,
					duration_us: length,
					source: { in_us: 0, out_us: length },
				}),
			],
		);
		const gone = new Set(old.slice(1).map((s) => s.id));
		const style = styleOfDocument(doc);
		return bindSfx(
			dropUnusedAssets(
				withoutSlotTargets(placed, gone),
				old.map((s) => s.asset_id),
			),
			ctx,
			frame,
			id,
			anchor(first(card.title)),
			wordClock(doc, style?.language ?? "ko", style?.voice.rate),
		);
	}
}

export function registerFrameSoundCommands(
	registry: CommandRegistry,
): CommandRegistry {
	return registry
		.register(new SetBgmCommand())
		.register(new SetCardSfxCommand());
}
