import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isObj } from "@fishcut/core/capcut/mapping";

// The AC-2 limits live in scripts/capcut-proof/thresholds.json (one canonical place) and are judged here against one
// `./fishcut compare --json` result. Pure: no files other than the thresholds file, no processes.
export const THRESHOLDS_FILE = "scripts/capcut-proof/thresholds.json";

export interface VideoLimits {
	readonly ssim_mean_min: number;
	readonly ssim_p5_min: number;
	readonly ssim_min_min: number;
	readonly duration_diff_s_max: number;
}
export interface AudioLimits {
	readonly correlation_min: number;
	readonly spectral_lsd_db_max: number;
	readonly loudness_diff_lu_max: number;
}
export interface Limits {
	readonly video: VideoLimits;
	readonly audio: AudioLimits;
}
export interface Thresholds extends Limits {
	/** `final` when the limits were measured (docs/capcut/thresholds.md); anything else is provisional and AC-2 fails. */
	readonly status: string;
	/** Final only: the calibration record (--calibrate) the limits were chosen from, and its sha256. */
	readonly controls_record?: { readonly file: string; readonly sha256: string };
	readonly per_draft: Readonly<
		Record<
			string,
			{
				reason?: string;
				video?: Partial<VideoLimits>;
				audio?: Partial<AudioLimits>;
			}
		>
	>;
}

/** The part of `./fishcut compare --json` this check reads. */
export interface CompareResult {
	readonly video: {
		readonly size_match: boolean;
		readonly fps_match: boolean;
		readonly frames_match: boolean;
		readonly duration_diff_s: number | null;
	};
	/** Present when both files were brought to limited-range bt709 at a's frame rate before SSIM (compare --json). */
	readonly normalise?: {
		readonly frames_a: number;
		readonly frames_b: number;
		readonly frames_match: boolean;
	};
	readonly ssim: {
		readonly mean: number | null;
		readonly p5: number | null;
		readonly min: number | null;
	} | null;
	readonly audio: {
		readonly present_a: boolean;
		readonly present_b: boolean;
		readonly correlation?: number | null;
		readonly spectral?: { readonly lsd_db: number | null } | null;
		readonly loudness?: { readonly diff_lu: number | null } | null;
	} | null;
}

export interface Failure {
	/** `ssim.mean`, `audio.correlation`, ... */
	readonly metric: string;
	readonly value: number | string | boolean | null;
	/** What it had to be, e.g. `>= 0.98`. */
	readonly limit: string;
}

/** Every limit the schema has: each one must be a finite number in the file (a missing key never means "no limit"). */
export const VIDEO_KEYS = [
	"ssim_mean_min",
	"ssim_p5_min",
	"ssim_min_min",
	"duration_diff_s_max",
] as const satisfies readonly (keyof VideoLimits)[];
export const AUDIO_KEYS = [
	"correlation_min",
	"spectral_lsd_db_max",
	"loudness_diff_lu_max",
] as const satisfies readonly (keyof AudioLimits)[];

function requireLimits(
	where: string,
	value: unknown,
	keys: readonly string[],
	all: boolean,
): void {
	if (value === undefined && !all) return;
	if (!isObj(value)) throw new Error(`${THRESHOLDS_FILE}: ${where} is missing`);
	for (const key of Object.keys(value))
		if (!keys.includes(key))
			throw new Error(`${THRESHOLDS_FILE}: ${where}.${key} is not a limit`);
	for (const key of keys) {
		const v = value[key];
		if (v === undefined && !all) continue;
		if (typeof v !== "number" || !Number.isFinite(v))
			throw new Error(
				`${THRESHOLDS_FILE}: ${where}.${key} must be a finite number (is ${JSON.stringify(v) ?? "missing"})`,
			);
	}
}

/** The thresholds file; throws unless every limit of the schema is a finite number and every per_draft change is explained. */
export function loadThresholds(root: string): Thresholds {
	const file = join(root, THRESHOLDS_FILE);
	if (!existsSync(file)) throw new Error(`${THRESHOLDS_FILE} is missing`);
	const raw = JSON.parse(readFileSync(file, "utf8")) as Thresholds;
	if (typeof raw.status !== "string" || raw.status === "")
		throw new Error(`${THRESHOLDS_FILE}: status is missing`);
	requireLimits("video", raw.video, VIDEO_KEYS, true);
	requireLimits("audio", raw.audio, AUDIO_KEYS, true);
	const perDraft = raw.per_draft ?? {};
	if (!isObj(perDraft))
		throw new Error(`${THRESHOLDS_FILE}: per_draft is not an object`);
	for (const [tag, own] of Object.entries(perDraft)) {
		if (!isObj(own))
			throw new Error(`${THRESHOLDS_FILE}: per_draft.${tag} is not an object`);
		// a looser limit for one draft is a decision, so it carries its reason (the measurement is in thresholds.md)
		if (typeof own.reason !== "string" || own.reason.trim() === "")
			throw new Error(
				`${THRESHOLDS_FILE}: per_draft.${tag}.reason is missing (say why this draft needs its own limit)`,
			);
		for (const key of Object.keys(own))
			if (!["reason", "video", "audio"].includes(key))
				throw new Error(
					`${THRESHOLDS_FILE}: per_draft.${tag}.${key} is not allowed`,
				);
		requireLimits(`per_draft.${tag}.video`, own.video, VIDEO_KEYS, false);
		requireLimits(`per_draft.${tag}.audio`, own.audio, AUDIO_KEYS, false);
	}
	return { ...raw, per_draft: perDraft };
}

/** The limits are measured and final, not provisional (the status says `final`). */
export const isFinal = (t: Pick<Thresholds, "status">): boolean =>
	/^final\b/.test(t.status);

/** The limits a calibration was judged with, as the controls record keeps them. */
export function limitsInForce(
	t: Pick<Thresholds, "video" | "audio" | "per_draft">,
): {
	video: VideoLimits;
	audio: AudioLimits;
	per_draft: Thresholds["per_draft"];
} {
	return { video: t.video, audio: t.audio, per_draft: t.per_draft };
}

/** JSON with sorted object keys, so two records compare by content and not by key order. */
function canonical(v: unknown): string {
	if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
	if (isObj(v))
		return `{${Object.keys(v)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
			.join(",")}}`;
	return JSON.stringify(v) ?? "null";
}

/**
 * What makes limits final (not provisional): status `final`, and the calibration record they were chosen from is
 * committed (`controls_record`, a copy of `calibration` in an `--calibrate` run's ac-2.json), unchanged since (sha256),
 * and shows every broken control measured on at least one draft, against a CapCut golden on every draft it was
 * measured on, and caught there. The record names the limits and the goldens it was measured with; both must be the
 * ones in force now (`goldens`: tag -> sha256 of the goldens this run compared with), so loosening a limit or
 * replacing a golden after the record was made takes `final` away. Returns the problems; empty means final.
 */
export function finalProblems(
	root: string,
	thresholds: Thresholds,
	controlNames: readonly string[],
	goldens: Readonly<Record<string, string>>,
): string[] {
	if (!isFinal(thresholds))
		return [`thresholds are "${thresholds.status}", not final`];
	const rec = thresholds.controls_record;
	if (!rec || typeof rec.file !== "string" || typeof rec.sha256 !== "string")
		return ["final thresholds need controls_record {file, sha256}"];
	const file = join(root, rec.file);
	if (!existsSync(file)) return [`controls_record ${rec.file} is missing`];
	const bytes = readFileSync(file);
	if (createHash("sha256").update(bytes).digest("hex") !== rec.sha256)
		return [`controls_record ${rec.file} differs from its sha256`];
	let record: {
		limits?: unknown;
		goldens?: unknown;
		controls?: Record<
			string,
			{
				drafts_measured?: number;
				drafts_caught?: number;
				drafts_against_golden?: number;
			}
		>;
	};
	try {
		record = JSON.parse(bytes.toString("utf8"));
	} catch {
		return [`controls_record ${rec.file} is not a calibration record`];
	}
	const out: string[] = [];
	if (canonical(record?.limits) !== canonical(limitsInForce(thresholds)))
		out.push(
			`controls_record ${rec.file} was measured with other limits than ${THRESHOLDS_FILE} has now`,
		);
	if (canonical(record?.goldens) !== canonical(goldens))
		out.push(
			`controls_record ${rec.file} was measured against other goldens than the ones compared now`,
		);
	const controls = record?.controls;
	for (const name of controlNames) {
		const c = controls?.[name];
		if (!c || !(Number(c.drafts_measured) > 0))
			out.push(`control ${name} was not measured in ${rec.file}`);
		else if (c.drafts_against_golden !== c.drafts_measured)
			out.push(
				`control ${name} was measured not against a CapCut golden on some draft in ${rec.file}`,
			);
		else if (c.drafts_caught !== c.drafts_measured)
			out.push(`control ${name} is not caught on every draft in ${rec.file}`);
	}
	return out;
}

/** The limits of one test draft: the common limits with that draft's own numbers over them. */
export function limitsFor(thresholds: Thresholds, tag: string): Limits {
	const own = thresholds.per_draft[tag];
	return {
		video: { ...thresholds.video, ...own?.video },
		audio: { ...thresholds.audio, ...own?.audio },
	};
}

const lower = (
	metric: string,
	value: number | null | undefined,
	min: number,
	out: Failure[],
) => {
	if (typeof min !== "number" || !Number.isFinite(min))
		out.push({ metric, value: value ?? null, limit: "a numeric limit" });
	else if (value === null || value === undefined || Number.isNaN(value))
		out.push({ metric, value: null, limit: `>= ${min}` });
	else if (value < min) out.push({ metric, value, limit: `>= ${min}` });
};
const upper = (
	metric: string,
	value: number | null | undefined,
	max: number,
	out: Failure[],
) => {
	if (typeof max !== "number" || !Number.isFinite(max))
		out.push({ metric, value: value ?? null, limit: "a numeric limit" });
	else if (value === null || value === undefined || Number.isNaN(value))
		out.push({ metric, value: null, limit: `<= ${max}` });
	else if (value > max) out.push({ metric, value, limit: `<= ${max}` });
};

/** Every metric of `compare` (a = Fishcut render, b = golden) that is outside the limits; empty means it passes. */
export function evaluate(compare: CompareResult, limits: Limits): Failure[] {
	const out: Failure[] = [];
	// frame rate and colour range differences are normalised away before SSIM (a 29.97 fps golden is compared on
	// a's 30 fps grid); what must still be equal is the size and the frame count on that grid
	if (compare.video.size_match !== true)
		out.push({ metric: "video.size_match", value: false, limit: "true" });
	const framesMatch =
		compare.normalise?.frames_match ?? compare.video.frames_match;
	if (framesMatch !== true)
		out.push({ metric: "video.frames_match", value: false, limit: "true" });
	upper(
		"video.duration_diff_s",
		compare.video.duration_diff_s === null
			? null
			: Math.abs(compare.video.duration_diff_s),
		limits.video.duration_diff_s_max,
		out,
	);
	lower("ssim.mean", compare.ssim?.mean, limits.video.ssim_mean_min, out);
	lower("ssim.p5", compare.ssim?.p5, limits.video.ssim_p5_min, out);
	lower("ssim.min", compare.ssim?.min, limits.video.ssim_min_min, out);
	const a = compare.audio;
	if (a === null) {
		out.push({ metric: "audio", value: null, limit: "measured" });
	} else if (a.present_a !== a.present_b) {
		out.push({
			metric: "audio.present",
			value: `fishcut=${a.present_a} golden=${a.present_b}`,
			limit: "both or neither",
		});
	} else if (a.present_a) {
		lower(
			"audio.correlation",
			a.correlation,
			limits.audio.correlation_min,
			out,
		);
		upper(
			"audio.spectral_lsd_db",
			a.spectral?.lsd_db,
			limits.audio.spectral_lsd_db_max,
			out,
		);
		upper(
			"audio.loudness_diff_lu",
			a.loudness?.diff_lu === null || a.loudness?.diff_lu === undefined
				? null
				: Math.abs(a.loudness.diff_lu),
			limits.audio.loudness_diff_lu_max,
			out,
		);
	}
	return out;
}

/** `ssim.mean 0.91 (needs >= 0.98)` */
export function describe(f: Failure): string {
	const v = typeof f.value === "number" ? Number(f.value.toFixed(4)) : f.value;
	return `${f.metric} ${v} (needs ${f.limit})`;
}
