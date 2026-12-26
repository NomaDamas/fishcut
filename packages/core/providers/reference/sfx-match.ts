// 효과음 맞춤 (glossary): for every 효과음 event of a reference's 분석 기록, find the most similar sound in a fixed source
// order (docs/decisions.md 2026-11-18, #1429: the local kit, then CapCut's own sound-effect cache on this Mac, then
// Freesound/Openverse, then AI generation) and say what it lands on.
//
// How: the snippet of the reference's effects stem around the event is described (sfx-embed.ts: CLAP embedding plus a
// few plain numbers). Every candidate of a source is described the same way and scored against the snippet:
//   audio_sim     cosine of the two CLAP embeddings (is it the same kind of sound?)
//   type_fit      how much CLAP says the candidate is a sound of the event's type (pop, ding, ...): a softmax over the
//                 type sentences, so CLAP's narrow raw range does not matter
//   feature_sim   how close its length, brightness and high-frequency share are
// score = weighted sum (SFX_MATCH_RULES.weights). A source is enough when the best candidate's audio_sim reaches
// SFX_MATCH_RULES.good_enough; only events below it go on to the next source. The numbers were measured, not chosen
// by eye (docs/reference-analysis-design.md "효과음 맞춤"). Every source's answer is kept in the result, also for the
// sources that were not needed, so a person can see why a sound was picked.
//
// Pure over injected parts: the sources (sfx-sources.ts), the embedder (sfx-embed.ts) and the stem are arguments, so
// tests run it on synthetic numbers and the daemon wires the real ones.
import { mkdirSync } from "node:fs";
import { FFMPEG } from "../../ffmpeg/index.ts";
import type {
	ClipDescription,
	ClipRequest,
	Description,
	SfxEmbedder,
	SoundFeatures,
} from "../audio/embedding.ts";
import type { RunContext } from "../provider.ts";
import { runTool } from "../speech/audio.ts";
import type { AnalysisRecord, RecordSfx } from "./analysis-record.ts";
import { safeJoin } from "./safe-name.ts";

export const SFX_MATCH_SCHEMA = "fishcut.sfx-match";

/** The decided source order. */
export const SFX_SOURCE_ORDER = [
	"local-kit",
	"capcut-cache",
	"online",
	"ai",
] as const;
export type SfxSourceId = (typeof SFX_SOURCE_ORDER)[number];

export const SFX_MATCH_RULES = {
	/** score = audio * audio_sim + type * type_fit + features * feature_sim */
	weights: { audio: 0.7, type: 0.15, features: 0.15 },
	/**
	 * A source is enough when the best candidate's audio_sim reaches this. Measured 2026-11-18 on R2 (fishcut-dev #1429):
	 * 14 kit sounds mixed 17 dB under the reference's own effects stem retrieved themselves at a median audio_sim of
	 * 0.62, and 95% of the pairs that were not the same sound were below 0.40; 0.50 sits between the two.
	 */
	good_enough: 0.5,
	/** Runner-ups kept per source. */
	runner_ups: 3,
	/** The snippet around an event, seconds before the start, after the end, shortest and longest. */
	snippet: { before_s: 0.05, after_s: 0.05, min_s: 0.15, max_s: 1.6 },
	/** A candidate file longer than this is music or ambience, not a sound effect. */
	max_candidate_s: 12,
	/** Softmax sharpness of the type sentences (CLAP's own logit scale is about 100; 20 keeps near ties soft). */
	type_sharpness: 20,
	/** Sync anchor: the nearest cut, caption or beat counts when it is within this many µs of the sound. */
	anchor_window_us: 250_000,
} as const;

/** What CLAP is asked about each type (rea-video's sound types). */
export const SFX_TYPE_SENTENCES: Readonly<Record<string, string>> = {
	pop: "a short pop sound effect",
	ding: "a bright ding notification chime",
	click: "a mouse click sound",
	whoosh: "a fast whoosh swoosh transition sound",
	impact: "a heavy impact hit sound",
	hit: "a punch hit sound",
	typing: "keyboard typing sound",
};

/** One event the matching works on (a projection of the 분석 기록's RecordSfx). */
export interface SfxMatchEvent {
	/** Index in the 분석 기록's `sfx` list. */
	readonly index: number;
	readonly at_us: number;
	readonly duration_us: number;
	readonly type: string;
	readonly level_db: number | null;
	/** `heard`: found on the effects stem. `anchored`: rea-video placed it at an on-screen event, little to hear. */
	readonly evidence: "heard" | "anchored";
	/** What the 분석 기록 says it lands on, when it says. */
	readonly anchor: {
		readonly what: string | null;
		readonly type: string | null;
		readonly offset_us: number | null;
	};
}

export function eventsOfRecord(record: AnalysisRecord): SfxMatchEvent[] {
	return record.sfx.map((e: RecordSfx, index) => ({
		index,
		at_us: e.at_us,
		duration_us: e.duration_us,
		type: e.type,
		level_db: e.level_db,
		evidence: e.source === "deterministic_anchored" ? "anchored" : "heard",
		anchor: {
			what: e.anchor,
			type: e.anchor_type,
			offset_us: e.anchor_offset_us,
		},
	}));
}

/** A sound a source offers. `file` is what is described and scored; `resource` says where it really is. */
export interface SoundCandidate {
	/** Unique across sources. */
	readonly id: string;
	readonly source: SfxSourceId;
	readonly label: string;
	/** Absolute path of an audio file to describe (a preview for an online result). */
	readonly file: string;
	/** The license field: the sound's own words. */
	readonly license: string;
	/** Where the sound is for row 6: a path, a CapCut resource id, a search item, a generation prompt. */
	readonly resource: { readonly [key: string]: string | number | null };
	/** Only for events of these types (an online search is per type). */
	readonly for_types?: readonly string[];
	/** Only for these events (a generated sound is per event or per type). */
	readonly for_events?: readonly number[];
}

export interface SourceOffer {
	/** `ok`: asked and answered (maybe with no sound). `skipped`: not usable here, with the reason. `failed`: asked and failed. */
	readonly status: "ok" | "skipped" | "failed";
	readonly reason?: string;
	readonly candidates: readonly SoundCandidate[];
}

export interface SfxSource {
	readonly id: SfxSourceId;
	/** The sounds this source can offer for `events` (the ones no earlier source answered well enough). */
	offer(
		events: readonly SfxMatchEvent[],
		ctx: RunContext,
	): Promise<SourceOffer>;
	/**
	 * The chosen candidate as a whole file (an online result is a preview while it is scored). Nothing for a source
	 * whose `file` already is the sound.
	 */
	materialize?(
		candidate: SoundCandidate,
		dir: string,
		ctx: RunContext,
	): Promise<{
		readonly file: string;
		readonly record?: { readonly [key: string]: unknown };
	}>;
}

export interface Ranked {
	readonly id: string;
	readonly label: string;
	readonly score: number;
	readonly audio_sim: number;
	readonly type_fit: number;
	readonly feature_sim: number;
}

export interface SourceTrial {
	readonly source: SfxSourceId;
	/** `not_needed`: an earlier source was good enough. */
	readonly status: "ok" | "skipped" | "failed" | "not_needed";
	readonly reason?: string;
	/** Candidates that applied to this event and could be read. */
	readonly candidates: number;
	readonly best: Ranked | null;
	readonly runner_ups: readonly Ranked[];
}

export interface SyncAnchor {
	/** `caption`, `cut`, `beat`, `sticker`, `text`, `other`, or `none` when nothing is within the window. */
	readonly kind: string;
	readonly label: string | null;
	/** When the thing happens, µs on the reference; null for `none`. */
	readonly at_us: number | null;
	/** Sound start minus anchor time (µs); positive = the sound comes after it. */
	readonly offset_us: number | null;
	/** `analysis` (the 분석 기록 named it) or `nearest` (found here from the cuts, captions and beats). */
	readonly from: "analysis" | "nearest" | "none";
}

export interface ChosenSound {
	readonly source: SfxSourceId;
	readonly id: string;
	readonly label: string;
	/** The file to place: the candidate's own, or its full file after `materialize`. */
	readonly file: string;
	readonly license: string;
	readonly resource: { readonly [key: string]: string | number | null };
	readonly record?: { readonly [key: string]: unknown };
	readonly score: number;
	readonly audio_sim: number;
	readonly type_fit: number;
	readonly feature_sim: number;
	/** The best candidate of the first source was good enough, or nothing was and this is the best of all. */
	readonly good_enough: boolean;
	readonly runner_ups: readonly Ranked[];
}

export interface SfxMatch {
	readonly event: {
		readonly index: number;
		readonly at_us: number;
		readonly duration_us: number;
		readonly type: string;
		readonly level_db: number | null;
		readonly evidence: "heard" | "anchored";
	};
	readonly anchor: SyncAnchor;
	/** The snippet cut from the stem (a file to listen to). */
	readonly snippet: string | null;
	/** null when no source had a readable candidate. */
	readonly chosen: ChosenSound | null;
	readonly tried: readonly SourceTrial[];
}

export interface SfxMatchReport {
	readonly schema: typeof SFX_MATCH_SCHEMA;
	readonly model: string;
	readonly rules: typeof SFX_MATCH_RULES;
	readonly matches: readonly SfxMatch[];
	/** Events chosen from each source, in SFX_SOURCE_ORDER, and `none`. */
	readonly counts: { readonly [source: string]: number };
	/** Events whose chosen sound reached `good_enough`. */
	readonly good: number;
}

// ---- scoring --------------------------------------------------------------------------------------------------------

const dot = (a: readonly number[], b: readonly number[]): number => {
	let s = 0;
	const n = Math.min(a.length, b.length);
	for (let i = 0; i < n; i++) s += (a[i] ?? 0) * (b[i] ?? 0);
	return s;
};
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** How close two sounds are in length, brightness and high-frequency share, 0..1. */
export function featureSimilarity(a: SoundFeatures, b: SoundFeatures): number {
	const length =
		a.duration_s > 0 && b.duration_s > 0
			? 1 -
				Math.min(
					1,
					Math.abs(Math.log(b.duration_s / a.duration_s)) / Math.log(4),
				)
			: 0;
	const bright =
		a.centroid_hz > 0 && b.centroid_hz > 0
			? 1 - Math.min(1, Math.abs(Math.log2(b.centroid_hz / a.centroid_hz)) / 2)
			: 0;
	const high = 1 - Math.min(1, Math.abs(a.hf_ratio - b.hf_ratio) / 0.5);
	return (length + bright + high) / 3;
}

/** The share of the type sentences CLAP gives `type` for this sound (0..1; 0.5 when the type has no sentence). */
export function typeFit(
	embedding: readonly number[],
	type: string,
	sentences: ReadonlyMap<string, readonly number[]>,
): number {
	const own = SFX_TYPE_SENTENCES[type];
	if (own === undefined) return 0.5;
	const k = SFX_MATCH_RULES.type_sharpness;
	let total = 0;
	let mine = 0;
	for (const sentence of Object.values(SFX_TYPE_SENTENCES)) {
		const t = sentences.get(sentence);
		if (!t) continue;
		const e = Math.exp(k * dot(embedding, t));
		total += e;
		if (sentence === own) mine = e;
	}
	return total > 0 ? mine / total : 0.5;
}

/** Score one candidate against one event's snippet. Pure. */
export function scoreSound(
	clip: { embedding: readonly number[]; features: SoundFeatures },
	cand: { embedding: readonly number[]; features: SoundFeatures },
	type: string,
	sentences: ReadonlyMap<string, readonly number[]>,
): Omit<Ranked, "id" | "label"> {
	const w = SFX_MATCH_RULES.weights;
	const audio_sim = dot(clip.embedding, cand.embedding);
	const type_fit = typeFit(cand.embedding, type, sentences);
	const feature_sim = featureSimilarity(clip.features, cand.features);
	return {
		score: round(
			w.audio * clamp01(audio_sim) +
				w.type * type_fit +
				w.features * feature_sim,
		),
		audio_sim: round(audio_sim),
		type_fit: round(type_fit),
		feature_sim: round(feature_sim),
	};
}
const round = (v: number) => Math.round(v * 1000) / 1000;

// ---- sync anchor ------------------------------------------------------------------------------------------------------

const ANCHOR_KIND: Readonly<Record<string, string>> = {
	cut: "cut",
	subtitle_in: "caption",
	label_in: "text",
	huazi_in: "text",
	counter_in: "text",
	sticker_in: "sticker",
};

/**
 * What the sound lands on. The 분석 기록's own anchor wins (rea-video measured it, with the offset); without one the
 * nearest cut start, caption start or beat within `anchor_window_us` is taken, in that order of strength when two are
 * equally close. Pure.
 */
export function syncAnchor(
	e: SfxMatchEvent,
	record: Pick<AnalysisRecord, "shots" | "captions" | "music">,
): SyncAnchor {
	if (e.anchor.what !== null) {
		const kind = e.anchor.type
			? (ANCHOR_KIND[e.anchor.type] ?? "other")
			: /\bsticker\b|\bGIF\b/.test(e.anchor.what)
				? "sticker"
				: /\btext\b|\blabel\b|\bsubtitle\b/.test(e.anchor.what)
					? "text"
					: "other";
		const offset = e.anchor.offset_us ?? 0;
		return {
			kind,
			label: e.anchor.what,
			at_us: e.at_us - offset,
			offset_us: offset,
			from: "analysis",
		};
	}
	const near: { kind: string; label: string; at: number; rank: number }[] = [];
	for (const s of record.shots)
		near.push({
			kind: "cut",
			label: `cut into shot ${s.index}`,
			at: s.start_us,
			rank: 0,
		});
	for (const c of record.captions)
		near.push({
			kind: "caption",
			label: `caption "${c.text}"`,
			at: c.start_us,
			rank: 1,
		});
	for (const b of record.music?.beats_us ?? [])
		near.push({ kind: "beat", label: "beat", at: b, rank: 2 });
	let best: (typeof near)[number] | undefined;
	let bestD = Number.POSITIVE_INFINITY;
	for (const n of near) {
		const d = Math.abs(n.at - e.at_us);
		if (d > SFX_MATCH_RULES.anchor_window_us) continue;
		if (
			d < bestD - 1000 ||
			(Math.abs(d - bestD) <= 1000 && best && n.rank < best.rank)
		) {
			best = n;
			bestD = d;
		}
	}
	return best
		? {
				kind: best.kind,
				label: best.label,
				at_us: best.at,
				offset_us: e.at_us - best.at,
				from: "nearest",
			}
		: { kind: "none", label: null, at_us: null, offset_us: null, from: "none" };
}

// ---- the staged search ------------------------------------------------------------------------------------------------

export interface MatchInput {
	readonly events: readonly SfxMatchEvent[];
	/** The 분석 기록 (for the sync anchors). */
	readonly record: Pick<AnalysisRecord, "shots" | "captions" | "music">;
	/** The audio the snippets are cut from: the reference's separated effects stem. */
	readonly stem: string;
	/** Where the snippets are written (kept for the person to listen to). */
	readonly snippetDir: string;
	readonly sources: readonly SfxSource[];
	readonly embedder: SfxEmbedder;
	readonly ctx: RunContext;
	/** Where chosen online or generated sounds are written whole. */
	readonly assetDir: string;
}

function snippetWindow(e: SfxMatchEvent): { start_s: number; end_s: number } {
	const r = SFX_MATCH_RULES.snippet;
	const dur = Math.min(Math.max(e.duration_us / 1e6, r.min_s), r.max_s);
	const start = Math.max(e.at_us / 1e6 - r.before_s, 0);
	return { start_s: start, end_s: e.at_us / 1e6 + dur + r.after_s };
}

async function cutSnippet(
	stem: string,
	e: SfxMatchEvent,
	out: string,
): Promise<void> {
	const w = snippetWindow(e);
	await runTool([
		FFMPEG,
		"-nostdin",
		"-v",
		"error",
		"-y",
		"-ss",
		w.start_s.toFixed(3),
		"-t",
		(w.end_s - w.start_s).toFixed(3),
		"-i",
		stem,
		"-vn",
		"-ac",
		"1",
		"-ar",
		"48000",
		out,
	]);
}

const usable = (
	c: ClipDescription,
): c is ClipDescription & { embedding: number[]; features: SoundFeatures } =>
	c.error === null && c.embedding !== null && c.features !== null;

function applies(c: SoundCandidate, e: SfxMatchEvent): boolean {
	return (
		(c.for_types === undefined || c.for_types.includes(e.type)) &&
		(c.for_events === undefined || c.for_events.includes(e.index))
	);
}

/** Find the most similar sound for every event, source by source. */
export async function matchSfx(input: MatchInput): Promise<SfxMatchReport> {
	const { events, ctx } = input;
	mkdirSync(input.snippetDir, { recursive: true });
	const snippetFile = (e: SfxMatchEvent) =>
		safeJoin(
			input.snippetDir,
			`event_${String(Math.trunc(Number(e.index)) || 0).padStart(3, "0")}.wav`,
		);
	const cutOk = new Set<number>();
	for (const e of events) {
		try {
			await cutSnippet(input.stem, e, snippetFile(e));
			cutOk.add(e.index);
		} catch (error) {
			ctx.notice?.(
				`snippet of event ${e.index} not cut: ${(error as Error).message}`,
			);
		}
	}
	const sentences = [
		...new Set(
			events
				.map((e) => SFX_TYPE_SENTENCES[e.type])
				.filter((s): s is string => s !== undefined),
		),
		...Object.values(SFX_TYPE_SENTENCES),
	];
	const own = await input.embedder.embed(
		events
			.filter((e) => cutOk.has(e.index))
			.map(
				(e): ClipRequest => ({ id: `event_${e.index}`, path: snippetFile(e) }),
			),
		[...new Set(sentences)],
		ctx,
	);
	const clipOf = new Map(own.clips.map((c) => [c.id, c]));
	const model = own.model;

	interface State {
		trials: SourceTrial[];
		chosen: {
			cand: SoundCandidate;
			ranked: Ranked;
			good: boolean;
			source: SfxSourceId;
		} | null;
		settled: boolean;
	}
	const state = new Map<number, State>(
		events.map((e) => [e.index, { trials: [], chosen: null, settled: false }]),
	);
	const sourceOf = new Map<string, SfxSource>();
	const byId = new Map<string, SoundCandidate>();
	const notNeeded = (source: SfxSourceId): SourceTrial => ({
		source,
		status: "not_needed",
		candidates: 0,
		best: null,
		runner_ups: [],
	});

	for (const source of input.sources) {
		sourceOf.set(source.id, source);
		const pending = events.filter((e) => !state.get(e.index)?.settled);
		if (pending.length === 0) {
			for (const e of events)
				state.get(e.index)?.trials.push(notNeeded(source.id));
			continue;
		}
		let offer: SourceOffer;
		try {
			offer = await source.offer(pending, ctx);
		} catch (error) {
			if (ctx.signal?.aborted) throw error;
			offer = {
				status: "failed",
				reason: error instanceof Error ? error.message : String(error),
				candidates: [],
			};
		}
		const described = new Map<string, ClipDescription>();
		if (offer.candidates.length > 0) {
			const got: Description = await input.embedder.embed(
				offer.candidates.map((c): ClipRequest => ({ id: c.id, path: c.file })),
				[],
				ctx,
			);
			for (const c of got.clips) described.set(c.id, c);
		}
		for (const e of events) {
			const st = state.get(e.index) as State;
			if (st.settled || !pending.includes(e)) {
				st.trials.push(notNeeded(source.id));
				continue;
			}
			const clip = clipOf.get(`event_${e.index}`);
			const ranked: { r: Ranked; cand: SoundCandidate }[] = [];
			if (clip && usable(clip))
				for (const cand of offer.candidates) {
					if (!applies(cand, e)) continue;
					const d = described.get(cand.id);
					if (!d || !usable(d)) continue;
					if ((d.total_s ?? 0) > SFX_MATCH_RULES.max_candidate_s) continue;
					const s = scoreSound(clip, d, e.type, own.texts);
					ranked.push({ r: { id: cand.id, label: cand.label, ...s }, cand });
					byId.set(cand.id, cand);
				}
			ranked.sort((a, b) => b.r.score - a.r.score);
			const best = ranked[0];
			st.trials.push({
				source: source.id,
				status: offer.status,
				...(offer.reason ? { reason: offer.reason } : {}),
				candidates: ranked.length,
				best: best?.r ?? null,
				runner_ups: ranked
					.slice(1, 1 + SFX_MATCH_RULES.runner_ups)
					.map((x) => x.r),
			});
			if (!best) continue;
			const good = best.r.audio_sim >= SFX_MATCH_RULES.good_enough;
			if (good || !st.chosen || best.r.score > st.chosen.ranked.score) {
				st.chosen = {
					cand: best.cand,
					ranked: best.r,
					good,
					source: source.id,
				};
				if (good) st.settled = true;
			}
		}
	}

	const materialized = new Map<
		string,
		{ file: string; record?: { [key: string]: unknown } }
	>();
	const matches: SfxMatch[] = [];
	for (const e of events) {
		const st = state.get(e.index) as State;
		let chosen: ChosenSound | null = null;
		if (st.chosen) {
			const { cand, ranked, good } = st.chosen;
			let made = materialized.get(cand.id);
			const src = sourceOf.get(cand.source);
			if (!made && src?.materialize) {
				try {
					made = await src.materialize(cand, input.assetDir, ctx);
				} catch (error) {
					if (ctx.signal?.aborted) throw error;
					ctx.notice?.(
						`could not fetch ${cand.id}: ${(error as Error).message}`,
					);
				}
				if (made) materialized.set(cand.id, made);
			}
			const trial = st.trials.find((t) => t.source === cand.source);
			chosen = {
				source: cand.source,
				id: cand.id,
				label: cand.label,
				file: made?.file ?? cand.file,
				license: cand.license,
				resource: cand.resource,
				...(made?.record ? { record: made.record } : {}),
				score: ranked.score,
				audio_sim: ranked.audio_sim,
				type_fit: ranked.type_fit,
				feature_sim: ranked.feature_sim,
				good_enough: good,
				runner_ups: trial?.runner_ups ?? [],
			};
		}
		matches.push({
			event: {
				index: e.index,
				at_us: e.at_us,
				duration_us: e.duration_us,
				type: e.type,
				level_db: e.level_db,
				evidence: e.evidence,
			},
			anchor: syncAnchor(e, input.record),
			snippet: cutOk.has(e.index) ? snippetFile(e) : null,
			chosen,
			tried: st.trials,
		});
	}
	const counts: Record<string, number> = { none: 0 };
	for (const s of SFX_SOURCE_ORDER) counts[s] = 0;
	for (const m of matches) {
		const source = m.chosen?.source ?? "none";
		counts[source] = (counts[source] ?? 0) + 1;
	}
	return {
		schema: SFX_MATCH_SCHEMA,
		model,
		rules: SFX_MATCH_RULES,
		matches,
		counts,
		good: matches.filter((m) => m.chosen?.good_enough).length,
	};
}
