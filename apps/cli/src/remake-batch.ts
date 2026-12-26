// The one command batch of `reference remake` (one undo entry, label `레퍼런스 재현 초안`): the plan
// (@fishcut/core/remake) as core commands on the new project's document. Every new 조각 is `segment.insert` with a
// seeded asset (capcut-edit/add.ts), so `capcut write` makes CapCut 9.8.0 entries of them; looks and timing go through
// the same commands a person's edit sends (`segment.animate`, `text.set_style`, `segment.set_speed`,
// `segment.set_audio`). Pure over its inputs: the document is threaded through a local dry run so each insert sees the
// tracks and ids the one before made, and the daemon applies the whole list at once.
import { createHash } from "node:crypto";
import { floorToFrameGrid } from "@fishcut/core/capcut/frame-grid";
import {
	nextTrackRenderIndex,
	textSeed,
} from "@fishcut/core/capcut/new-entries";
import type { FontLookup } from "@fishcut/core/capcut/text";
import type { Locator, VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import type {
	PlannedBgm,
	PlannedCut,
	PlannedSfx,
	PlannedText,
	RemakePlan,
} from "@fishcut/core/remake";
import { addCommands } from "./capcut-edit/add.ts";
import { runner } from "./capcut-edit/engine.ts";
import { failure } from "./client.ts";

type Command = { type: string; params: { [k: string]: Json } };

/** A media file of the remake: where the draft names it, where the project keeps it, and what it is. */
export interface RemakeMedia {
	/** As the draft stores it (`##_draftpath_placeholder_<id>_##/Resources/fishcut-media/<name>`). */
	readonly draftPath: string;
	/** The file in the project (the daemon's import). */
	readonly locator: Locator;
	/** Absolute path of the project copy. */
	readonly file: string;
	readonly name: string;
	readonly duration_us: number;
	readonly width?: number;
	readonly height?: number;
	readonly has_audio?: boolean;
}

export interface CutMedia extends RemakeMedia {
	readonly kind: "video" | "image";
	/** True when a producer made the cut's clip; false for the placeholder card. */
	readonly filled: boolean;
	readonly producer: string | null;
	/** What the producer measured (CutClip `facts`). */
	readonly facts?: { readonly [key: string]: unknown };
}

export interface BatchInput {
	readonly doc: VideoDocument;
	readonly plan: RemakePlan;
	readonly canvas: {
		readonly width: number;
		readonly height: number;
		readonly fps: { readonly num: number; readonly den: number };
	};
	/** By cut index. */
	readonly cuts: ReadonlyMap<number, CutMedia>;
	readonly bgm: ReadonlyMap<PlannedBgm, RemakeMedia>;
	readonly sfx: ReadonlyMap<PlannedSfx, RemakeMedia>;
	readonly fonts?: FontLookup;
	readonly reference: string;
}

export interface BatchOutput {
	readonly commands: Command[];
	readonly doc: VideoDocument;
	readonly cutSegments: Map<number, string>;
	readonly textSegments: Map<string, string>;
	readonly bgmSegments: Map<PlannedBgm, string>;
	readonly sfxSegments: Map<PlannedSfx, { id: string; duration_us: number }>;
	/** What the inserts changed to fit the draft (addCommands: a time moved onto the frame grid), in batch order. */
	readonly warnings: string[];
}

const PROVIDER = "fishcut.remake";

function provenance(params: { [k: string]: Json }): Json {
	return {
		provider: PROVIDER,
		recipe_hash: createHash("sha256")
			.update(JSON.stringify(params))
			.digest("hex"),
		params,
	};
}

/** The insert of an addCommands plan, with the asset's project file and provenance put in. */
function patchInsert(
	commands: Command[],
	patch: { source?: Locator; provenance?: Json },
): Command[] {
	return commands.map((c) => {
		if (c.type !== "segment.insert") return c;
		const asset = c.params.asset as { [k: string]: Json };
		return {
			...c,
			params: {
				...c.params,
				asset: {
					...asset,
					...(patch.source ? { source: patch.source as unknown as Json } : {}),
					...(patch.provenance ? { provenance: patch.provenance } : {}),
				},
			},
		};
	});
}

/** Lanes that reuse a track when the 조각 fits after the last one on it. */
class Lanes {
	readonly #lanes: { id: string; end: number }[] = [];
	free(at: number): string | undefined {
		return this.#lanes.find((l) => l.end <= at)?.id;
	}
	put(id: string, end: number) {
		const l = this.#lanes.find((x) => x.id === id);
		if (l) l.end = end;
		else this.#lanes.push({ id, end });
	}
}

export function buildRemakeBatch(input: BatchInput): BatchOutput {
	let doc = input.doc;
	const commands: Command[] = [];
	const warnings: string[] = [];
	const push = (list: Command[]) => {
		if (list.length === 0) return;
		const r = runner.apply(doc, list as never, { actor: "ai" });
		if (!r.ok)
			throw failure(
				"bad_request",
				`reference remake: the editor refused a step (${list.map((c) => c.type).join(", ")}): ${r.errors.map((e) => `${e.path} ${e.code} ${e.message}`).join("; ")}`,
				{ details: r.errors },
			);
		doc = r.doc;
		commands.push(...list);
	};
	const trackOf = (segmentId: string) =>
		doc.tracks.find((t) => t.segments.some((s) => s.id === segmentId))?.id;
	const { canvas } = input;
	if (doc.canvas.width !== canvas.width || doc.canvas.height !== canvas.height)
		push([
			{
				type: "canvas.set",
				params: { width: canvas.width, height: canvas.height },
			},
		]);
	if (
		doc.canvas.fps.num !== canvas.fps.num ||
		doc.canvas.fps.den !== canvas.fps.den
	)
		push([
			{
				type: "canvas.set",
				params: { fps_num: canvas.fps.num, fps_den: canvas.fps.den },
			},
		]);

	// 컷: one picture 조각 per cut on one video track
	const cutSegments = new Map<number, string>();
	let cutTrack: string | undefined;
	for (const cut of input.plan.cuts) {
		const m = input.cuts.get(cut.index);
		if (!m)
			throw failure(
				"bad_request",
				`reference remake: no media for cut ${cut.index}`,
			);
		const add = addCommands(doc, {
			name: m.kind === "video" ? "insert" : "photo",
			seed:
				m.kind === "video"
					? {
							entry: "video",
							path: m.draftPath,
							name: m.name,
							width: m.width ?? canvas.width,
							height: m.height ?? canvas.height,
							duration_us: m.duration_us,
							has_audio: m.has_audio ?? false,
						}
					: {
							entry: "photo",
							path: m.draftPath,
							name: m.name,
							width: m.width ?? canvas.width,
							height: m.height ?? canvas.height,
							duration_us: m.duration_us,
							has_audio: false,
						},
			idSeed: `remake-cut|${input.reference}|${cut.index}`,
			atUs: cut.start_us,
			durationUs: cut.end_us - cut.start_us,
			...(m.kind === "video"
				? {
						source: {
							in_us: 0,
							out_us: Math.min(m.duration_us, cut.end_us - cut.start_us),
						},
						sourceLimitUs: m.duration_us,
					}
				: {}),
			track: cutTrack ?? "new",
		});
		warnings.push(...add.warnings);
		push(
			patchInsert(add.commands, {
				source: m.locator,
				provenance: provenance(cutParams(cut, m)),
			}),
		);
		cutSegments.set(cut.index, add.segmentId);
		cutTrack ??= trackOf(add.segmentId);
		// a clip with its own sound stays silent: the remake's sound is the BGM and the 효과음
		if (m.kind === "video" && m.has_audio === true)
			push([
				{
					type: "segment.set_audio",
					params: { segment_id: add.segmentId, props: { volume: 0 } },
				},
			]);
	}

	// text: one 조각 per caption group
	const textSegments = new Map<string, string>();
	const textLanes = new Lanes();
	for (const t of input.plan.texts) {
		const lane = textLanes.free(t.at_us);
		const add = addCommands(doc, {
			name: "text",
			// its place in CapCut's layer order, one per new 조각 as the draft batch gives it (draft-batch.ts): the remake
			// project is not a draft project, so the daemon's batch does not run on it
			seed: {
				...textSeed("text", t.text, { size: t.size, color: t.color }),
				track_render_index: nextTrackRenderIndex(doc),
			},
			idSeed: `remake-text|${input.reference}|${t.caption_id}`,
			atUs: t.at_us,
			durationUs: t.duration_us,
			track: lane ?? "new",
			// CapCut units: half canvas sizes, up positive (the core's y is down)
			at: { x: t.x, y: -t.y },
			...(input.fonts ? { fonts: input.fonts } : {}),
		});
		warnings.push(...add.warnings);
		push(add.commands);
		const sid = add.segmentId;
		textSegments.set(t.caption_id, sid);
		textLanes.put(trackOf(sid) as string, t.at_us + t.duration_us);
		push(textLook(sid, t));
	}

	// BGM
	const bgmSegments = new Map<PlannedBgm, string>();
	let bgmTrack: string | undefined;
	for (const b of input.plan.bgm) {
		const m = input.bgm.get(b);
		if (!m) continue;
		const add = addCommands(doc, {
			name: "music",
			seed: {
				entry: "audio",
				type: "music",
				path: m.draftPath,
				name: m.name,
				duration_us: m.duration_us,
			},
			idSeed: `remake-bgm|${input.reference}|${b.at_us}`,
			atUs: b.at_us,
			durationUs: b.source.out_us - b.source.in_us,
			source: {
				in_us: b.source.in_us,
				out_us: Math.min(b.source.out_us, m.duration_us),
			},
			track: bgmTrack ?? "new",
		});
		warnings.push(...add.warnings);
		push(
			patchInsert(add.commands, {
				source: m.locator,
				provenance: provenance({
					role: "bgm",
					title: b.title,
					artist: b.artist,
					status: b.status,
					source_url: b.source_url,
					confidence: b.confidence,
				}),
			}),
		);
		bgmTrack ??= trackOf(add.segmentId);
		bgmSegments.set(b, add.segmentId);
		if (b.speed !== 1)
			push([
				{
					type: "segment.set_speed",
					params: {
						segment_id: add.segmentId,
						speed: b.speed,
						keep_pitch: !b.pitch_follows,
					},
				},
			]);
		const seg = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === add.segmentId);
		const len = seg?.duration_us ?? 0;
		const fadeIn = Math.min(b.fade_in_us, Math.floor(len / 2));
		const fadeOut = Math.min(b.fade_out_us, Math.floor(len / 2));
		push([
			{
				type: "segment.set_audio",
				params: {
					segment_id: add.segmentId,
					props: {
						volume: b.volume,
						fade_in_us: fadeIn,
						fade_out_us: fadeOut,
					},
				},
			},
		]);
	}

	// 효과음
	const sfxSegments = new Map<
		PlannedSfx,
		{ id: string; duration_us: number }
	>();
	const sfxLanes = new Lanes();
	const end = input.plan.duration_us;
	for (const s of input.plan.sfx) {
		const m = input.sfx.get(s);
		if (!m || s.at_us >= end) continue;
		// whole frames, cut down: the length CapCut keeps when it saves the draft
		const length = floorToFrameGrid(
			Math.min(m.duration_us, s.max_duration_us, end - s.at_us),
			canvas.fps,
		);
		if (length <= 0) continue;
		const lane = sfxLanes.free(s.at_us);
		const add = addCommands(doc, {
			name: "sfx",
			seed: {
				entry: "audio",
				type: "sound",
				path: m.draftPath,
				name: s.name,
				duration_us: m.duration_us,
			},
			idSeed: `remake-sfx|${input.reference}|${s.event}`,
			atUs: s.at_us,
			durationUs: length,
			source: { in_us: 0, out_us: length },
			track: lane ?? "new",
		});
		warnings.push(...add.warnings);
		push(
			patchInsert(add.commands, {
				source: m.locator,
				provenance: provenance({
					role: "sfx",
					event: s.event,
					type: s.type,
					evidence: s.evidence,
					source: s.source,
					license: s.license,
					score: s.score,
				}),
			}),
		);
		sfxLanes.put(trackOf(add.segmentId) as string, s.at_us + length);
		sfxSegments.set(s, { id: add.segmentId, duration_us: length });
	}
	return {
		commands,
		doc,
		cutSegments,
		textSegments,
		bgmSegments,
		sfxSegments,
		warnings,
	};
}

function cutParams(cut: PlannedCut, m: CutMedia): { [k: string]: Json } {
	return {
		role: "cut",
		cut: cut.index,
		shot_id: cut.shot_id,
		method: cut.method,
		reason: cut.reason,
		filled: m.filled,
		producer: m.producer,
	};
}

/** Outline and animations of one text 조각. */
function textLook(segmentId: string, t: PlannedText): Command[] {
	const out: Command[] = [];
	if (t.stroke && t.stroke.width_px > 0)
		out.push({
			type: "text.set_style",
			params: {
				segment_id: segmentId,
				props: {
					stroke_color: t.stroke.color,
					stroke_width: Math.min(100, t.stroke.width_px),
				},
			},
		});
	for (const [slot, a] of [
		["in", t.animation_in],
		["out", t.animation_out],
	] as const)
		if (a)
			out.push({
				type: "segment.animate",
				params: {
					segment_id: segmentId,
					slot,
					preset: a.preset,
					duration_us: a.duration_us,
				},
			});
	return out;
}
