// AC-9 (templates) through the running daemon, with the CLI only:
//   bun scripts/proof/lib/template-check.ts --work <dir> [--manifest <file>] [--jobs N] [--only <pair id,...>]
// WHEN each frame and each script style of fixtures/template-catalog.json is used through the current CLI alone THE SYSTEM SHALL
// build a project and export an mp4 that passes ffprobe, true peak and the style check, and whose sampled frames
// match the reference render within a tolerance measured as in goal current.
//  1. Catalog: `templates list --json` must list every frame and script style of fixtures/template-catalog.json
//     (`frames` and `styles`). Each style's declared `frames` give the catalog pairs.
//  2. Manifest (fixtures/templates/manifest.json, the reference renders captured in row 0): every pair `ok`
//     (a `reference-render-failed` pair fails, named), every frame and style covered by a pair, and the manifest pairs
//     equal the catalog pairs.
//  3. Per pair, a new current project from the pair's lines and narration audio with its style and frame (`buildPair`:
//     create --frame, script.set, the narration, the BGM (library-relative `bgm.path`) and the frame's card chime
//     from the library, the reference screen pictures (`scenes.json`), the title and screens bound to words, then the
//     manifest word times (after the anchors, so bound segments follow), subtitles.build, the BGM to the end), two
//     exports (`export --wait`), then ffprobe (1080x1920, audio, container/video/audio within one frame of the
//     document), true peak <= -1 dBTP, the style check (`style check --style <style>`), and frames.
//  4. Frames, two questions (decision "AC-9 reference comparison" in GOAL.md):
//     a. current noise, the goal current way (tolerance.ts): the export twice is the noise and broken exports (one frame late,
//        2 px shift; exportVideo faults like AC-3) must fall outside it, at the stable frames and around current changes;
//        the tolerance must not be looser than AC-3's floor MIN_PSNR_FLOOR_DB.
//     b. reference layout parity at stable frames only: manifest times >= guard_frames from every change time (current visual
//        segment edges, reference line and word edges, the reference title card's end) and outside animated spans. reference vs each
//        export must stay within the mean-abs and SSIM limits of fixtures/template-tolerance.json, and another
//        style's reference (same frame when there is one) must fall outside them.
//     Frames are compared as lossless strips: one frame per time, at the reference PNG's size (`reference.scale`).
// Pairs run --jobs at a time (default FISHCUT_AC9_JOBS or 2), each in its own folder; timing per pair goes to stderr.
// Prints one summary line last: `<n>/<total> pairs ok ...` or the first failure. Exit 0 when everything holds, 1 when
// not, 2 on a tool error.
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { exportVideo } from "../../../apps/server/src/export/export.ts";
import { fontDirs } from "../../../apps/server/src/export/fonts.ts";
import {
	exportSources,
	projectFile,
} from "../../../apps/server/src/export/sources.ts";
import { libraryAudioFile } from "../../../packages/core/addons/index.ts";
import { splitWords } from "../../../packages/core/commands/script.ts";
import type { VideoDocument } from "../../../packages/core/document/index.ts";
import { FFMPEG } from "../../../packages/core/ffmpeg/index.ts";
import { LIBRARY_DIR } from "../../../packages/core/library/index.ts";
import {
	DEFAULT_CEILING_DBTP,
	Planner,
} from "../../../packages/core/planner/index.ts";
// Everything here goes through the current CLI; only the broken control (exportVideo with a fault, step 4a) calls daemon
// internals (apps/server/src/export), because the CLI cannot be told to produce a broken export.
import { DEFAULT_EXPORT_SETTINGS } from "../../../packages/core/protocol/export-settings.ts";
import {
	HYPERFRAMES_RUNTIME,
	hyperframesMissing,
	pinnedGsap,
} from "../../../packages/core/providers/visual/hyperframes.ts";
import {
	fitReferenceComposition,
	STARTER_FONTS,
} from "../../../packages/core/templates/composition-start.ts";
import {
	type Frame,
	findFrame,
} from "../../../packages/core/templates/index.ts";
import { type AudioLimits, checkAudibleSpan } from "./audible-span.ts";
import { cli } from "./cli.ts";
import { lastLines, round, run, ToolError } from "./exec.ts";
import { changeFrames, MIN_PSNR_FLOOR_DB } from "./export-check.ts";
import {
	type DiffSummary,
	type FrameMetrics,
	frameDiff,
} from "./frame-diff.ts";
import { checkExpectations, probeMedia, SHORTS_SIZE } from "./probe.ts";
import { measureTolerance, type ToleranceReport } from "./tolerance.ts";
import { truePeakDbtp } from "./true-peak.ts";

const ROOT = resolve(import.meta.dir, "../../..");

/** The library folder inside a checkout (packages/core/library). */
const LIBRARY_IN_CHECKOUT = relative(ROOT, LIBRARY_DIR);
/** The Pretendard files the export also reads (composition-start.ts STARTER_FONTS). */
const REPO_FONTS = join(ROOT, "packages/core/library/fonts");
export const CATALOG_FILE = resolve(
	import.meta.dir,
	"../fixtures/template-catalog.json",
);
export const LIMITS_FILE = resolve(
	import.meta.dir,
	"../fixtures/template-tolerance.json",
);
export const MANIFEST_FILE = resolve(
	import.meta.dir,
	"../fixtures/templates/manifest.json",
);

// ---- data shapes ----

export interface ExpectedCatalog {
	frames: string[];
	styles: string[];
}

export interface ManifestLine {
	text: string;
	start_s: number;
	end_s: number;
	/** Optional measured word times; without them the line's time is spread over its words by length. */
	words?: { text: string; start_s: number; end_s: number }[];
}

export interface ReferenceFrame {
	t: number;
	png: string;
	sha256: string;
	why: string;
}

/**
 * A pair of a style made after the references were captured (`status: "sample"`, tap-skit): there is no reference
 * render to compare with, so the pair has no `reference` and AC-9's comparison does not run it. It only feeds
 * the style's example poster (lib/style-posters.ts), built by `buildSamplePair` from this description.
 */
export interface SampleSpec {
	/** Length of the stand-in screen picture and of the document, seconds. */
	duration_s: number;
	/** The ffmpeg arguments that make the stand-in for the filmed screen picture (inputs and codec, no output path). */
	screen: { ffmpeg: string[] };
	/** The words of the frame's fixed top text (the first banner text piece of the frame), when it has one. */
	top_text?: string;
	/** Why the pair has no reference. */
	why: string;
}

export interface ManifestPair {
	id: string;
	style: string;
	frame: string;
	engine: string;
	project: string;
	status: "ok" | "reference-render-failed" | "sample";
	error: string | null;
	/** null: the pair has no narration (motion-graphics: music and effects only). */
	narration: string | null;
	lines: ManifestLine[];
	/** Optional: the title lines (frames with a title area); default the first script line split in two. */
	title?: string[];
	/** Optional: a BGM file (relative to the library, as packages/core/library/audio/index.jsonl writes it) and how far under the voice it sits. */
	bgm?: { path: string; under_db?: number | null };
	/** Only a `sample` pair has this (and no `reference`). */
	sample?: SampleSpec;
	/** The reference render the pair is compared with; absent for a `sample` pair. */
	reference?: {
		width: number;
		height: number;
		fps: number;
		duration_s: number;
		has_audio: boolean;
		true_peak_dbtp: number;
		mp4_sha256: string;
		scale: number;
		frames: ReferenceFrame[];
	};
}

export interface Manifest {
	schema: number;
	captured_with: { git: string; ffmpeg: string; date: string };
	pairs: ManifestPair[];
}

export interface Catalog {
	frames: string[];
	styles: { id: string; frames: string[] }[];
}

// ---- catalog ----

/** The catalog from the CLI's `templates list --json` answer: `frames` and `styles` (each with its `frames`). */
export function parseCatalog(answer: unknown): Catalog {
	const a = answer as Record<string, unknown>;
	const ids = (
		list: unknown,
	): { id: string; raw: Record<string, unknown> }[] =>
		Array.isArray(list)
			? list
					.filter(
						(x): x is Record<string, unknown> =>
							typeof x === "object" &&
							x !== null &&
							typeof (x as { id?: unknown }).id === "string",
					)
					.map((x) => ({ id: x.id as string, raw: x }))
			: [];
	if (!Array.isArray(a?.frames) || !Array.isArray(a?.styles))
		throw new ToolError(
			`the templates list answer should have the lists frames and styles, found ${Object.keys(a ?? {}).join(", ") || "none"}`,
		);
	const frames = ids(a.frames).map((f) => f.id);
	const styles = ids(a.styles).map(({ id, raw }) => ({
		id,
		frames: Array.isArray(raw.frames)
			? (raw.frames as unknown[]).filter(
					(f): f is string => typeof f === "string",
				)
			: [],
	}));
	return { frames, styles };
}

export function catalogProblems(c: Catalog, want: ExpectedCatalog): string[] {
	const problems: string[] = [];
	const missingFrames = want.frames.filter((f) => !c.frames.includes(f));
	const missingStyles = want.styles.filter(
		(s) => !c.styles.some((x) => x.id === s),
	);
	if (missingFrames.length > 0)
		problems.push(
			`the current catalog lacks ${missingFrames.length}/${want.frames.length} frames (${missingFrames.join(", ")})`,
		);
	if (missingStyles.length > 0)
		problems.push(
			`the current catalog lacks ${missingStyles.length}/${want.styles.length} script styles (${missingStyles.join(", ")})`,
		);
	return problems;
}

export function catalogPairs(c: Catalog): string[] {
	return c.styles.flatMap((s) => s.frames.map((f) => `${s.id}--${f}`)).sort();
}

// ---- manifest ----

export function loadManifest(file: string): Manifest {
	if (!existsSync(file))
		throw new ToolError(
			`no reference manifest at ${file.replace(`${ROOT}/`, "")} (row 0 captures it)`,
		);
	return JSON.parse(readFileSync(file, "utf8")) as Manifest;
}

/** Shape problems, failed captures, coverage of every frame and style, and agreement with the catalog pairs. */
export function manifestProblems(
	m: Manifest,
	want: ExpectedCatalog,
	catalog?: Catalog,
): string[] {
	const problems: string[] = [];
	if (m.schema !== 1) problems.push(`manifest schema ${m.schema} is not 1`);
	if (!Array.isArray(m.pairs) || m.pairs.length === 0)
		return [...problems, "the manifest has no pairs"];
	for (const p of m.pairs) {
		// a style made after the reference renders were captured has no reference: its pair only needs the sample
		if (p.status === "sample") {
			if (!p.sample)
				problems.push(
					`pair ${p.id}: a sample pair needs its sample (the screen picture and its length)`,
				);
		} else if (p.status !== "ok")
			problems.push(
				`pair ${p.id}: the reference render failed (${p.status}${p.error ? `: ${p.error}` : ""})`,
			);
		else if (!p.reference?.frames?.length)
			problems.push(`pair ${p.id}: no reference frames`);
		if (p.id !== `${p.style}--${p.frame}`)
			problems.push(`pair ${p.id}: id is not <style>--<frame>`);
		// a pair with no narration (motion-graphics--product-stage) has no script lines to time
		if (p.narration && !p.lines?.length)
			problems.push(`pair ${p.id}: no script lines`);
	}
	const frames = new Set(m.pairs.map((p) => p.frame));
	const styles = new Set(m.pairs.map((p) => p.style));
	const noFrame = want.frames.filter((f) => !frames.has(f));
	const noStyle = want.styles.filter((s) => !styles.has(s));
	if (noFrame.length)
		problems.push(`no manifest pair uses frames ${noFrame.join(", ")}`);
	if (noStyle.length)
		problems.push(`no manifest pair uses script styles ${noStyle.join(", ")}`);
	if (catalog) {
		const declared = new Set(catalogPairs(catalog));
		const captured = new Set(m.pairs.map((p) => p.id));
		const notCaptured = [...declared].filter((p) => !captured.has(p));
		const notDeclared = [...captured].filter((p) => !declared.has(p));
		if (notCaptured.length)
			problems.push(
				`catalog pairs without a reference: ${notCaptured.join(", ")}`,
			);
		if (notDeclared.length)
			problems.push(
				`manifest pairs the catalog does not declare: ${notDeclared.join(", ")}`,
			);
	}
	return problems;
}

// ---- building a pair ----

/** Word times for script.set_word_times: given words, or each line's time spread over its words by length. */
export function wordTimes(
	lines: ManifestLine[],
): { word_id: string; start_us: number; end_us: number }[] {
	const out: { word_id: string; start_us: number; end_us: number }[] = [];
	lines.forEach((line, i) => {
		const words = line.text.split(/\s+/).filter(Boolean);
		const id = (k: number) => `l${i + 1}.w${k + 1}`;
		if (line.words && line.words.length === words.length) {
			for (const [k, w] of line.words.entries())
				out.push({
					word_id: id(k),
					start_us: Math.round(w.start_s * 1e6),
					end_us: Math.round(w.end_s * 1e6),
				});
			return;
		}
		const total = words.reduce((n, w) => n + w.length, 0) || 1;
		const span = line.end_s - line.start_s;
		let cum = 0;
		words.forEach((w, k) => {
			const start = line.start_s + (span * cum) / total;
			cum += w.length;
			const end = line.start_s + (span * cum) / total;
			out.push({
				word_id: id(k),
				start_us: Math.round(start * 1e6),
				end_us: Math.round(end * 1e6),
			});
		});
	});
	return out;
}

/** The first script line split into two title lines at the word nearest its middle. */
export function defaultTitle(first: string): string[] {
	const words = first.split(/\s+/).filter(Boolean);
	if (words.length < 2) return [first];
	let best = 1;
	let bestGap = Number.POSITIVE_INFINITY;
	for (let k = 1; k < words.length; k++) {
		const left = words.slice(0, k).join(" ").length;
		const right = words.slice(k).join(" ").length;
		if (Math.abs(left - right) < bestGap) {
			bestGap = Math.abs(left - right);
			best = k;
		}
	}
	return [words.slice(0, best).join(" "), words.slice(best).join(" ")];
}

async function must(args: string[], what: string): Promise<unknown> {
	const r = await cli(args);
	if (!r.ok) {
		const err = (
			r.json as {
				error?: {
					code?: string;
					message?: string;
					details?: { path?: string; message?: string }[];
				};
			}
		)?.error;
		const detail = (err?.details ?? [])
			.map((d) => `${d.path}: ${d.message}`)
			.join("; ");
		// a failed job answers ok with the job; its `error` string says why (the job JSON's head does not)
		const job = (r.json as { job?: { error?: string | null } })?.job?.error;
		const why = err?.message ?? (job ? `job error: ${job}` : r.text);
		throw new PairError(
			`${what}: ${err?.code ?? "failed"} ${why.slice(0, job ? 600 : 160)}${detail ? ` (${detail.slice(0, 200)})` : ""}`,
		);
	}
	return r.json;
}

/** A failure of one pair (not of the tool). */
export class PairError extends Error {}

function placeholder(
	id: string,
	track: string,
	kind: string,
	label: string,
	atUs = 0,
) {
	return {
		type: "segment.add",
		params: {
			track_id: track,
			id: `seg_${id}`,
			at_us: atUs,
			duration_us: 1_000_000,
			asset: {
				id: `asset_${id}`,
				kind: "placeholder",
				props: { for_kind: kind, label },
				provenance: {
					provider: "import",
					recipe_hash: new Bun.CryptoHasher("sha256")
						.update(`ac9-${id}`)
						.digest("hex"),
				},
			},
		},
	};
}

/**
 * The library folders (packages/core/library) a library-relative path is looked up in: this checkout's, then the main checkout's (its
 * `packages/core/library/audio` sound files are git-ignored, so a worktree has only the index; read-only), as AC-3's build.sh does.
 */
export function libraryDirs(root = ROOT): string[] {
	const dirs = [join(root, LIBRARY_IN_CHECKOUT)];
	const r = Bun.spawnSync([
		"git",
		"-C",
		root,
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	]);
	if (r.exitCode === 0) {
		const main = join(dirname(r.stdout.toString().trim()), LIBRARY_IN_CHECKOUT);
		if (!dirs.includes(main)) dirs.push(main);
	}
	return dirs;
}

/**
 * A library-relative path (`audio/bgm/...`, as `packages/core/library/audio/index.jsonl` writes it) in the first folder
 * that has it: per library folder, the audio-pack addon of its pack.json (packages/core/addons; the data folder of this
 * process, which scripts/proof.sh points at this machine's addons), then the folder itself.
 */
export function libraryFile(rel: string, dirs: string[]): string | null {
	for (const d of dirs) {
		const file = libraryAudioFile(join(d, "audio"), rel);
		if (file) return file;
	}
	return null;
}

/** The file of a library id (`bgm_009`, `sfx_026`): its index path, in the first folder that has the file. */
export function libraryFileOf(id: string, dirs: string[]): string | null {
	for (const d of dirs) {
		const index = join(d, "audio/index.jsonl");
		if (!existsSync(index)) continue;
		for (const row of readFileSync(index, "utf8").split("\n")) {
			if (!row.includes(`"${id}"`)) continue;
			const entry = JSON.parse(row) as { id?: string; path?: string };
			if (entry.id !== id || !entry.path) continue;
			const file = libraryFile(entry.path, [d]);
			if (file) return file;
		}
	}
	return null;
}

/** A reference screen picture shown from a script line on (`scenes.json` image events at `seg:<line index>[+<s>]`). */
export interface ReferenceScreen {
	/** 0-based script line index. */
	line: number;
	/** 1-based word of the line it starts at: 1 for `seg:N`, the word starting at the offset for `seg:N+<s>`. */
	word: number;
	file: string;
}

/**
 * The pair's reference screen pictures, in time order, from its project's `scenes.json` (none when the pair has none). A
 * picture at `seg:N+<s>` (a second picture within a line, #1040) starts at the line's word whose start is nearest
 * the line start + s, the word reference placed it on.
 */
export function referenceScreens(
	pair: ManifestPair,
	fixtures: string,
): ReferenceScreen[] {
	const folder = join(fixtures, pair.project);
	const scenes = join(folder, "scenes.json");
	if (!existsSync(scenes)) return [];
	const events =
		(JSON.parse(readFileSync(scenes, "utf8")) as { events?: unknown[] })
			.events ?? [];
	const out: ReferenceScreen[] = [];
	for (const e of events as { kind?: string; at?: unknown; src?: string }[]) {
		const m =
			typeof e.at === "string" ? /^seg:(\d+)(?:\+([\d.]+))?$/.exec(e.at) : null;
		if (e.kind !== "image" || !m || !e.src) continue;
		const line = Number(m[1]);
		const l = pair.lines[line];
		if (!l || !existsSync(join(folder, e.src))) continue;
		let word = 1;
		if (m[2] !== undefined && l.words?.length) {
			const at = l.start_s + Number(m[2]);
			let best = Number.POSITIVE_INFINITY;
			l.words.forEach((w, k) => {
				if (Math.abs(w.start_s - at) < best) {
					best = Math.abs(w.start_s - at);
					word = k + 1;
				}
			});
		}
		out.push({ line, word, file: join(folder, e.src) });
	}
	return out.sort((a, b) => a.line - b.line || a.word - b.word);
}

/** The id of a screen picture's media and segment: `screen_l<line>`, `screen_l<line>_w<word>` within a line. */
export function screenId(s: ReferenceScreen): string {
	return s.word > 1
		? `screen_l${s.line + 1}_w${s.word}`
		: `screen_l${s.line + 1}`;
}

/** A quiet generated tone bed (AC-3's stand-in) for a machine without the library sound. */
async function toneBed(out: string, seconds: number): Promise<void> {
	const r = await run([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"lavfi",
		"-i",
		`aevalsrc=0.05*sin(2*PI*220*t)+0.04*sin(2*PI*277.18*t)+0.04*sin(2*PI*329.63*t):s=48000:d=${Math.ceil(seconds)}:c=stereo`,
		"-af",
		"tremolo=f=0.5:d=0.4",
		out,
	]);
	if (r.code !== 0)
		throw new ToolError(`tone bed failed: ${lastLines(r.stderr)}`);
}

/** A reference HyperFrames composition as the current document uses it (`fitReferenceComposition`, packages/core). Edits in place. */
export function currentComposition(dir: string, frame: Frame): void {
	fitReferenceComposition(
		dir,
		frame.composition?.entry ?? "index.html",
		frame.canvas.fps.num / frame.canvas.fps.den,
	);
}

/**
 * The fonts and GSAP a frame's starter brings (composition-start.ts), for a reference composition copied into a frame with
 * no starter (fullscreen): Pretendard from packages/core/library/fonts and the pinned HyperFrames' gsap.min.js.
 */
export function compositionAssets(dir: string): void {
	const missing = hyperframesMissing();
	const gsap = pinnedGsap(HYPERFRAMES_RUNTIME);
	if (missing || !gsap) throw new ToolError(missing ?? "no GSAP");
	mkdirSync(join(dir, "assets/fonts"), { recursive: true });
	for (const f of STARTER_FONTS)
		copyFileSync(join(REPO_FONTS, f), join(dir, "assets/fonts", f));
	mkdirSync(join(dir, "assets/vendor"), { recursive: true });
	copyFileSync(gsap, join(dir, "assets/vendor/gsap.min.js"));
}

/** The reference of a pair AC-9 compares (every pair but a `sample` one has it). */
function referenceOf(
	pair: ManifestPair,
): NonNullable<ManifestPair["reference"]> {
	if (!pair.reference) throw new PairError(`pair ${pair.id} has no reference`);
	return pair.reference;
}

/** fixtures/templates/fullscreen-source.json: the seeded screen picture the references were captured with. */
export const FULLSCREEN_SOURCE_FILE = resolve(
	import.meta.dir,
	"../fixtures/templates/fullscreen-source.json",
);

/** Makes the fullscreen pairs' screen picture (`hf/assets/video/main.mp4`) in the current project, as the reference capture did. */
export function fullscreenSource(project: string): void {
	const spec = JSON.parse(readFileSync(FULLSCREEN_SOURCE_FILE, "utf8")) as {
		file: string;
		ffmpeg: string[];
	};
	const out = join(project, spec.file);
	mkdirSync(dirname(out), { recursive: true });
	const r = Bun.spawnSync([
		FFMPEG,
		"-nostdin",
		"-v",
		"error",
		"-y",
		...spec.ffmpeg,
		out,
	]);
	if (r.exitCode !== 0)
		throw new PairError(
			`the fullscreen screen picture failed: ${r.stderr.toString().trim()}`,
		);
}

/**
 * Builds a `sample` pair's current project with the CLI only (no narration, no reference pictures): an ffmpeg-made stand-in for
 * the filmed screen picture goes on the frame's screen track, cut to the sample's length, and the frame's fixed top
 * text (its first banner text piece) gets the sample's words. Returns the project folder.
 */
async function buildSamplePair(
	pair: ManifestPair,
	dir: string,
	log: (l: string) => void,
): Promise<string> {
	const sample = pair.sample;
	if (!sample) throw new PairError(`pair ${pair.id} has no sample`);
	const frame = findFrame(pair.frame);
	if (!frame)
		throw new PairError(`frame ${pair.frame} has no current template data`);
	const screen = frame.tracks.find((t) => t.role === "screen")?.id;
	if (!screen) throw new PairError(`frame ${pair.frame} has no screen track`);
	const project = join(dir, "current");
	await must(
		[
			"create",
			project,
			"--name",
			pair.id,
			"--frame",
			pair.frame,
			"--style",
			pair.style,
		],
		`create --frame ${pair.frame}`,
	);
	const p = (args: string[], what: string) =>
		must(["--project", project, ...args], what);
	const file = "media/screens/sample.mp4";
	mkdirSync(join(project, dirname(file)), { recursive: true });
	const made = Bun.spawnSync([
		FFMPEG,
		"-nostdin",
		"-v",
		"error",
		"-y",
		...sample.screen.ffmpeg,
		join(project, file),
	]);
	if (made.exitCode !== 0)
		throw new PairError(
			`the sample screen picture failed: ${made.stderr.toString().trim()}`,
		);
	await p(
		[
			"apply",
			"--label",
			"Media",
			JSON.stringify([placeholder("sample", screen, "video", file)]),
		],
		"media placeholder",
	);
	await p(
		[
			"job",
			"media.probe",
			"--wait",
			"--params",
			JSON.stringify({ placeholder_id: "asset_sample", path: file }),
		],
		"media.probe",
	);
	// media.probe proposes no length: the segment keeps its 1 s until it is cut to the sample's length
	const edits: unknown[] = [
		{
			type: "segment.set_source",
			params: {
				segment_id: "seg_sample",
				in_us: 0,
				out_us: Math.round(sample.duration_s * 1_000_000),
			},
		},
	];
	const top = (frame.banner ?? []).find((b) => b.preset !== undefined);
	if (top && sample.top_text !== undefined)
		edits.push({
			type: "text.set_content",
			params: {
				segment_id: `seg_${top.track.replace(/^trk_/, "")}`,
				text: sample.top_text,
			},
		});
	await p(["apply", "--label", "Sample", JSON.stringify(edits)], "sample");
	log(
		`  ${pair.id}: built ${project} (a stand-in screen picture, no narration)`,
	);
	return project;
}

/**
 * Builds the pair's current project with the CLI only. Returns the project folder.
 * Order matters: anchors (title card, screens) are set before the word times, because `segment.set_anchors` only
 * binds; the segment moves when the bound words' times are set (`script.set_word_times`), so word times set first
 * would leave bound screens at their placeholder times.
 */
export async function buildPair(
	pair: ManifestPair,
	fixtures: string,
	dir: string,
	log: (l: string) => void,
	library: string[] = libraryDirs(),
): Promise<string> {
	if (pair.status === "sample") return buildSamplePair(pair, dir, log);
	const project = join(dir, "current");
	const frame = findFrame(pair.frame);
	if (frame?.composition?.tool)
		return buildCompositionPair(pair, fixtures, dir, log, library, {
			...frame,
			composition: frame.composition,
		});
	await must(
		["create", project, "--name", pair.id, "--frame", pair.frame],
		`create --frame ${pair.frame}`,
	);
	if (!frame)
		throw new PairError(`frame ${pair.frame} has no current template data`);
	const p = (args: string[], what: string) =>
		must(["--project", project, ...args], what);
	const narrationSrc = pair.narration ? join(fixtures, pair.narration) : null;
	if (narrationSrc && !existsSync(narrationSrc))
		throw new PairError(`narration file ${pair.narration} is missing`);
	mkdirSync(join(project, "media/audio"), { recursive: true });
	mkdirSync(join(project, "media/screens"), { recursive: true });
	const copyIn = (src: string, rel: string) => {
		copyFileSync(src, join(project, rel));
		return rel;
	};
	const narration = narrationSrc
		? copyIn(narrationSrc, `media/audio/narration${extname(narrationSrc)}`)
		: null;

	const lines = pair.lines.map((l, i) => ({ id: `l${i + 1}`, text: l.text }));
	if (lines.length > 0)
		await p(
			[
				"apply",
				"--label",
				"Script",
				JSON.stringify([{ type: "script.set", params: { lines } }]),
			],
			"script.set",
		);
	const doc = (
		(await p(["show", "--doc"], "show --doc")) as { doc: VideoDocument }
	).doc;
	const trackOf = (role: string) =>
		frame.tracks.find(
			(t) => t.role === role && doc.tracks.some((d) => d.id === t.id),
		)?.id;

	// a HyperFrames frame: `create --frame` started its composition in hf/; the pair's reference scene code goes over the
	// starter (as a person or the AI writes the scenes), then composition.render puts the clip on the screen track.
	// fullscreen (row 15) has no starter: its screen takes any clip, and the reference pair's picture is a composition, so
	// that folder is copied in with the fonts and pinned GSAP a starter would have brought.
	const composition = frame.composition;
	const referenceHf = join(fixtures, pair.project, composition?.dir ?? "hf");
	// a Manim frame (manim-dark) also has a reference hf/, but its picture is the manim.render clip below, not this folder
	if (
		composition ||
		(!frame.manim && existsSync(join(referenceHf, "index.html")))
	) {
		const dirName = composition?.dir ?? "hf";
		const dir = join(project, dirName);
		if (composition && !existsSync(join(dir, composition.entry)))
			throw new PairError(
				`create --frame ${pair.frame} did not start the composition in ${composition.dir}/`,
			);
		if (!existsSync(referenceHf))
			throw new PairError(`the pair has no composition folder ${referenceHf}`);
		cpSync(referenceHf, dir, { recursive: true });
		if (!composition) {
			compositionAssets(dir);
			fullscreenSource(project);
		}
		currentComposition(dir, frame);
		const track = trackOf("screen");
		if (!track) throw new PairError(`frame ${pair.frame} has no screen track`);
		await p(
			[
				"job",
				"composition.render",
				"--wait",
				"--params",
				JSON.stringify({ dir: dirName, track_id: track }),
			],
			"composition.render",
		);
		log(`  ${pair.id}: rendered the composition ${dirName}/`);
	}

	// media: narration, BGM and card chime from the library, the reference screen pictures; placeholders filled by media.probe
	const media: { id: string; track: string; kind: string; file: string }[] = [];
	const narrationTrack = trackOf("narration");
	if (!narrationTrack)
		throw new PairError(`frame ${pair.frame} has no narration track`);
	if (narration)
		media.push({
			id: "narration",
			track: narrationTrack,
			kind: "audio",
			file: narration,
		});
	const bgmTrack = trackOf("bgm");
	if (pair.bgm && bgmTrack) {
		const src = libraryFile(pair.bgm.path, library);
		let file: string;
		if (src) {
			file = copyIn(src, `media/audio/bgm${extname(src)}`);
			log(`  ${pair.id}: BGM ${pair.bgm.path} from ${src}`);
		} else {
			file = "media/audio/bgm-tone.wav";
			await toneBed(join(project, file), referenceOf(pair).duration_s + 30);
			log(
				`  ${pair.id}: BGM ${pair.bgm.path} is not in ${library.join(" or ")}: a quiet generated tone bed stands in`,
			);
		}
		media.push({ id: "bgm", track: bgmTrack, kind: "audio", file });
	}
	const sfxTrack = trackOf("sfx");
	const chime = frame.audio.card_sfx;
	let chimeSegment: string | undefined;
	if (frame.card && chime && sfxTrack && trackOf("card")) {
		const src = libraryFileOf(chime.library_id, library);
		if (src) {
			media.push({
				id: "card_sfx",
				track: sfxTrack,
				kind: "audio",
				file: copyIn(src, `media/audio/card-sfx${extname(src)}`),
			});
			chimeSegment = "seg_card_sfx";
		} else log(`  ${pair.id}: card chime ${chime.library_id} is missing`);
	}
	const screenTrack = trackOf("screen");
	const screens = screenTrack ? referenceScreens(pair, fixtures) : [];
	for (const s of screens)
		media.push({
			id: screenId(s),
			track: screenTrack as string,
			kind: "image",
			file: copyIn(
				s.file,
				`media/screens/${screenId(s).slice("screen_".length)}${extname(s.file)}`,
			),
		});
	await p(
		[
			"apply",
			"--label",
			"Media",
			JSON.stringify(
				// placeholders sit one after another until they are bound to words
				media.map((m, i) =>
					placeholder(m.id, m.track, m.kind, m.file, i * 1_000_000),
				),
			),
		],
		"media placeholders",
	);
	for (const m of media)
		await p(
			[
				"job",
				"media.probe",
				"--wait",
				"--params",
				JSON.stringify({ placeholder_id: `asset_${m.id}`, path: m.file }),
			],
			`media.probe ${m.id}`,
		);
	// a filled placeholder keeps its 1 s segment (media.probe proposes no length): the narration and the card chime
	// play their whole file. The BGM is cut to the end of the video below.
	const probed = (
		(await p(["show", "--doc"], "show --doc")) as { doc: VideoDocument }
	).doc;
	const lengths = media
		.filter((m) => m.kind === "audio" && m.id !== "bgm")
		.map((m) => {
			const segment = probed.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.id === `seg_${m.id}`);
			const asset = probed.assets.find((a) => a.id === segment?.asset_id);
			const us = asset?.props.duration_us;
			if (typeof us !== "number" || us <= 0)
				throw new PairError(`${m.file} has no duration after media.probe`);
			return {
				type: "segment.set_source",
				params: { segment_id: `seg_${m.id}`, in_us: 0, out_us: us },
			};
		});
	if (lengths.length > 0)
		await p(
			["apply", "--label", "Audio lengths", JSON.stringify(lengths)],
			"audio lengths",
		);

	// title, card and screens bound to the script words, then the reference word times (they move what is bound)
	const bind: unknown[] = [];
	if (doc.tracks.some((t) => t.id.startsWith("trk_title")))
		bind.push({
			type: "frame.set_title",
			params: {
				frame: pair.frame,
				style: pair.style,
				lines: pair.title ?? defaultTitle(pair.lines[0]?.text ?? ""),
				...(chimeSegment ? { sfx_segment_id: chimeSegment } : {}),
			},
		});
	const region = frame.regions.screen;
	const screenY = ((region.y + region.h / 2) / frame.canvas.height) * 2 - 1;
	const last = lines[lines.length - 1];
	const lastWords = splitWords(last?.text ?? "").length;
	screens.forEach((s, i) => {
		const next = screens[i + 1];
		const segment = `seg_${screenId(s)}`;
		bind.push(
			{
				type: "segment.set_transform",
				params: { segment_id: segment, props: { y: round(screenY, 6) } },
			},
			{
				type: "segment.set_anchors",
				params: {
					segment_id: segment,
					start: { word_id: `l${s.line + 1}.w${s.word}`, edge: "start" },
					end: next
						? { word_id: `l${next.line + 1}.w${next.word}`, edge: "start" }
						: {
								word_id: `${last?.id}.w${lastWords}`,
								edge: "end",
								offset_us: frame.title.tail_us,
							},
				},
			},
		);
	});
	if (bind.length > 0)
		await p(
			["apply", "--label", "Title and screens", JSON.stringify(bind)],
			"title and screens",
		);
	if (lines.length > 0)
		await p(
			[
				"apply",
				"--label",
				"Word times",
				JSON.stringify([
					{
						type: "script.set_word_times",
						params: { times: wordTimes(pair.lines) },
					},
				]),
			],
			"script.set_word_times",
		);
	if (lines.length > 0 && trackOf("subtitle"))
		await p(
			[
				"apply",
				"--label",
				"Subtitles",
				JSON.stringify([
					{
						type: "subtitles.build",
						params: { frame: pair.frame, style: pair.style },
					},
				]),
			],
			"subtitles",
		);
	if (media.some((m) => m.id === "bgm")) {
		const now = (
			(await p(["show", "--doc"], "show --doc")) as { doc: VideoDocument }
		).doc;
		const end = new Planner(now).duration;
		const volume = round(
			10 ** (-(pair.bgm?.under_db ?? frame.audio.bgm?.under_db ?? 14) / 20),
			4,
		);
		await p(
			[
				"apply",
				"--label",
				"BGM",
				JSON.stringify([
					{ type: "segment.move", params: { segment_id: "seg_bgm", at_us: 0 } },
					{
						type: "segment.set_source",
						params: { segment_id: "seg_bgm", in_us: 0, out_us: end },
					},
					{
						type: "segment.set_audio",
						params: {
							segment_id: "seg_bgm",
							props: { volume, fade_out_us: 1_000_000 },
						},
					},
				]),
			],
			"bgm",
		);
	}
	const diagram = await manimDiagram(pair, fixtures, project, p);
	if (diagram) log(`  ${pair.id}: ${diagram}`);
	log(
		`  ${pair.id}: built ${project} (${screens.length} screens, ${media.length} media${diagram ? ", a Manim diagram" : ""})`,
	);
	return project;
}

/** reference `norm` of resolve_cues.py: lower case without spaces and punctuation, how a cue names a unit. */
function cueNorm(s: string): string {
	return s.toLowerCase().replace(/[\s,.!?"'“”‘’/·:;()[\]-]/g, "");
}

/**
 * A reference cue expression (`script/cues.json`, packages/core/providers/visual/hyperframes/python/resolve_cues.py) as a current word anchor:
 * `L3:text`, `L3:text#2`, `L3:text|end`, each with an optional ` + 0.2` / ` - 0.05` in seconds. The line is the
 * pair's script line with that reference id (`lineIds`), the word the nth one whose text starts with `text` as reference matches
 * it. Other forms (numbers, `@scene`, earlier cues) have no word to bind to and are refused.
 */
export function referenceCueAnchor(
	expr: string,
	lineIds: string[],
	lines: ManifestLine[],
): { word_id: string; edge: "start" | "end"; offset_us: number } {
	const parts = expr.trim().split(/\s+([+-])\s+/);
	const m = /^([A-Za-z0-9_-]+):(.+?)(?:#(\d+))?(\|end)?$/.exec(
		parts[0]?.trim() ?? "",
	);
	if (!m)
		throw new PairError(
			`reference cue "${expr}" is not a word (L<n>:<text>); current cues bind to script words`,
		);
	const [, lineId, text, nth, end] = m;
	const i = lineIds.indexOf(lineId as string);
	const line = lines[i];
	if (i < 0 || !line)
		throw new PairError(`reference cue "${expr}": no script line ${lineId}`);
	const key = cueNorm(text as string);
	const hits = line.text
		.split(/\s+/)
		.filter(Boolean)
		.map((w, k) => ({ w, k }))
		.filter(({ w }) => cueNorm(w).startsWith(key));
	const hit = hits[Number(nth ?? 1) - 1];
	if (!hit)
		throw new PairError(
			`reference cue "${expr}": no word starting with "${text}"`,
		);
	let offset = 0;
	for (let k = 1; k + 1 < parts.length; k += 2)
		offset += (parts[k] === "+" ? 1 : -1) * Number(parts[k + 1]);
	if (!Number.isFinite(offset))
		throw new PairError(`reference cue "${expr}": the offset is not seconds`);
	return {
		word_id: `l${i + 1}.w${hit.k + 1}`,
		edge: end ? "end" : "start",
		offset_us: Math.round(offset * 1e6),
	};
}

/**
 * The pair's Manim diagram, when its reference project has `manim/scene.py` (manim-dark): the scene folder copied into the
 * current project, its reference cues (`script/cues.json`) as word anchors, and one `manim.render` job on the frame's screen
 * track from 0 to the end of the video. Returns a log line, or null for a pair without a diagram.
 */
async function manimDiagram(
	pair: ManifestPair,
	fixtures: string,
	project: string,
	p: (args: string[], what: string) => Promise<unknown>,
): Promise<string | null> {
	const reference = join(fixtures, pair.project);
	if (!existsSync(join(reference, "manim/scene.py"))) return null;
	const frame = findFrame(pair.frame);
	const track = frame?.tracks.find((t) => t.role === "screen")?.id;
	if (!track)
		throw new PairError(`frame ${pair.frame} has no screen track for Manim`);
	cpSync(join(reference, "manim"), join(project, "manim"), { recursive: true });
	const lineIds = (
		JSON.parse(readFileSync(join(reference, "script/lines.json"), "utf8")) as {
			lines: { id: string }[];
		}
	).lines.map((l) => l.id);
	const cueFile = join(reference, "script/cues.json");
	const referenceCues = existsSync(cueFile)
		? (JSON.parse(readFileSync(cueFile, "utf8")) as Record<
				string,
				Record<string, string>
			>)
		: {};
	const cues = Object.fromEntries(
		Object.entries(referenceCues).map(([group, keys]) => [
			group,
			Object.fromEntries(
				Object.entries(keys).map(([key, expr]) => [
					key,
					referenceCueAnchor(expr, lineIds, pair.lines),
				]),
			),
		]),
	);
	const answer = (await p(
		[
			"job",
			"manim.render",
			"--wait",
			"--params",
			JSON.stringify({ dir: "manim", track_id: track, cues }),
		],
		"manim.render",
	)) as {
		job?: {
			status?: string;
			result?: { frames?: number; late?: string[] };
			error?: string;
		};
	};
	const job = answer.job;
	if (job?.status !== "done")
		throw new PairError(
			`manim.render ${job?.status ?? "failed"}: ${(job?.error ?? "").slice(-300)}`,
		);
	const late = job.result?.late ?? [];
	return `Manim diagram ${job.result?.frames} frames, ${Object.values(cues).reduce((n, k) => n + Object.keys(k).length, 0)} cues${late.length ? `, late: ${late.join("; ")}` : ""}`;
}

/** Sets each named audio segment (`seg_<id>`) to play its whole file: media.probe leaves the 1 s placeholder length. */
async function playWhole(
	p: (args: string[], what: string) => Promise<unknown>,
	ids: string[],
	label: string,
): Promise<void> {
	const doc = (
		(await p(["show", "--doc"], "show --doc")) as { doc: VideoDocument }
	).doc;
	const sets = ids.map((id) => {
		const segment = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === `seg_${id}`);
		const us = doc.assets.find((x) => x.id === segment?.asset_id)?.props
			.duration_us;
		if (typeof us !== "number" || us <= 0)
			throw new PairError(`${id} has no duration after media.probe`);
		return {
			type: "segment.set_source",
			params: { segment_id: `seg_${id}`, in_us: 0, out_us: us },
		};
	});
	await p(["apply", "--label", label, JSON.stringify(sets)], label);
}

/**
 * Builds the current project of a pair whose frame is a composition frame (list-card). The same CLI steps as `buildPair`
 * for the narration, the music and the word times; there is no title, no subtitle track and no screen picture, because
 * the whole picture is the composition: the pair's reference input files (`script/list.json`, `script/lines.json`,
 * `assets/cards/`, the committed fixture of the reference project) go into the project where the frame's `inputs` say,
 * `composition.build` makes the composition folder from them and the measured word times, and `composition.render`
 * puts the clip on the composition track.
 */
async function buildCompositionPair(
	pair: ManifestPair,
	fixtures: string,
	dir: string,
	log: (l: string) => void,
	library: string[],
	frame: Frame & { composition: NonNullable<Frame["composition"]> },
): Promise<string> {
	const project = join(dir, "current");
	await must(
		["create", project, "--name", pair.id, "--frame", pair.frame],
		`create --frame ${pair.frame}`,
	);
	const p = (args: string[], what: string) =>
		must(["--project", project, ...args], what);
	if (!pair.narration)
		throw new PairError(`pair ${pair.id} has no narration file`);
	const narrationSrc = join(fixtures, pair.narration);
	if (!existsSync(narrationSrc))
		throw new PairError(`narration file ${pair.narration} is missing`);
	mkdirSync(join(project, "media/audio"), { recursive: true });
	const copyIn = (src: string, rel: string) => {
		copyFileSync(src, join(project, rel));
		return rel;
	};
	const lines = pair.lines.map((l, i) => ({ id: `l${i + 1}`, text: l.text }));
	await p(
		[
			"apply",
			"--label",
			"Script",
			JSON.stringify([{ type: "script.set", params: { lines } }]),
		],
		"script.set",
	);
	const doc = (
		(await p(["show", "--doc"], "show --doc")) as { doc: VideoDocument }
	).doc;
	const trackOf = (role: string) =>
		frame.tracks.find(
			(t) => t.role === role && doc.tracks.some((d) => d.id === t.id),
		)?.id;
	const narrationTrack = trackOf("narration");
	if (!narrationTrack)
		throw new PairError(`frame ${pair.frame} has no narration track`);
	const media: { id: string; track: string; kind: string; file: string }[] = [
		{
			id: "narration",
			track: narrationTrack,
			kind: "audio",
			file: copyIn(
				narrationSrc,
				`media/audio/narration${extname(narrationSrc)}`,
			),
		},
	];
	const bgmTrack = trackOf("bgm");
	if (pair.bgm && bgmTrack) {
		const src = libraryFile(pair.bgm.path, library);
		let file: string;
		if (src) {
			file = copyIn(src, `media/audio/bgm${extname(src)}`);
			log(`  ${pair.id}: BGM ${pair.bgm.path} from ${src}`);
		} else {
			file = "media/audio/bgm-tone.wav";
			await toneBed(join(project, file), referenceOf(pair).duration_s + 30);
			log(
				`  ${pair.id}: BGM ${pair.bgm.path} is not in ${library.join(" or ")}: a quiet generated tone bed stands in`,
			);
		}
		media.push({ id: "bgm", track: bgmTrack, kind: "audio", file });
	}
	await p(
		[
			"apply",
			"--label",
			"Media",
			JSON.stringify(
				media.map((m, i) =>
					placeholder(m.id, m.track, m.kind, m.file, i * 1_000_000),
				),
			),
		],
		"media placeholders",
	);
	for (const m of media)
		await p(
			[
				"job",
				"media.probe",
				"--wait",
				"--params",
				JSON.stringify({ placeholder_id: `asset_${m.id}`, path: m.file }),
			],
			`media.probe ${m.id}`,
		);
	// a filled placeholder keeps its 1 s segment: the narration plays its whole file (the BGM is cut below)
	await playWhole(p, ["narration"], "Audio lengths");
	await p(
		[
			"apply",
			"--label",
			"Word times",
			JSON.stringify([
				{
					type: "script.set_word_times",
					params: { times: wordTimes(pair.lines) },
				},
			]),
		],
		"script.set_word_times",
	);

	// the composition: the reference inputs of the pair, then build the folder and render the clip
	const reference = join(fixtures, pair.project);
	const inputs = frame.composition.inputs;
	if (!inputs)
		throw new PairError(`frame ${pair.frame} declares no composition inputs`);
	for (const rel of [inputs.list, inputs.lines]) {
		const from = join(reference, rel);
		if (!existsSync(from))
			throw new PairError(`the pair's reference input ${rel} is missing`);
		mkdirSync(dirname(join(project, rel)), { recursive: true });
		copyFileSync(from, join(project, rel));
	}
	if (!existsSync(join(reference, inputs.cards)))
		throw new PairError(
			`the pair's reference input ${inputs.cards} is missing`,
		);
	cpSync(join(reference, inputs.cards), join(project, inputs.cards), {
		recursive: true,
	});
	await p(
		["job", "composition.build", "--wait", "--params", "{}"],
		"composition.build",
	);
	// the sound effects the build baked (reference's list-card: events) go on the sfx track as one file from 0
	const sfxTrack = trackOf("sfx");
	if (sfxTrack) {
		const file = `${frame.composition.dir}/assets/audio/sfx.wav`;
		await p(
			[
				"apply",
				"--label",
				"Sound effects",
				JSON.stringify([placeholder("sfx", sfxTrack, "audio", file, 0)]),
			],
			"sfx placeholder",
		);
		await p(
			[
				"job",
				"media.probe",
				"--wait",
				"--params",
				JSON.stringify({ placeholder_id: "asset_sfx", path: file }),
			],
			"media.probe sfx",
		);
		await playWhole(p, ["sfx"], "Sound effect length");
	}
	const compositionTrack = trackOf("screen");
	await p(
		[
			"job",
			"composition.render",
			"--wait",
			"--params",
			JSON.stringify({
				dir: frame.composition.dir,
				entry: frame.composition.entry,
				track_id: compositionTrack,
				at_us: 0,
			}),
		],
		"composition.render",
	);
	if (media.some((m) => m.id === "bgm")) {
		const now = (
			(await p(["show", "--doc"], "show --doc")) as { doc: VideoDocument }
		).doc;
		const end = new Planner(now).duration;
		const volume = round(
			10 ** (-(pair.bgm?.under_db ?? frame.audio.bgm?.under_db ?? 14) / 20),
			4,
		);
		await p(
			[
				"apply",
				"--label",
				"BGM",
				JSON.stringify([
					{ type: "segment.move", params: { segment_id: "seg_bgm", at_us: 0 } },
					{
						type: "segment.set_source",
						params: { segment_id: "seg_bgm", in_us: 0, out_us: end },
					},
					{
						type: "segment.set_audio",
						params: {
							segment_id: "seg_bgm",
							props: { volume, fade_out_us: 1_000_000 },
						},
					},
				]),
			],
			"bgm",
		);
	}
	log(`  ${pair.id}: built ${project} (composition, ${media.length} media)`);
	return project;
}

// ---- frame sets ----

/** Frame index of a manifest time (row 0 writes t = k / fps rounded to 4 places). */
export function frameIndex(t: number, fps: number): number {
	return Math.round(t * fps);
}

/**
 * Frame k = frameIndex(t) of a constant-rate video for each time, as PNGs of width x height, scaled the way the
 * reference was (lanczos, like row 0's measure.py), in one decode. Selecting by index, not by `-ss t`, keeps a time
 * that was rounded up from reading the next frame.
 */
export async function frameSet(
	video: string,
	times: number[],
	fps: number,
	width: number,
	height: number,
	dir: string,
): Promise<string[]> {
	mkdirSync(dir, { recursive: true });
	const ks = times.map((t) => frameIndex(t, fps));
	const unique = [...new Set(ks)].sort((a, b) => a - b);
	const select = unique.map((k) => `eq(n\\,${k})`).join("+");
	const r = await run([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-i",
		video,
		"-vf",
		`select=${select},scale=${width}:${height}:flags=lanczos`,
		"-fps_mode",
		"passthrough",
		"-frames:v",
		String(unique.length),
		join(dir, "k%04d.png"),
	]);
	if (r.code !== 0)
		throw new ToolError(
			`reading frames of ${basename(video)} failed: ${lastLines(r.stderr)}`,
		);
	return ks.map((k) => {
		const file = join(
			dir,
			`k${String(unique.indexOf(k) + 1).padStart(4, "0")}.png`,
		);
		if (!existsSync(file))
			throw new ToolError(
				`${basename(video)} has no frame ${k} (t ${round(k / fps, 4)}s)`,
			);
		return file;
	});
}

/** Packs PNGs into a lossless RGB strip, frame k at k seconds, so tolerance.ts can compare sets of frames. */
export async function strip(pngs: string[], out: string): Promise<string> {
	mkdirSync(dirname(out), { recursive: true });
	const list = `${out}.txt`;
	await Bun.write(
		list,
		pngs
			.map((p) => `file '${p.replaceAll("'", "'\\''")}'\nduration 1\n`)
			.join("") +
			`file '${(pngs[pngs.length - 1] ?? "").replaceAll("'", "'\\''")}'\n`,
	);
	const r = await run([
		FFMPEG,
		"-hide_banner",
		"-v",
		"error",
		"-y",
		"-f",
		"concat",
		"-safe",
		"0",
		"-i",
		list,
		"-vf",
		"fps=1",
		"-frames:v",
		String(pngs.length),
		"-c:v",
		"ffv1",
		"-pix_fmt",
		"gbrp",
		out,
	]);
	if (r.code !== 0)
		throw new ToolError(`packing ${out} failed: ${lastLines(r.stderr)}`);
	return out;
}

/** Seek times that read frame k of a strip. */
export function stripTimes(n: number): number[] {
	return Array.from({ length: n }, (_, k) => k);
}

// ---- stable frames ----

/** AC-9's reference parity limits, from fixtures/template-tolerance.json (the only place they are written). */
export interface ParityLimits {
	/** A compared frame is at least this many frames from every change time. */
	guard_frames: number;
	/** Fewer stable frames than this and the pair cannot be judged. */
	min_stable_frames: number;
	reference: { max_mean_abs: number; min_ssim: number };
	/** The narration must sound in the current export (lib/audible-span.ts). */
	audio: AudioLimits;
}

export function loadLimits(file = LIMITS_FILE): ParityLimits {
	return JSON.parse(readFileSync(file, "utf8")) as ParityLimits;
}

export interface Changes {
	/** Times (s) where what is on screen changes. */
	times: number[];
	/** Spans (s) where something on screen moves (segments with keyframes, such as the title card). */
	moving: [number, number][];
}

/**
 * Where the current document changes: every visible visual segment's start and end (cuts, the title card's end, subtitle
 * chunk edges, screen changes) and the spans of segments that animate (keyframes).
 */
export function documentChanges(doc: VideoDocument): Changes {
	const times = new Set<number>();
	const moving: [number, number][] = [];
	for (const t of doc.tracks) {
		if (t.type !== "visual" || t.hidden) continue;
		for (const s of t.segments) {
			const a = s.at_us / 1e6;
			const b = (s.at_us + s.duration_us) / 1e6;
			times.add(a);
			times.add(b);
			if (Object.values(s.keyframes ?? {}).some((k) => k.length > 0))
				moving.push([a, b]);
		}
	}
	return { times: [...times].sort((x, y) => x - y), moving };
}

/**
 * Where the reference changes, from the manifest: each line's start and end and its first word's start and last
 * word's end (reference cuts screens and subtitles on them), and the reference title card's end when the pair's project has one.
 */
export function referenceChanges(
	pair: ManifestPair,
	fixtures?: string,
): number[] {
	const times = new Set<number>();
	for (const l of pair.lines) {
		times.add(l.start_s);
		times.add(l.end_s);
		const first = l.words?.[0];
		const lastWord = l.words?.[l.words.length - 1];
		if (first) times.add(first.start_s);
		if (lastWord) times.add(lastWord.end_s);
	}
	const card = fixtures
		? join(fixtures, pair.project, "assets/visual/title_card.json")
		: "";
	if (card && existsSync(card)) {
		const dur = (JSON.parse(readFileSync(card, "utf8")) as { dur?: unknown })
			.dur;
		if (typeof dur === "number") times.add(dur);
	}
	return [...times].sort((a, b) => a - b);
}

/** The reference frames at least `guardFrames` frames from every change time and outside every moving span. */
export function stableFrames(
	frames: ReferenceFrame[],
	changes: Changes,
	fps: number,
	guardFrames: number,
): ReferenceFrame[] {
	const guard = guardFrames / fps - 1e-6;
	return frames.filter(
		(f) =>
			changes.times.every((c) => Math.abs(f.t - c) >= guard) &&
			changes.moving.every(([a, b]) => f.t < a - guard || f.t > b + guard),
	);
}

/**
 * The broken control "another style's reference": a manifest pair of the same frame (else any other pair) with
 * reference frames, and for each time its reference frame nearest that time.
 */
export function otherStyleFrames(
	pair: ManifestPair,
	pairs: ManifestPair[],
	times: number[],
	fixtures: string,
): { id: string; pngs: string[] } | null {
	const others = pairs.filter(
		(o) => o.id !== pair.id && o.status === "ok" && o.reference?.frames?.length,
	);
	const other =
		others.find((o) => o.frame === pair.frame && o.style !== pair.style) ??
		others.find((o) => o.style !== pair.style);
	if (!other) return null;
	const pngs = times.map((t) => {
		const frames = referenceOf(other).frames;
		let best = frames[0] as ReferenceFrame;
		for (const f of frames)
			if (Math.abs(f.t - t) < Math.abs(best.t - t)) best = f;
		return join(fixtures, best.png);
	});
	return { id: other.id, pngs };
}

// ---- frames vs the reference ----

export interface CurrentNoise {
	ok: boolean;
	problems: string[];
	report: ToleranceReport;
	line: string;
}

/**
 * The goal current tolerance method on the current side only: the export twice is the noise, broken exports (one frame late,
 * 2 px shift) must fall outside it, and the measured tolerance must not be looser than AC-3's PSNR floor.
 * Frame sets are compared as lossless strips.
 */
export async function checkCurrentNoise(o: {
	exports: [string[], string[]];
	controls: Record<string, string[]>;
	work: string;
}): Promise<CurrentNoise> {
	const strips: Record<string, string> = {
		"export-1": await strip(o.exports[0], join(o.work, "export-1.mkv")),
		"export-2": await strip(o.exports[1], join(o.work, "export-2.mkv")),
	};
	for (const [name, set] of Object.entries(o.controls))
		strips[`${name}-1`] = await strip(set, join(o.work, `control-${name}.mkv`));
	const report = await measureTolerance({
		generate: async (variant, n) => {
			const f = strips[`${variant}-${n}`];
			if (!f) throw new ToolError(`no strip for ${variant}#${n}`);
			return f;
		},
		ext: "mkv",
		timestampsSec: stripTimes(o.exports[0].length),
		base: "export",
		equivalent: [],
		controls: Object.keys(o.controls),
	});
	const problems: string[] = [];
	const t = report.tolerance;
	if (t.minPsnr < MIN_PSNR_FLOOR_DB)
		problems.push(
			`the current export is not the same twice: min PSNR ${report.noise.minPsnr} dB makes the tolerance PSNR >= ${t.minPsnr} dB, looser than the ${MIN_PSNR_FLOOR_DB} dB floor`,
		);
	if (report.acceptedControls.length > 0)
		problems.push(
			`broken exports inside the current tolerance: ${report.acceptedControls.join(", ")}`,
		);
	const ctl = report.pairs.filter((p) => p.role === "control");
	return {
		ok: problems.length === 0,
		problems,
		report,
		line: `current twice tolerance PSNR >= ${t.minPsnr} dB (floor ${MIN_PSNR_FLOOR_DB}), broken exports ${ctl.filter((p) => !p.withinTolerance).length}/${ctl.length} rejected`,
	};
}

export interface ParityPair {
	name: string;
	role: "reference vs current" | "control";
	summary: DiffSummary;
	frames: FrameMetrics[];
	within: boolean;
}

export interface ReferenceParity {
	ok: boolean;
	problems: string[];
	pairs: ParityPair[];
	line: string;
}

export function withinParity(s: DiffSummary, l: ParityLimits): boolean {
	return (
		s.maxMeanAbs <= l.reference.max_mean_abs &&
		s.minSsim >= l.reference.min_ssim
	);
}

/**
 * Layout parity with the reference at stable frames: reference vs each current export must stay within the limits of the data
 * file (worst frame mean abs and SSIM), and another style's reference (the broken control) must fall outside them.
 * PSNR is not judged here: reference and current differ in motion and timing details that PSNR punishes (row 0: 15.7 dB at best).
 */
export async function checkReferenceParity(o: {
	times: number[];
	reference: string[];
	exports: string[][];
	otherStyle: { id: string; pngs: string[] } | null;
	limits: ParityLimits;
	work: string;
}): Promise<ReferenceParity> {
	const problems: string[] = [];
	const l = o.limits;
	if (o.times.length < l.min_stable_frames)
		problems.push(
			`only ${o.times.length} stable reference frames (>= ${l.guard_frames} frames from every change), need ${l.min_stable_frames}`,
		);
	if (o.times.length === 0)
		return { ok: false, problems, pairs: [], line: "no stable frames" };
	const ref = await strip(o.reference, join(o.work, "reference.mkv"));
	const at = stripTimes(o.times.length);
	const pairs: ParityPair[] = [];
	const measure = async (
		name: string,
		role: ParityPair["role"],
		set: string[],
	) => {
		const s = await strip(set, join(o.work, `${name}.mkv`));
		const d = await frameDiff(ref, s, at);
		const frames = d.frames.map((f, k) => ({
			...f,
			atSec: o.times[k] as number,
		}));
		pairs.push({
			name,
			role,
			summary: d.summary,
			frames,
			within: withinParity(d.summary, l),
		});
	};
	for (const [k, set] of o.exports.entries())
		await measure(`current-export-${k + 1}`, "reference vs current", set);
	if (o.otherStyle)
		await measure(
			`other-style-${o.otherStyle.id}`,
			"control",
			o.otherStyle.pngs,
		);
	else problems.push("no other style's reference to use as the broken control");
	const worstAt = (p: ParityPair) => {
		const f = p.frames.reduce((a, b) =>
			b.meanAbs - b.ssim * 100 > a.meanAbs - a.ssim * 100 ? b : a,
		);
		return round(f.atSec, 4);
	};
	for (const p of pairs) {
		if (p.role === "reference vs current" && !p.within)
			problems.push(
				`frames differ from the reference at stable frames (${p.name}): max mean abs ${p.summary.maxMeanAbs} (<= ${l.reference.max_mean_abs}), min SSIM ${p.summary.minSsim} (>= ${l.reference.min_ssim}), worst at ${worstAt(p)}s`,
			);
		if (p.role === "control" && p.within)
			problems.push(
				`the broken control ${p.name} is inside the reference limits (max mean abs ${p.summary.maxMeanAbs}, min SSIM ${p.summary.minSsim}): they cannot tell another style from this one`,
			);
	}
	const current = pairs.filter((p) => p.role === "reference vs current");
	const worst = (k: "maxMeanAbs" | "minSsim") =>
		k === "maxMeanAbs"
			? Math.max(...current.map((p) => p.summary.maxMeanAbs))
			: Math.min(...current.map((p) => p.summary.minSsim));
	const ctl = pairs.find((p) => p.role === "control");
	return {
		ok: problems.length === 0,
		problems,
		pairs,
		line: `${o.times.length} stable frames vs reference max mean abs ${worst("maxMeanAbs")} / min SSIM ${worst("minSsim")} (limits ${l.reference.max_mean_abs} / ${l.reference.min_ssim})${ctl ? `, other style ${ctl.within ? "inside" : "outside"} (${ctl.summary.maxMeanAbs} / ${ctl.summary.minSsim})` : ""}`,
	};
}

// ---- one pair ----

export interface PairResult {
	id: string;
	ok: boolean;
	problems: string[];
	line: string;
	seconds: number;
}

async function exportOnce(project: string, name: string): Promise<string> {
	const r = await cli([
		"--project",
		project,
		"export",
		"--skip-stage-check",
		"--out",
		`exports/${name}.mp4`,
		"--wait",
	]);
	const job = (
		r.json as { job?: { status?: string; result?: { file?: string } } }
	)?.job;
	if (!r.ok || job?.status !== "done" || !job.result?.file)
		throw new PairError(`export failed: ${r.text.slice(-200)}`);
	return job.result.file;
}

export async function checkPair(
	pair: ManifestPair,
	fixtures: string,
	work: string,
	log: (l: string) => void,
	ctx: { pairs: ManifestPair[]; limits: ParityLimits },
): Promise<PairResult> {
	const t0 = performance.now();
	const dir = join(work, pair.id);
	const done = (problems: string[], line = ""): PairResult => ({
		id: pair.id,
		ok: problems.length === 0,
		problems,
		line,
		seconds: round((performance.now() - t0) / 1000, 1),
	});
	try {
		if (pair.status !== "ok")
			return done([
				`the reference render failed (${pair.error ?? pair.status})`,
			]);
		const project = await buildPair(pair, fixtures, dir, log);
		const problems: string[] = [];
		const doc = (
			(await must(["--project", project, "show", "--doc"], "show --doc")) as {
				doc: VideoDocument;
			}
		).doc;
		const fps = doc.canvas.fps.num / doc.canvas.fps.den;
		const docSec = new Planner(doc).duration / 1e6;
		const exports = [
			await exportOnce(project, "ac9-export-1"),
			await exportOnce(project, "ac9-export-2"),
		] as [string, string];
		const media = await probeMedia(exports[0]);
		problems.push(
			...checkExpectations(media, {
				size: SHORTS_SIZE,
				audio: true,
				durationSec: docSec,
				withinFrames: 1,
			}),
			...checkExpectations(media, {
				durationSec: docSec,
				withinFrames: 1,
				durationOf: "video",
			}),
		);
		if (
			media.audioDurationSec === null ||
			Math.abs(media.audioDurationSec - docSec) > 1 / fps + 1e-9
		)
			problems.push(
				`audio duration ${media.audioDurationSec}s is not within one frame of ${docSec}s`,
			);
		const peak = Math.max(...(await Promise.all(exports.map(truePeakDbtp))));
		if (peak > DEFAULT_CEILING_DBTP)
			problems.push(
				`true peak ${peak} dBTP is above ${DEFAULT_CEILING_DBTP} dBTP`,
			);
		// the narration is in the export wherever it speaks (row 54: a 1 s narration segment passed the checks above);
		// a pair without narration (music and effects only) has nothing to hear
		const audible = pair.narration
			? await checkAudibleSpan(
					exports[0],
					join(fixtures, pair.narration),
					ctx.limits.audio,
				)
			: { ok: true, line: "no narration" };
		log(`  ${pair.id}: ${audible.line}`);
		if (!audible.ok) problems.push(audible.line);
		const checked = await cli([
			"--project",
			project,
			"style",
			"check",
			"--style",
			pair.style,
		]);
		if (!checked.ok) {
			const answer = checked.json as {
				report?: { checks?: { id: string; ok: boolean; level?: string }[] };
				error?: { code?: string; message?: string };
			};
			const failed = answer?.report?.checks
				?.filter((c) => !c.ok && c.level !== "warn")
				.map((c) => c.id);
			problems.push(
				failed?.length
					? `style check (style check --style ${pair.style}) failed: ${failed.join(", ")}`
					: `style check could not run: ${answer?.error?.code ?? ""} ${(answer?.error?.message ?? checked.text).slice(0, 160)}`,
			);
		}

		// frames
		const ref = referenceOf(pair);
		// a reference time past the current export's last frame cannot be compared: that is a length difference
		const frames = Math.floor(docSec * fps + 1e-6);
		const inside = ref.frames.filter((f) => frameIndex(f.t, fps) < frames);
		if (inside.length < ref.frames.length)
			problems.push(
				`${ref.frames.length - inside.length} reference frames are past the current export's end (current ${round(docSec, 3)}s, reference ${ref.duration_s}s)`,
			);
		const currentChanges = documentChanges(doc);
		const stable = stableFrames(
			inside,
			{
				times: [...currentChanges.times, ...referenceChanges(pair, fixtures)],
				moving: currentChanges.moving,
			},
			fps,
			ctx.limits.guard_frames,
		);
		log(
			`  ${pair.id}: ${stable.length}/${ref.frames.length} reference frames are stable (${stable.map((f) => f.t).join(", ")})`,
		);
		const times = stable.map((f) => f.t);
		const refPngs = stable.map((f) => join(fixtures, f.png));
		const missing = refPngs.filter((f) => !existsSync(f));
		if (missing.length)
			throw new PairError(`reference frames missing: ${missing[0]}`);
		const size = await probeMedia(
			join(fixtures, (ref.frames[0] as ReferenceFrame).png),
		);
		const w = size.width ?? 1080;
		const h = size.height ?? 1920;
		// the current side: the stable times and the frames around changes, where a one-frame-late export shows
		const currentTimes = [
			...new Set([
				...times.map((t) => frameIndex(t, fps)),
				...changeFrames(doc, frames, fps, 6),
			]),
		]
			.sort((a, b) => a - b)
			.map((k) => k / fps);
		if (currentTimes.length === 0)
			return done(
				[...problems, "no reference frame and no change to compare"],
				`${media.width}x${media.height}, ${round(docSec, 2)}s`,
			);
		const pick = (set: string[]) =>
			times.map(
				(t) => set[currentTimes.indexOf(frameIndex(t, fps) / fps)] as string,
			);
		const sources = exportSources(doc, (m) => projectFile(project, m));
		const fonts = fontDirs(project);
		const controls: Record<string, string[]> = {};
		for (const [name, faults] of Object.entries({
			late: { late_frames: 1 },
			shift: { shift_x: 2 },
		})) {
			const out = join(dir, `control-${name}.mp4`);
			await exportVideo({
				doc,
				settings: DEFAULT_EXPORT_SETTINGS,
				sources,
				fontDirs: fonts,
				out,
				workDir: join(dir, `render-control-${name}`),
				faults,
			});
			controls[name] = await frameSet(
				out,
				currentTimes,
				fps,
				w,
				h,
				join(dir, `frames-${name}`),
			);
		}
		const exported = [
			await frameSet(
				exports[0],
				currentTimes,
				fps,
				w,
				h,
				join(dir, "frames-export-1"),
			),
			await frameSet(
				exports[1],
				currentTimes,
				fps,
				w,
				h,
				join(dir, "frames-export-2"),
			),
		] as [string[], string[]];
		const noise = await checkCurrentNoise({
			exports: exported,
			controls,
			work: join(dir, "strips-current"),
		});
		for (const p of noise.report.pairs)
			log(
				`  ${pair.id} ${p.role.padEnd(16)} ${p.name.padEnd(26)} PSNR ${p.summary.minPsnr} SSIM ${p.summary.minSsim} mean abs ${p.summary.maxMeanAbs} -> ${p.withinTolerance ? "within" : "outside"}`,
			);
		const parity = await checkReferenceParity({
			times,
			reference: refPngs,
			exports: exported.map(pick),
			otherStyle: otherStyleFrames(pair, ctx.pairs, times, fixtures),
			limits: ctx.limits,
			work: join(dir, "strips-reference"),
		});
		for (const p of parity.pairs)
			log(
				`  ${pair.id} ${p.role.padEnd(16)} ${p.name.padEnd(40)} max mean abs ${p.summary.maxMeanAbs} min SSIM ${p.summary.minSsim} (PSNR ${p.summary.minPsnr}) -> ${p.within ? "within" : "outside"} the reference limits; per frame ${p.frames.map((f) => `${round(f.atSec, 4)}s ${f.meanAbs}/${f.ssim}`).join(", ")}`,
			);
		problems.push(...noise.problems, ...parity.problems);
		return done(
			problems,
			`${media.width}x${media.height}, ${round(docSec, 2)}s, true peak ${peak} dBTP, ${audible.line}, ${parity.line}; ${noise.line}`,
		);
	} catch (e) {
		if (e instanceof PairError) return done([e.message]);
		throw e;
	}
}

/** Runs `work` over `items`, at most `jobs` at a time, keeping the order of the results. */
export async function pool<T, R>(
	items: T[],
	jobs: number,
	work: (item: T) => Promise<R>,
): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	const lanes = Array.from(
		{ length: Math.max(1, Math.min(jobs, items.length)) },
		async () => {
			while (next < items.length) {
				const i = next++;
				out[i] = await work(items[i] as T);
			}
		},
	);
	await Promise.all(lanes);
	return out;
}

export function summarize(
	catalog: string[],
	manifest: string[],
	pairs: PairResult[],
	total: number,
	want?: ExpectedCatalog,
): { ok: boolean; line: string } {
	const ok = pairs.filter((p) => p.ok).length;
	const first = [
		...catalog,
		...manifest,
		...pairs.filter((p) => !p.ok).map((p) => `${p.id}: ${p.problems[0]}`),
	][0];
	const all =
		catalog.length === 0 && manifest.length === 0 && ok === total && total > 0;
	return {
		ok: all,
		line: all
			? `${ok}/${total} pairs ok (${want ? `${want.frames.length} frames, ${want.styles.length} script styles; ` : ""}ffprobe, true peak, style check, frames vs reference within the measured tolerance)`
			: total === 0
				? `no pairs checked; first failure: ${first ?? "the manifest has no pairs"}`
				: `${ok}/${total} pairs ok; first failure: ${first ?? "none"}`,
	};
}

if (import.meta.main) {
	try {
		const { values } = parseArgs({
			args: Bun.argv.slice(2),
			options: {
				work: { type: "string" },
				manifest: { type: "string" },
				jobs: { type: "string" },
				only: { type: "string" },
			},
		});
		if (!values.work)
			throw new ToolError(
				"usage: template-check.ts --work <dir> [--manifest <file>] [--jobs N] [--only a,b]",
			);
		const work = resolve(values.work);
		mkdirSync(work, { recursive: true });
		const log = (l: string) => console.error(l);
		const want = JSON.parse(
			readFileSync(CATALOG_FILE, "utf8"),
		) as ExpectedCatalog;

		// 1. catalog through the CLI
		const answer = await cli(["templates", "list"]);
		if (!answer.ok)
			throw new ToolError(`templates failed: ${answer.text.slice(-200)}`);
		const catalog = parseCatalog(answer.json);
		const catProblems = catalogProblems(catalog, want);
		log(
			`catalog: ${catalog.frames.length} frames (${catalog.frames.join(", ")}), ${catalog.styles.length} script styles (${catalog.styles.map((s) => s.id).join(", ")})`,
		);
		for (const p of catProblems) log(`problem: ${p}`);

		// 2. manifest
		const manifestFile = resolve(values.manifest ?? MANIFEST_FILE);
		let manifest: Manifest;
		try {
			manifest = loadManifest(manifestFile);
		} catch (e) {
			if (!(e instanceof ToolError)) throw e;
			const s = summarize([...catProblems, e.message], [], [], 0);
			console.log(s.line);
			process.exit(1);
		}
		const manProblems = manifestProblems(manifest, want, catalog);
		for (const p of manProblems) log(`problem: ${p}`);

		// 3, 4. pairs
		const only = values.only ? new Set(values.only.split(",")) : null;
		const pairs = manifest.pairs.filter(
			(p) => p.status === "ok" && (!only || only.has(p.id)),
		);
		const jobs = Number(values.jobs ?? process.env.FISHCUT_AC9_JOBS ?? 2);
		const fixtures = dirname(manifestFile);
		const limits = loadLimits();
		const t0 = performance.now();
		const results = await pool(pairs, jobs, async (pair) => {
			log(`pair ${pair.id}: start`);
			const r = await checkPair(pair, fixtures, work, log, {
				pairs: manifest.pairs,
				limits,
			});
			log(
				`pair ${pair.id}: ${r.ok ? "ok" : "FAIL"} in ${r.seconds}s ${r.line}${r.problems.map((p) => `\n  problem: ${p}`).join("")}`,
			);
			return r;
		});
		log(
			`${results.length} pairs in ${round((performance.now() - t0) / 1000, 1)}s with ${jobs} at a time`,
		);
		const s = summarize(
			catProblems,
			manProblems,
			results,
			// a `sample` pair is not compared with a reference render, so it is not one of the pairs AC-9 counts
			only
				? pairs.length
				: manifest.pairs.filter((p) => p.status !== "sample").length,
			want,
		);
		console.log(s.line);
		process.exit(s.ok ? 0 : 1);
	} catch (e) {
		console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
		console.log(
			`AC-9 check could not run: ${e instanceof Error ? e.message : String(e)}`,
		);
		process.exit(2);
	}
}
