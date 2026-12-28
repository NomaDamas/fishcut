import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import {
	decideMethod,
	groupCaptions,
	needsEvidence,
	REMAKE_RULES,
} from "@fishcut/core/remake";
import type { AcCheck, AcResult } from "../capcut-proof/types.ts";
import { REMAKE_CANVAS } from "../remake.ts";
import type { AnalysisRecord } from "./analysis.ts";
import { type AudioIo, decodeFile, placementStem, RATE } from "./audio.ts";
import type { BuiltRemake, RemakeSettings } from "./context.ts";
import { type DraftFacts, readDraftFacts, showDraft } from "./draft-facts.ts";
import {
	type CaptionIn,
	type CutIn,
	inventoryCuts,
	laggedCorrelation,
	lowBandCorrelation,
	matchTimes,
	scoreText,
	textCoverage,
} from "./metrics.ts";
import { clipChanges, previzClipVerdict } from "./previz-clip.ts";
import { readPins, sha256File } from "./refs.ts";
import { buildRemake } from "./remake.ts";
import { readThresholds, type Thresholds } from "./thresholds.ts";

// The per-item checks of the remake Proof. Each runs over every reference of the run and passes only when all pass.
// Measurement functions (`measure*`) take a draft's facts and give numbers plus a verdict, so calibration runs a broken
// draft through the very same path.

const FRAME_US = 33_333;

export function thresholdsOf(s: RemakeSettings): Thresholds | undefined {
	return s.thresholds ?? readThresholds(s.thresholdsFile);
}

const missingThresholds = (s: RemakeSettings): AcResult => ({
	pass: false,
	summary: `${s.thresholdsFile} is missing; run run.sh --calibrate first`,
});

const tag = (s: RemakeSettings) => (s.stub ? "remake=stub" : "remake=command");

const builds = new WeakMap<
	RemakeSettings,
	Map<string, Promise<BuiltRemake | { problem: string }>>
>();
/** One build per reference and run: every item reads the same draft. */
export function built(
	s: RemakeSettings,
	id: string,
): Promise<BuiltRemake | { problem: string }> {
	let m = builds.get(s);
	if (!m) {
		m = new Map();
		builds.set(s, m);
	}
	let p = m.get(id);
	if (!p) {
		const ref = s.refs.find((r) => r.id === id);
		p = ref
			? s.build
				? s.build(ref)
				: buildRemake(s, ref)
			: Promise.resolve({ problem: `unknown reference ${id}` });
		m.set(id, p);
	}
	return p;
}

let importSeq = 0;
export function factsOf(
	s: RemakeSettings,
	b: { dir: string },
	draft: string,
): Promise<DraftFacts> {
	importSeq += 1;
	return readDraftFacts(
		draft,
		join(b.dir, `import-${importSeq}`),
		s.run,
		s.root,
		s.env,
	);
}

/** Runs `one` per reference; the line joins the references, the item passes when every reference passes. */
async function perReference(
	s: RemakeSettings,
	one: (b: BuiltRemake) => Promise<{
		pass: boolean;
		line: string;
		detail?: unknown;
		info?: string[];
	}>,
): Promise<AcResult> {
	if (s.refs.length === 0)
		return { pass: false, summary: "no reference to check" };
	const parts: string[] = [];
	const detail: Record<string, unknown> = {};
	const info: string[] = [];
	let pass = true;
	for (const ref of s.refs) {
		const b = await built(s, ref.id);
		if ("problem" in b) {
			pass = false;
			parts.push(`${ref.id} ${b.problem}`);
			continue;
		}
		const r = await one(b);
		pass = pass && r.pass;
		parts.push(`${ref.id} ${r.line}`);
		detail[ref.id] = r.detail;
		info.push(...(r.info ?? []));
	}
	return {
		pass,
		summary: `${tag(s)} ${parts.join("; ")}`,
		detail: { per_reference: detail, info },
	};
}

// ---- AC-1 structure --------------------------------------------------------------------------------------------

export const ac1 =
	(s: RemakeSettings): AcCheck =>
	() =>
		perReference(s, async (b) => {
			const problems: string[] = [];
			if (!basename(b.draft).startsWith("fishcut-test-remake-"))
				problems.push(
					`draft folder ${basename(b.draft)} is not named fishcut-test-remake-*`,
				);
			const facts = await factsOf(s, b, b.draft);
			// the import (done by factsOf) is the project; write it back as a new draft and read both with `capcut show`
			const roundTrip = join(
				b.dir,
				`fishcut-test-remake-${b.ref.id.toLowerCase()}-roundtrip`,
			);
			const w = await s.run(
				[
					join(s.root, "fishcut"),
					"capcut",
					"write",
					facts.project,
					"--out",
					roundTrip,
					"--json",
				],
				{ cwd: s.root, env: s.env, timeoutMs: 300_000 },
			);
			let again: string[] = [];
			if (w.code !== 0)
				problems.push(
					`capcut write of the import failed: ${(w.stderr || w.stdout).replace(/\s+/g, " ").slice(0, 200)}`,
				);
			else
				again = (await showDraft(roundTrip, s.run, s.root, s.env)).tracks.map(
					(t) => `${t.type}:${t.segments.length}`,
				);
			if (w.code === 0 && again.join(",") !== facts.tracks.join(","))
				problems.push(
					`re-import differs: ${facts.tracks.join(",")} -> ${again.join(",")}`,
				);
			if (facts.texts.length === 0) problems.push("no text 조각");
			if (facts.baked_text > 0)
				problems.push(
					`${facts.baked_text} text-looking 조각 are not text (baked pictures)`,
				);
			const evidence = process.env.FISHCUT_REMAKE_APP_EVIDENCE;
			const info = `INFO AC-1 app-open: needs screenshot evidence${evidence ? (existsSync(evidence) ? ` (evidence file ${evidence} present)` : ` (evidence file ${evidence} not found)`) : " (set FISHCUT_REMAKE_APP_EVIDENCE to the screenshot or checklist path)"}`;
			return {
				pass: problems.length === 0,
				line:
					problems.length === 0
						? `tracks=${facts.tracks.length} (${facts.tracks.join(",")}) segments=${facts.segments} reimport=same text=${facts.texts.length} baked=0`
						: problems.join("; "),
				detail: { facts: { ...facts, texts: facts.texts.length }, again },
				info: [info],
			};
		});

// ---- AC-2 audio -----------------------------------------------------------------------------------------------

export interface SfxMeasure {
	readonly events: number;
	readonly placed: number;
	readonly missing: number;
	readonly extra: number;
	readonly max_error_ms: number;
	readonly fields_missing: number;
	readonly pass: boolean;
}

export function measureSfx(
	facts: DraftFacts,
	b: BuiltRemake,
	t: Thresholds,
): SfxMeasure {
	const events = b.analysis.record.sfx.map((e: { at_us: number }) => e.at_us);
	const placed = facts.audio.filter((a) => a.role === "sfx");
	const m = matchTimes(
		events,
		placed.map((p) => p.at_us),
		t.sfx_tol_ms * 1000,
	);
	let fieldsMissing = 0;
	for (const mt of m.matches) {
		const seg = placed[mt.placed];
		const row =
			b.summary.sfx.find((x) => x.file === seg?.name) ??
			b.summary.sfx.find((x) => Math.abs(x.at_us - (seg?.at_us ?? -1)) <= 1000);
		if (!row?.source || !row.license || row.score === undefined)
			fieldsMissing++;
	}
	return {
		events: events.length,
		placed: placed.length,
		missing: m.missing.length,
		extra: m.extra.length,
		max_error_ms: Math.round(m.maxErrorUs / 100) / 10,
		fields_missing: fieldsMissing,
		pass: events.length > 0 && m.missing.length === 0 && fieldsMissing === 0,
	};
}

export interface BgmMeasure {
	readonly corr: number;
	readonly lag_ms: number;
	readonly pass: boolean;
}

export function audioIo(s: RemakeSettings): AudioIo {
	return { run: s.run, env: s.env, cwd: s.root };
}

/** Reference 배경음 stem samples (cached per path): the 4 kHz mono decode of the bundle's music stem. */
const stemCache = new Map<string, Float32Array>();
export async function referenceStem(
	s: RemakeSettings,
	b: BuiltRemake,
	seconds: number,
): Promise<Float32Array> {
	const file = join(b.analysis.bundle ?? "", "stems", "music.wav");
	if (!existsSync(file))
		throw new Error(
			`no reference background stem: ${file} (rea-video stems/music.wav)`,
		);
	const key = `${file}@${seconds}`;
	let v = stemCache.get(key);
	if (!v) {
		v = await decodeFile(
			audioIo(s),
			file,
			join(b.dir, "work", `ref-music-${seconds}.f32`),
			seconds,
		);
		stemCache.set(key, v);
	}
	return v;
}

export async function measureBgm(
	s: RemakeSettings,
	b: BuiltRemake,
	facts: DraftFacts,
	t: Thresholds,
	label: string,
): Promise<BgmMeasure & { samples?: undefined }> {
	const seconds = Math.ceil(b.analysis.record.source.duration_us / 1e6);
	const ref = await referenceStem(s, b, seconds);
	const stem = await placementStem(
		audioIo(s),
		facts.audio.filter((a) => a.role === "bgm"),
		join(b.dir, "work", `bgm-${label}.f32`),
		seconds,
	);
	const lag = laggedCorrelation(
		ref,
		stem,
		Math.round((t.bgm_search_ms / 1000) * RATE),
	);
	const lagMs = Math.round((lag.lag / RATE) * 1000);
	const corr = Math.round(lag.corr * 10000) / 10000;
	return {
		corr,
		lag_ms: lagMs,
		pass: corr >= t.bgm_corr_min && Math.abs(lagMs) <= t.bgm_lag_ms_max,
	};
}

/** Renders the draft through the daemon (one at a time: the heavy lock) and returns the movie path or the reason. */
export async function renderDraft(
	s: RemakeSettings,
	draft: string,
	out: string,
): Promise<{ ok: true; path: string } | { ok: false; why: string }> {
	if (existsSync(out)) return { ok: true, path: out };
	const r = await s.run(
		[
			...s.heavy,
			join(s.root, "fishcut"),
			"capcut",
			"render",
			draft,
			"--out",
			out,
			"--json",
		],
		{ cwd: s.root, env: s.env, timeoutMs: 30 * 60_000 },
	);
	if (r.code !== 0 || !existsSync(out))
		return {
			ok: false,
			why: `capcut render failed: ${(r.stderr || r.stdout).replace(/\s+/g, " ").slice(0, 300)}`,
		};
	return { ok: true, path: out };
}

export interface RenderCorr {
	/** The whole sound against the placement (waveforms at RATE). */
	readonly corr: number;
	/** The low band outside the sound effects, which scores the BGM; undefined when the draft has no BGM 조각. */
	readonly bgm_band: number | undefined;
}

/** Low-band window of the BGM score: samples pooled by 16 (RATE 4000 -> 250 Hz rate, kept below 125 Hz). */
const BAND_POOL = 16;

/**
 * A rendered movie's sound against the placement of every audio 조각 of `facts` (each cut from its source range, at its
 * speed, volume and fades: placementStem). `corr` is the whole sound; `bgm_band` is the low band with the sound
 * effects' spans (plus 100 ms) silenced, so a wrong BGM cannot hide behind loud effects. `label` names the scratch files.
 */
export async function renderedCorr(
	s: RemakeSettings,
	b: BuiltRemake,
	movie: string,
	facts: DraftFacts,
	t: Thresholds,
	label: string,
): Promise<RenderCorr> {
	const seconds = Math.ceil(b.analysis.record.source.duration_us / 1e6);
	const heard = await decodeFile(
		audioIo(s),
		movie,
		join(b.dir, "work", `render-audio${label}.f32`),
		seconds,
	);
	const plan = await placementStem(
		audioIo(s),
		facts.audio,
		join(b.dir, "work", `plan-all${label}.f32`),
		seconds,
	);
	const c = laggedCorrelation(
		heard,
		plan,
		Math.round((t.bgm_search_ms / 1000) * RATE),
	);
	const hasBgm = facts.audio.some((x) => x.role === "bgm");
	const band = hasBgm
		? lowBandCorrelation(heard, plan, {
				rate: RATE,
				k: BAND_POOL,
				skip: facts.audio
					.filter((x) => x.role !== "bgm")
					.map(
						(x) =>
							[
								x.at_us / 1e6 - 0.1,
								(x.at_us + x.duration_us) / 1e6 + 0.1,
							] as const,
					),
				maxLagMs: t.bgm_search_ms,
			})
		: undefined;
	return {
		corr: Math.round(c.corr * 10000) / 10000,
		bgm_band: band === undefined ? undefined : Math.round(band * 10000) / 10000,
	};
}

/** The placed original-song audio must match its sha256 pin (fixtures/bgm-pins.json); a stub draft has no original song. */
export function pinProblem(
	s: RemakeSettings,
	b: BuiltRemake,
): string | undefined {
	if (s.stub) return undefined;
	const pins = readPins(s.root);
	const placed = b.summary.bgm.map(
		(x) => x.sha256 ?? (existsSync(x.file) ? sha256File(x.file) : undefined),
	);
	const first = placed.find((x) => x);
	if (!first) return "BGM audio has no sha256 to pin";
	const want = pins[b.ref.id]?.sha256;
	if (!want)
		return `BGM audio of ${b.ref.id} is not pinned (add {"sha256": "${first}", "ext": ...} for ${b.ref.id} to scripts/remake-proof/fixtures/bgm-pins.json and keep the file in <refs>/bgm/)`;
	return placed.every((x) => x === want)
		? undefined
		: `BGM audio sha256 ${first} differs from the pin ${want}`;
}

export const ac2 =
	(s: RemakeSettings): AcCheck =>
	async () => {
		const t = thresholdsOf(s);
		if (!t) return missingThresholds(s);
		return perReference(s, async (b) => {
			const facts = await factsOf(s, b, b.draft);
			const sfx = measureSfx(facts, b, t);
			const bgm = await measureBgm(s, b, facts, t, "draft");
			// the original-song audio: its status (a cover stays unconfirmed) and its sha256 pin
			const status = b.summary.bgm.find((x) => x.status)?.status ?? "confirmed";
			const unconfirmed = status !== "confirmed";
			const pin = pinProblem(s, b);
			const info: string[] = [];
			if (unconfirmed)
				info.push(
					`INFO AC-2 BGM ${b.ref.id} status=${status}: corr=${bgm.corr} lag_ms=${bgm.lag_ms} is reported but not counted as a pass; the original song is not confirmed (separate item)`,
				);
			// render: the daemon draws the draft, and its sound is compared with the placement of every audio 조각
			// dev only: REMAKE_SKIP_RENDER=1 leaves the render out and says so in the line (the final Proof renders)
			const skipRender = s.env.REMAKE_SKIP_RENDER === "1";
			const rendered = skipRender
				? ({ ok: false, why: "skipped" } as const)
				: await renderDraft(s, b.draft, join(b.dir, "work", "render.mp4"));
			let renderCorr: number | undefined;
			let renderBand: number | undefined;
			let renderNote = "";
			if (rendered.ok) {
				const r = await renderedCorr(s, b, rendered.path, facts, t, "");
				renderCorr = r.corr;
				renderBand = r.bgm_band;
			} else renderNote = rendered.why;
			const problems: string[] = [];
			if (pin) problems.push(pin);
			if (!bgm.pass && !unconfirmed)
				problems.push(
					`BGM corr=${bgm.corr} lag=${bgm.lag_ms}ms (need >=${t.bgm_corr_min}, |lag|<=${t.bgm_lag_ms_max}ms)`,
				);
			if (!sfx.pass)
				problems.push(
					`SFX missing=${sfx.missing}/${sfx.events} fields_missing=${sfx.fields_missing}`,
				);
			if (!rendered.ok && !skipRender) problems.push(renderNote);
			else if (rendered.ok) {
				if ((renderCorr ?? 0) < t.render_corr_min)
					problems.push(
						`render vs plan corr=${renderCorr} (need >=${t.render_corr_min})`,
					);
				if (renderBand !== undefined && renderBand < t.render_bgm_band_min)
					problems.push(
						`render vs plan BGM band corr=${renderBand} (need >=${t.render_bgm_band_min})`,
					);
			}
			return {
				pass: problems.length === 0,
				line: `${problems.length === 0 ? "" : `${problems.join("; ")} | `}bgm_status=${status} bgm_corr=${bgm.corr} bgm_lag_ms=${bgm.lag_ms} sfx=${sfx.events - sfx.missing}/${sfx.events} sfx_max_err_ms=${sfx.max_error_ms} sfx_extra=${sfx.extra} sfx_fields_missing=${sfx.fields_missing} render_vs_plan_corr=${skipRender ? "skipped(REMAKE_SKIP_RENDER)" : (renderCorr ?? "n/a")} render_bgm_band_corr=${skipRender ? "skipped" : (renderBand ?? "n/a")}`,
				detail: {
					sfx,
					bgm,
					bgm_status: status,
					render_corr: renderCorr,
					render_bgm_band_corr: renderBand,
					thresholds: t,
				},
				info,
			};
		});
	};

// ---- AC-3 text --------------------------------------------------------------------------------------------------

/**
 * The texts the reference shows: the analysis's OCR readings joined block by block and noise dropped by the remake's
 * own rule (`groupCaptions`, REMAKE_RULES.text, #1488). Each must have its text 조각; `textCoverage` checks that no
 * reading is lost on the way.
 */
export function captionsOf(b: BuiltRemake): CaptionIn[] {
	return groupCaptions(
		b.analysis.record.captions,
		REMAKE_RULES.text,
		REMAKE_CANVAS,
	).groups.map((c: AnalysisRecord["captions"][number]) => ({
		start_us: c.start_us,
		end_us: c.end_us,
		text: c.text,
		centre: c.bbox
			? { x: c.bbox.x + c.bbox.w / 2, y: c.bbox.y + c.bbox.h / 2 }
			: null,
		fill: c.style.fill,
		stroke: c.style.stroke,
		// `cut` is no animation: the text appears at once (analysis-record.ts CaptionAnimationKind)
		anim_in: c.anim_in && c.anim_in.kind !== "cut" ? c.anim_in.kind : null,
	}));
}

export function measureText(facts: DraftFacts, b: BuiltRemake, t: Thresholds) {
	const caps = captionsOf(b);
	const score = scoreText(caps, facts.texts, {
		frame_us: FRAME_US,
		frames: t.text_frames,
		position: t.text_position,
		colour: t.text_colour,
	});
	const coverage = textCoverage(
		b.analysis.record.captions.map((c) => c.id),
		b.summary.texts ?? [],
		b.summary.skipped ?? [],
	);
	const covered =
		coverage.unaccounted.length === 0 && coverage.twice.length === 0;
	const core =
		covered &&
		caps.length > 0 &&
		score.matched === caps.length &&
		score.time_ok === caps.length &&
		score.position_ok === score.position_checked &&
		score.colour_ok === score.colour_checked &&
		score.stroke_ok === score.stroke_checked;
	const anim = score.anim_ok === score.anim_checked;
	return { score, coverage, covered, core, anim, pass: core && anim };
}

export const ac3 =
	(s: RemakeSettings): AcCheck =>
	async () => {
		const t = thresholdsOf(s);
		if (!t) return missingThresholds(s);
		return perReference(s, async (b) => {
			const facts = await factsOf(s, b, b.draft);
			const m = measureText(facts, b, t);
			const sc = m.score;
			const cv = m.coverage;
			const numbers = `readings=${cv.readings} in_texts=${cv.in_texts} dropped=${cv.dropped} unaccounted=${cv.unaccounted.length} twice=${cv.twice.length} captions=${sc.captions} text_segments=${sc.texts} matched=${sc.matched} time_ok=${sc.time_ok} max_dstart_us=${sc.max_dstart_us} max_dend_us=${sc.max_dend_us} position_ok=${sc.position_ok}/${sc.position_checked} max_pos_err=${sc.max_position_err.toFixed(4)} colour_ok=${sc.colour_ok}/${sc.colour_checked} stroke_ok=${sc.stroke_ok}/${sc.stroke_checked} anim_in_set=${sc.anim_ok}/${sc.anim_checked}`;
			const why = [
				!m.covered
					? `OCR readings neither in a text 조각 nor dropped with a reason (${[...cv.unaccounted, ...cv.twice].slice(0, 8).join(",")})`
					: "",
				m.covered && !m.core ? "text 조각 do not match the captions" : "",
				!m.anim
					? `in-animation set on ${sc.anim_ok} of ${sc.anim_checked} captions that have one`
					: "",
			]
				.filter(Boolean)
				.join(", ");
			return {
				pass: m.pass,
				line: m.pass ? numbers : `${why} | ${numbers}`,
				detail: {
					score: sc,
					coverage: cv,
					core: m.core,
					anim: m.anim,
				},
			};
		});
	};

// ---- AC-4 clips -------------------------------------------------------------------------------------------------

export const ac4 =
	(s: RemakeSettings): AcCheck =>
	async () =>
		perReference(s, async (b) => {
			const shots = b.analysis.record.shots;
			// a cut the remake left as a 자리 클립 (`filled: false`) is a placeholder whatever its method says
			// the method is judged by the remake's own rule on the same analysis (the default by the kind `readCut` reads),
			// not by the raw production.kind; a method file's choice stands when it says why
			const doubtedUnread: number[] = [];
			const cutsIn: CutIn[] = b.summary.cuts.map((c) => {
				const method = c.filled === false ? "placeholder" : c.method;
				if (c.decided_by === "method-file")
					return {
						index: c.index,
						method,
						expected: null,
						explained: typeof c.reason === "string" && c.reason !== "",
					};
				const shot = shots[c.index - 1];
				const rule = shot
					? decideMethod(shot, undefined, c.evidence ?? undefined)
					: undefined;
				// the rule reads the detector's evidence for a label the transcode left in doubt: a summary that carries
				// none for such a cut proves nothing (the detector did not run), so the cut is not explained
				const unread = shot !== undefined && needsEvidence(shot) && !c.evidence;
				if (unread) doubtedUnread.push(c.index);
				return {
					index: c.index,
					method,
					expected: rule?.method ?? null,
					explained:
						rule !== undefined &&
						!unread &&
						(c.decided_by === undefined || c.decided_by === rule.decided_by),
				};
			});
			const inv = inventoryCuts(cutsIn);
			const problems: string[] = [];
			// every 프리비즈 clip the remake command made moves for its whole cut (#1588); a stub summary has no clips
			const fps = REMAKE_CANVAS.fps.num / REMAKE_CANVAS.fps.den;
			const previz = b.summary.cuts
				.filter(
					(c) =>
						b.summary.remake === "command" &&
						c.method === "previz" &&
						c.filled !== false,
				)
				.map((c) => {
					const frames = Math.round(((c.end_us - c.start_us) * fps) / 1e6);
					if (!c.clip || !existsSync(c.clip))
						return {
							index: c.index,
							problems: ["no clip file in the summary"],
						};
					const clip = clipChanges(c.clip, { frames, fps });
					const reference = clipChanges(b.media, {
						start_s: c.start_us / 1e6,
						frames,
						fps,
					});
					if (!clip || !reference)
						return {
							index: c.index,
							problems: ["ffmpeg could not read the clip"],
						};
					const v = previzClipVerdict({
						clip,
						reference,
						track: c.facts?.track_motion ?? null,
						wrists: c.facts?.wrist_travel ?? null,
						seconds: frames / fps,
					});
					return { index: c.index, ...v };
				});
			const stuck = previz.filter((p) => p.problems.length > 0);
			if (stuck.length > 0)
				problems.push(
					`${stuck.length} 프리비즈 clips do not move with their cut (${stuck
						.slice(0, 4)
						.map((p) => `cut ${p.index}: ${p.problems.join(", ")}`)
						.join("; ")}${stuck.length > 4 ? "; ..." : ""})`,
				);
			if (shots.length === 0) problems.push("analysis has no cuts");
			if (b.summary.cuts.length !== shots.length)
				problems.push(
					`summary lists ${b.summary.cuts.length} cuts, analysis has ${shots.length}`,
				);
			if (doubtedUnread.length > 0)
				problems.push(
					`${doubtedUnread.length} cuts rea-video doubts (transcode erased the noise evidence) have no detector evidence in the summary (cuts ${doubtedUnread.slice(0, 8).join(",")}${doubtedUnread.length > 8 ? ",..." : ""})`,
				);
			if (inv.placeholders.length > 0)
				problems.push(
					`${inv.placeholders.length} placeholder clips (cuts ${inv.placeholders.slice(0, 8).join(",")}${inv.placeholders.length > 8 ? ",..." : ""})`,
				);
			if (inv.wrong_method.length > 0)
				problems.push(
					`${inv.wrong_method.length} cuts use a method the remake rule does not give them, or give no reason (cuts ${inv.wrong_method.slice(0, 8).join(",")}${inv.wrong_method.length > 8 ? ",..." : ""})`,
				);
			const counts = Object.entries(inv.counts)
				.map(([k, v]) => `${k}=${v}`)
				.join(",");
			return {
				pass: problems.length === 0,
				line: `${problems.length === 0 ? "" : `${problems.join("; ")} | `}cuts=${b.summary.cuts.length} placeholders=${inv.placeholders.length} methods(${counts}) previz_moving=${previz.length - stuck.length}/${previz.length}`,
				detail: { inventory: inv, cuts: cutsIn, previz },
			};
		});
