// Narration voice effects (radio, megaphone, room; #835, #866). The presets are data in one file that the previous mixers
// also read (voice-fx.json beside this file); this is the port of packages/core/providers/visual/hyperframes/python/voice_fx.py's plan and graph, run on the joined narration after the tempo fit:
//   {"preset": "radio"}                         whole narration
//   {"lines": {"l07": "megaphone"}}             only these lines
//   {"preset": "radio", "lines": {"l09": "none"}}  whole narration but l09
//   {"lines": {"l07": "megaphone+room"}}        stacked, applied left to right
// Each line owns the time from the middle of the pause before it to the middle of the pause after it; the effect
// switches there with a short linear crossfade inside the pause. Every preset's output is matched in loudness to
// the dry narration over the spans it covers. The raw clips and their cache do not change.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import { ProviderError } from "../provider.ts";
import { runTool } from "./audio.ts";

export const VOICE_FX_FILE = resolve(import.meta.dir, "voice-fx.json");
const SCHEMA = "fishcut/voice-fx/1";
export const VOICE_FX_NONE = "none";
const FADE_S = 0.03;
const MIN_FADE_S = 0.005;
const SR = 48000;
const NAME = /^[a-z][a-z0-9-]*$/;
const LABEL = /\[([a-z][a-z0-9_]*)\]/g;

export interface VoiceFxPreset {
	readonly label: { readonly ko: string; readonly en: string };
	readonly description: { readonly ko: string; readonly en: string };
	/** One linear FFmpeg filter chain. */
	readonly filter?: string;
	/** A small graph from [in] to [out] (effects that mix the dry voice back in). */
	readonly graph?: string;
}

export type VoiceFxCatalog = { readonly [name: string]: VoiceFxPreset };

/** Which effect each line gets. A value is a preset, presets joined by "+", or "none". */
export interface VoiceFxConfig {
	readonly preset?: string;
	readonly lines?: { readonly [lineId: string]: string };
}

export interface VoiceFxRegion {
	readonly preset: string;
	readonly start_s: number;
	readonly end_s: number;
	readonly fade_in_s: number;
	readonly fade_out_s: number;
	readonly lines: readonly string[];
}

let shipped: VoiceFxCatalog | undefined;

/** The presets by name; throws naming the first malformed entry. */
export function loadVoiceFx(path: string = VOICE_FX_FILE): VoiceFxCatalog {
	if (path === VOICE_FX_FILE && shipped) return shipped;
	const data = JSON.parse(readFileSync(path, "utf8")) as {
		schema?: unknown;
		presets?: { [name: string]: Partial<VoiceFxPreset> };
	};
	if (data.schema !== SCHEMA)
		throw new Error(`${path}: schema must be ${SCHEMA}`);
	const presets = data.presets;
	if (
		!presets ||
		typeof presets !== "object" ||
		Object.keys(presets).length === 0
	)
		throw new Error(`${path}: presets must be a non-empty object`);
	for (const [name, p] of Object.entries(presets)) {
		const where = `${path}: presets.${name}`;
		if (!NAME.test(name) || name === VOICE_FX_NONE)
			throw new Error(
				`${where}: a name is lowercase letters, digits and '-', and not 'none'`,
			);
		const kinds = ["filter", "graph"].filter((k) => k in p);
		if (kinds.length !== 1)
			throw new Error(`${where}: needs exactly one of filter or graph`);
		if (p.filter !== undefined && /[[\];'"]/.test(p.filter))
			throw new Error(
				`${where}.filter: one FFmpeg filter chain without labels, ';' or quotes`,
			);
		if (p.graph !== undefined) {
			const labels = [...p.graph.matchAll(LABEL)].map((m) => m[1]);
			if (
				/['"]/.test(p.graph) ||
				labels.filter((l) => l === "in").length !== 1 ||
				labels.filter((l) => l === "out").length !== 1 ||
				p.graph.includes("[0:")
			)
				throw new Error(
					`${where}.graph: an FFmpeg graph from [in] to [out] (each once), no quotes or input streams`,
				);
		}
	}
	const catalog = presets as VoiceFxCatalog;
	if (path === VOICE_FX_FILE) shipped = catalog;
	return catalog;
}

/** The presets of a stack: "megaphone+room" -> ["megaphone", "room"]. */
export function fxStages(name: string): string[] {
	return name.split("+");
}

function unknownPreset(
	where: string,
	value: unknown,
	catalog: VoiceFxCatalog,
	allowNone: boolean,
): string | undefined {
	if (allowNone && value === VOICE_FX_NONE) return undefined;
	const parts = typeof value === "string" ? fxStages(value) : [];
	if (
		parts.length > 0 &&
		parts.every((p) => p in catalog) &&
		new Set(parts).size === parts.length
	)
		return undefined;
	const options = `${Object.keys(catalog).sort().join(", ")}${allowNone ? ", or 'none'" : ""}; stack them with '+'`;
	return `${where} ${JSON.stringify(value)} is not a voice effect; use one of: ${options}`;
}

/** Problems of a voice effect config. `lineIds` undefined skips the line-id check. */
export function voiceFxProblems(
	cfg: unknown,
	lineIds?: readonly string[],
	catalog: VoiceFxCatalog = loadVoiceFx(),
	where = "fx",
): string[] {
	if (cfg === undefined || cfg === null) return [];
	if (typeof cfg !== "object" || Array.isArray(cfg))
		return [
			`${where} must be an object like {"preset": "radio"} or {"lines": {"<line id>": "megaphone"}}`,
		];
	const c = cfg as { [key: string]: unknown };
	const problems: string[] = [];
	const extra = Object.keys(c).filter((k) => k !== "preset" && k !== "lines");
	if (extra.length > 0)
		problems.push(
			`${where} has unknown keys ${extra.join(", ")}; it takes preset and lines`,
		);
	if ("preset" in c) {
		const p = unknownPreset(`${where}.preset`, c.preset, catalog, true);
		if (p) problems.push(p);
	}
	const lines = c.lines ?? {};
	if (typeof lines !== "object" || lines === null || Array.isArray(lines))
		return [
			...problems,
			`${where}.lines must map line ids to a preset name or 'none'`,
		];
	for (const [line, value] of Object.entries(lines)) {
		const p = unknownPreset(`${where}.lines.${line}`, value, catalog, true);
		if (p) problems.push(p);
		if (lineIds && !lineIds.includes(line))
			problems.push(
				`${where}.lines names line "${line}" that the narration does not read`,
			);
	}
	return problems;
}

/**
 * The effected regions of the narration. `lines` are (id, speech start, speech end) in µs; neighbouring lines with
 * the same preset form one region. Dry lines make no region, so an empty list means the narration stays dry.
 */
export function planVoiceFx(
	cfg: VoiceFxConfig | undefined,
	lines: readonly {
		readonly id: string;
		readonly start_us: number;
		readonly end_us: number;
	}[],
	durationUs: number,
): VoiceFxRegion[] {
	if (!cfg) return [];
	const fallback = cfg.preset ?? VOICE_FX_NONE;
	const overrides = cfg.lines ?? {};
	const rows = [...lines].sort(
		(a, b) => a.start_us - b.start_us || a.end_us - b.end_us,
	);
	if (rows.length === 0) return [];
	const cuts = [0];
	const fades = [0];
	for (let i = 1; i < rows.length; i++) {
		const prev = rows[i - 1] as (typeof rows)[number];
		const cur = rows[i] as (typeof rows)[number];
		cuts.push((prev.end_us + cur.start_us) / 2 / 1e6);
		fades.push(
			Math.min(
				FADE_S,
				Math.max(MIN_FADE_S, (cur.start_us - prev.end_us) / 1e6),
			),
		);
	}
	cuts.push(durationUs / 1e6);
	fades.push(0);
	const regions: {
		preset: string;
		start_s: number;
		end_s: number;
		fade_in_s: number;
		fade_out_s: number;
		lines: string[];
	}[] = [];
	rows.forEach((row, i) => {
		const preset = overrides[row.id] ?? fallback;
		const prev = regions.at(-1);
		if (preset === VOICE_FX_NONE) return;
		if (prev && prev.preset === preset && prev.end_s === cuts[i]) {
			prev.end_s = cuts[i + 1] as number;
			prev.fade_out_s = fades[i + 1] as number;
			prev.lines.push(row.id);
		} else
			regions.push({
				preset,
				start_s: cuts[i] as number,
				end_s: cuts[i + 1] as number,
				fade_in_s: fades[i] as number,
				fade_out_s: fades[i + 1] as number,
				lines: [row.id],
			});
	});
	return regions;
}

function num(x: number): string {
	return x.toFixed(6).replace(/\.?0+$/, "") || "0";
}

/** An FFmpeg expression of t: 1 inside the regions, 0 outside, linear ramps centred on the cuts. */
export function weightExpr(
	regions: readonly VoiceFxRegion[],
	durationS: number,
): string {
	const terms = regions.map((r) => {
		const ramps: string[] = [];
		if (r.start_s > 0)
			ramps.push(`(t-${num(r.start_s)})/${num(r.fade_in_s)}+0.5`);
		if (r.end_s < durationS)
			ramps.push(`(${num(r.end_s)}-t)/${num(r.fade_out_s)}+0.5`);
		if (ramps.length === 0) return "1";
		if (ramps.length === 1) return `clip(${ramps[0]},0,1)`;
		return `clip(min(${ramps[0]},${ramps[1]}),0,1)`;
	});
	return terms.join("+") || "0";
}

function byPreset(
	regions: readonly VoiceFxRegion[],
): Map<string, VoiceFxRegion[]> {
	const out = new Map<string, VoiceFxRegion[]>();
	for (const r of regions) out.set(r.preset, [...(out.get(r.preset) ?? []), r]);
	return new Map([...out.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/** Graph text running the stack `name` from label `src` to label `out` (graph labels renamed with `tag`). */
export function fxBranch(
	name: string,
	src: string,
	out: string,
	tag: string,
	catalog: VoiceFxCatalog = loadVoiceFx(),
): string {
	const parts = fxStages(name);
	const labels = [
		src,
		...parts.slice(1).map((_, i) => `[${tag}s${i + 1}]`),
		out,
	];
	return parts
		.map((part, i) => {
			const p = catalog[part] as VoiceFxPreset;
			const a = labels[i] as string;
			const b = labels[i + 1] as string;
			if (p.filter !== undefined) return `${a}${p.filter}${b}`;
			return (p.graph as string).replace(LABEL, (_m, l: string) =>
				l === "in" ? a : l === "out" ? b : `[${tag}${i}${l}]`,
			);
		})
		.join(";");
}

/** The graph from the dry narration `src` to the effected voice `out` (48 kHz). */
export function voiceFxGraph(
	regions: readonly VoiceFxRegion[],
	durationS: number,
	gains: { readonly [preset: string]: number },
	catalog: VoiceFxCatalog = loadVoiceFx(),
	src = "[0:a]",
	out = "[voice]",
): string {
	const groups = byPreset(regions);
	const names = [...groups.keys()];
	const weights = new Map(
		names.map((n) => [n, weightExpr(groups.get(n) ?? [], durationS)]),
	);
	const split = Array.from(
		{ length: names.length + 1 },
		(_, i) => `[vfx${i}]`,
	).join("");
	const total = [...weights.values()].map((w) => `(${w})`).join("+");
	const parts = [
		`${src}aresample=${SR},asplit=${names.length + 1}${split}`,
		`[vfx0]aeval=exprs='val(ch)*(1-(${total}))':c=same[vfxdry]`,
	];
	names.forEach((name, k) => {
		const i = k + 1;
		parts.push(fxBranch(name, `[vfx${i}]`, `[vfxc${i}]`, `vfxb${i}`, catalog));
		parts.push(
			`[vfxc${i}]volume=${(gains[name] ?? 0).toFixed(3)}dB,aeval=exprs='val(ch)*(${weights.get(name)})':c=same[vfxw${i}]`,
		);
	});
	const inputs = `[vfxdry]${names.map((_, k) => `[vfxw${k + 1}]`).join("")}`;
	parts.push(
		`${inputs}amix=inputs=${names.length + 1}:duration=first:dropout_transition=0:normalize=0${out}`,
	);
	return parts.join(";");
}

async function integratedLufs(src: string, graph: string): Promise<number> {
	const log = await runTool([
		FFMPEG,
		"-nostdin",
		"-hide_banner",
		"-nostats",
		"-i",
		src,
		"-filter_complex",
		`${graph};[m]ebur128[mo]`,
		"-map",
		"[mo]",
		"-f",
		"null",
		"-",
	]);
	const summary = log.slice(log.lastIndexOf("Summary:"));
	const m = /I:\s+(-?[\d.]+|-inf) LUFS/.exec(summary);
	if (!m)
		throw new ProviderError(
			"audio_failed",
			`could not measure the loudness of ${src}`,
		);
	return Math.max(-70, Number.parseFloat(m[1] as string) || -70);
}

/** dB per preset that brings its output to the dry loudness over the spans it covers (0 when too short or quiet). */
export async function matchFxGains(
	src: string,
	regions: readonly VoiceFxRegion[],
	durationS: number,
	catalog: VoiceFxCatalog = loadVoiceFx(),
): Promise<{ [preset: string]: number }> {
	const gains: { [preset: string]: number } = {};
	for (const [name, rs] of byPreset(regions)) {
		const mask = `aeval=exprs='val(ch)*(${weightExpr(rs, durationS)})':c=same[m]`;
		const dry = await integratedLufs(src, `[0:a]aresample=${SR},${mask}`);
		const wet = await integratedLufs(
			src,
			`[0:a]aresample=${SR}[a];${fxBranch(name, "[a]", "[b]", "g", catalog)};[b]${mask}`,
		);
		gains[name] =
			dry <= -69.9 || wet <= -69.9 ? 0 : Math.round((dry - wet) * 1000) / 1000;
	}
	return gains;
}

export interface VoiceFxReport {
	readonly gain_db: { readonly [preset: string]: number };
	readonly regions: readonly {
		preset: string;
		start_us: number;
		end_us: number;
		lines: readonly string[];
	}[];
}

/** Write the effected narration (48 kHz mono 16-bit WAV, like the dry one) to `dst`. */
export async function applyVoiceFx(
	src: string,
	dst: string,
	regions: readonly VoiceFxRegion[],
	durationUs: number,
	catalog: VoiceFxCatalog = loadVoiceFx(),
): Promise<VoiceFxReport> {
	const durationS = durationUs / 1e6;
	const gains = await matchFxGains(src, regions, durationS, catalog);
	await runTool([
		FFMPEG,
		"-nostdin",
		"-y",
		"-v",
		"error",
		"-i",
		src,
		"-filter_complex",
		voiceFxGraph(regions, durationS, gains, catalog),
		"-map",
		"[voice]",
		"-ac",
		"1",
		"-c:a",
		"pcm_s16le",
		dst,
	]);
	return {
		gain_db: gains,
		regions: regions.map((r) => ({
			preset: r.preset,
			start_us: Math.round(r.start_s * 1e6),
			end_us: Math.round(r.end_s * 1e6),
			lines: r.lines,
		})),
	};
}
