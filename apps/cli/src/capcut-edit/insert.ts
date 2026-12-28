// `capcut insert <draft> (--clip <file> | --hf <composition dir> | --three <composition dir>) --at <time> ...`
// (goal capcut-render row 16, AC-5): a generated picture clip becomes a video 조각 on a new (or an existing) video
// track of a CapCut draft. The clip is copied into the draft (`Resources/fishcut-clips/`), so the draft carries what it
// plays. Transparent clips (HyperFrames and three.js renders with alpha) go in as ProRes 4444 `.mov` files; the draft
// itself needs no alpha field, CapCut reads the channel from the file. The same write rules as the edit commands apply
// (engine.ts: `--out`, `--in-place` with a backup, refusal while CapCut has the draft open, `--dry-run`, read back).

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { draftPath } from "@fishcut/core/capcut/readable-media";
import {
	FFMPEG,
	FFPROBE,
	ffmpegMissing,
	shownSize,
} from "@fishcut/core/ffmpeg";
import { sha256FileSync } from "@fishcut/core/file-hash";
import { CLI, capcutFailure, failure } from "../client.ts";
import { type HfOptions, hfCall } from "../hf.ts";
import { addCommands, seedOfNew } from "./add.ts";
import {
	applyEdit,
	type EditFlags,
	type EditResult,
	openDraft,
	planWrite,
	preflight,
} from "./engine.ts";
import { parseTime } from "./units.ts";

export const CLIP_DIR = "Resources/fishcut-clips";
const KEEP_EXTENSIONS = new Set([".mp4", ".mov", ".m4v"]);

export interface ClipFacts {
	readonly width: number;
	readonly height: number;
	/** Microseconds. */
	readonly durationUs: number;
	readonly hasAudio: boolean;
	readonly hasAlpha: boolean;
	readonly codec: string;
}

export interface ProbeStream {
	codec_type?: string;
	codec_name?: string;
	width?: number;
	height?: number;
	duration?: string;
	pix_fmt?: string;
	color_transfer?: string;
	r_frame_rate?: string;
	nb_frames?: string;
	tags?: { [k: string]: string };
	/** What ffprobe lists besides the picture: the Display Matrix of a phone clip stored sideways (#1882). */
	side_data_list?: { side_data_type?: string; rotation?: number }[];
}

export interface ProbeResult {
	streams?: ProbeStream[];
	/** Length of the whole file as ffprobe gives it (a string, in seconds), when it does. */
	containerSeconds?: string;
}

/** The streams and length of a media file as the pinned ffprobe reports them. */
export function ffprobeJson(file: string): ProbeResult {
	const missing = ffmpegMissing();
	if (missing) throw failure("not_found", missing, { next: ["check"] });
	const r = spawnSync(
		FFPROBE,
		[
			"-v",
			"error",
			"-show_streams",
			"-show_format",
			"-of",
			"json",
			`file:${file}`,
		],
		{ encoding: "utf8", timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
	);
	if (r.status !== 0)
		throw capcutFailure("bad_request", `ffprobe cannot read ${file} as media`);
	const j = JSON.parse(r.stdout) as {
		streams?: ProbeStream[];
		format?: { duration?: string };
	};
	return {
		...(j.streams ? { streams: j.streams } : {}),
		...(j.format?.duration === undefined
			? {}
			: { containerSeconds: j.format.duration }),
	};
}

/**
 * What the pinned ffprobe says about a picture file (width, height, length, sound, alpha). The size is the SHOWN one:
 * a phone clip stored 3840x2160 with a display matrix of a quarter turn is 2160x3840, as CapCut records it (#1882).
 */
export function probeClip(file: string): ClipFacts {
	const j = ffprobeJson(file);
	const v = (j.streams ?? []).find((s) => s.codec_type === "video");
	const size = v && shownSize(v);
	if (!v || !size)
		throw capcutFailure("bad_request", `${file} has no picture stream`);
	const seconds = Number(v.duration ?? j.containerSeconds ?? "");
	if (!(seconds > 0))
		throw capcutFailure(
			"bad_request",
			`${file} has no length (a still picture?)`,
		);
	const alphaTag = v.tags?.alpha_mode === "1" || v.tags?.ALPHA_MODE === "1";
	const alphaFmt = /^(yuva|rgba|bgra|argb|abgr|gbrap|ya)/.test(v.pix_fmt ?? "");
	return {
		width: size.width,
		height: size.height,
		durationUs: Math.round(seconds * 1_000_000),
		hasAudio: (j.streams ?? []).some((s) => s.codec_type === "audio"),
		hasAlpha: alphaTag || alphaFmt,
		codec: v.codec_name ?? "",
	};
}

function run(
	command: readonly string[],
	cwd: string,
	what: string,
	env?: NodeJS.ProcessEnv,
): void {
	const [bin, ...args] = command;
	const r = spawnSync(bin as string, args, {
		cwd,
		...(env ? { env } : {}),
		encoding: "utf8",
		timeout: 20 * 60_000,
		maxBuffer: 16 * 1024 * 1024,
	});
	if (r.status !== 0)
		throw capcutFailure(
			"internal",
			`${what} failed (exit ${r.status}): ${(r.stderr || r.stdout || "").trim().split("\n").slice(-4).join(" | ")}`,
		);
}

export type AlphaFormat = "mov" | "webm";

/**
 * A file CapCut can take. mp4, mov and m4v without alpha stay as they are, and so does a clip that already has the
 * asked alpha format. Anything else is converted: alpha becomes ProRes 4444 `.mov` (the default: CapCut's bundled
 * decoder lists `prores` and its alpha pixel formats) or VP9 alpha `.webm` (`--alpha-format webm`). Fishcut derives
 * playable media from both. Video without alpha becomes H.264 `.mp4`. VP9 alpha is decoded by libvpx because
 * ffmpeg's native VP9 decoder drops the channel.
 */
export function normalizeClip(
	file: string,
	facts: ClipFacts,
	workDir: string,
	alphaFormat: AlphaFormat = "mov",
): { file: string; converted: boolean; facts: ClipFacts } {
	const ext = extname(file).toLowerCase();
	const stem = basename(file, extname(file));
	const alreadyAlpha =
		facts.hasAlpha &&
		((alphaFormat === "mov" && ext === ".mov" && facts.codec === "prores") ||
			(alphaFormat === "webm" && ext === ".webm" && facts.codec === "vp9"));
	const keep = facts.hasAlpha ? alreadyAlpha : KEEP_EXTENSIONS.has(ext);
	if (keep) return { file, converted: false, facts };
	const decoder =
		facts.hasAlpha && (facts.codec === "vp9" || facts.codec === "vp8")
			? ["-c:v", facts.codec === "vp9" ? "libvpx-vp9" : "libvpx"]
			: [];
	const outExt = facts.hasAlpha ? alphaFormat : "mp4";
	const out = join(workDir, `${stem}.${outExt}`);
	const audio = (codec: string, rate: string[]) =>
		facts.hasAudio ? ["-c:a", codec, ...rate] : ["-an"];
	const encode = !facts.hasAlpha
		? [
				"-c:v",
				"libx264",
				"-crf",
				"15",
				"-preset",
				"medium",
				"-pix_fmt",
				"yuv420p",
				...audio("aac", ["-b:a", "192k"]),
			]
		: alphaFormat === "mov"
			? [
					"-c:v",
					"prores_ks",
					"-profile:v",
					"4444",
					"-pix_fmt",
					"yuva444p10le",
					"-vendor",
					"apl0",
					...audio("pcm_s16le", []),
				]
			: [
					"-c:v",
					"libvpx-vp9",
					"-pix_fmt",
					"yuva420p",
					"-crf",
					"18",
					"-b:v",
					"0",
					"-auto-alt-ref",
					"0",
					...audio("libopus", ["-b:a", "128k"]),
				];
	run(
		[FFMPEG, "-y", "-v", "error", ...decoder, "-i", file, ...encode, out],
		workDir,
		"ffmpeg conversion",
	);
	return { file: out, converted: true, facts: probeClip(out) };
}

/**
 * Renders a HyperFrames composition folder the way `fishcut hf render` does (hfCall: the data folder's pinned
 * HyperFrames, its environment and the pinned ffmpeg), in fishcut.app and a checkout alike. `hf` names the data folder
 * (`--data-dir`) and, in tests, a runtime file whose binary is a fake. The work folder is the render's own folder, so
 * nothing is written into the program folder (in fishcut.app the signed app).
 */
export function renderComposition(
	dir: string,
	workDir: string,
	options: { opaque: boolean; label: string; hf?: HfOptions },
): string {
	if (!existsSync(join(dir, "index.html")))
		throw capcutFailure(
			"not_found",
			`${dir} has no index.html (a HyperFrames composition folder)`,
		);
	const ext = options.opaque ? "mp4" : "mov";
	const out = join(workDir, `${options.label}.${ext}`);
	const call = hfCall(
		["render", dir, `--format=${ext}`, "--output", out, "--quiet"],
		workDir,
		options.hf,
	);
	run(call.argv, workDir, `${CLI} hf render`, call.env);
	if (!existsSync(out))
		throw capcutFailure("internal", `${CLI} hf render wrote no ${out}`);
	return out;
}

/** A three.js composition is a HyperFrames page that loads three.js; refuse a folder that does not. */
export function usesThree(dir: string): boolean {
	const seen = (d: string, depth: number): boolean => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, e.name);
			if (e.isDirectory()) {
				if (depth < 3 && e.name !== "node_modules" && seen(p, depth + 1))
					return true;
			} else if (
				/\.(html|js|mjs)$/.test(e.name) &&
				statSync(p).size < 4_000_000
			) {
				if (
					/\bTHREE\b|three(\.min)?\.js|from\s+['"]three['"]/.test(
						readFileSync(p, "utf8"),
					)
				)
					return true;
			}
		}
		return false;
	};
	return seen(dir, 0);
}

/** `1s-3s` -> [1000000, 3000000]. */
export function parseRange(input: string): [number, number] {
	const m = /^([^-]+)-([^-]+)$/.exec(input.trim());
	if (!m)
		throw capcutFailure(
			"usage",
			`--range takes IN-OUT with units, like 1s-3s, not "${input}"`,
		);
	return [
		parseTime(m[1] as string, "--range"),
		parseTime(m[2] as string, "--range"),
	];
}

export interface InsertArgs {
	readonly clip?: string | undefined;
	readonly hf?: string | undefined;
	readonly three?: string | undefined;
	readonly opaque?: boolean | undefined;
	readonly alphaFormat?: string | undefined;
	readonly at?: string | undefined;
	readonly duration?: string | undefined;
	readonly range?: string | undefined;
	readonly track?: string | undefined;
}

export async function runInsertCommand(
	draftInput: string,
	args: InsertArgs,
	flags: EditFlags,
): Promise<EditResult> {
	const cwd = flags.cwd ?? process.cwd();
	const sources = [args.clip, args.hf, args.three].filter(
		(x) => x !== undefined,
	);
	if (sources.length !== 1)
		throw capcutFailure(
			"usage",
			"give exactly one of --clip <file>, --hf <composition dir>, --three <composition dir>",
		);
	if (args.at === undefined)
		throw capcutFailure(
			"usage",
			"--at <time> is required (a time with a unit, like 2s)",
		);
	if (args.range !== undefined && args.duration !== undefined)
		throw capcutFailure("usage", "give --range or --duration, not both");
	const atUs = parseTime(args.at, "--at");
	const work = mkdtempSync(join(tmpdir(), "fishcut-capcut-insert-"));
	try {
		const { root, draft } = openDraft(draftInput, cwd);
		const where = planWrite(root, flags);

		// 1. the clip file
		const userFile = (p: string) => (p.startsWith("/") ? p : join(cwd, p));
		let source: string;
		let label: string;
		if (args.clip !== undefined) {
			source = userFile(args.clip);
			label = basename(source, extname(source));
			if (!existsSync(source) || !statSync(source).isFile())
				throw capcutFailure("not_found", `--clip ${source} is not a file`);
		} else {
			const dir = userFile((args.hf ?? args.three) as string);
			if (args.three !== undefined && !usesThree(dir))
				throw capcutFailure(
					"bad_request",
					`${dir} does not load three.js (--three takes a HyperFrames composition whose page uses three.js; --hf takes any composition)`,
				);
			label = basename(dir.replace(/\/+$/, ""));
			if (where.mode === "none" && flags.dryRun) {
				// a dry run does not render: it plans with the numbers the composition declares, or says it cannot
				throw capcutFailure(
					"usage",
					"--dry-run with --hf or --three would still have to render the clip; render it first and use --clip <file>",
				);
			}
			// a render takes minutes: refuse an open draft or a taken --out first (the write checks again)
			preflight(root, draft, where.mode, flags);
			source = renderComposition(dir, work, {
				opaque: args.opaque === true,
				label,
				hf: {
					...(flags.history?.dataDir !== undefined
						? { dataDir: resolve(cwd, flags.history.dataDir) }
						: {}),
				},
			});
		}

		// 2. what CapCut can take
		const facts = probeClip(source);
		if (
			args.alphaFormat !== undefined &&
			args.alphaFormat !== "mov" &&
			args.alphaFormat !== "webm"
		)
			throw capcutFailure(
				"usage",
				`--alpha-format is mov or webm, not "${args.alphaFormat}"`,
			);
		const norm = normalizeClip(
			source,
			facts,
			work,
			(args.alphaFormat as AlphaFormat | undefined) ?? "mov",
		);
		const clipFile = norm.file;
		const f = norm.facts;
		const sha = sha256FileSync(clipFile);
		const safe = label.replace(/[^A-Za-z0-9._-]/g, "_");
		const fileName = `${safe}-${sha.slice(0, 8)}${extname(clipFile).toLowerCase()}`;

		// 3. range
		let inUs = 0;
		let outUs = f.durationUs;
		if (args.range !== undefined) [inUs, outUs] = parseRange(args.range);
		else if (args.duration !== undefined)
			outUs = parseTime(args.duration, "--duration");
		if (outUs > f.durationUs && outUs - f.durationUs < 100_000)
			outUs = f.durationUs; // frame rounding of the length
		if (!(inUs >= 0 && outUs > inUs && outUs <= f.durationUs))
			throw capcutFailure(
				"bad_request",
				`capcut insert: the range ${inUs}-${outUs} us is not inside the file (0-${f.durationUs} us)`,
			);
		const clipPath = draftPath(`${CLIP_DIR}/${fileName}`);
		const warnings: string[] = [];
		if (norm.converted)
			warnings.push(
				`the clip was converted for CapCut: ${basename(clipFile)} (${f.hasAlpha ? `${f.codec} with alpha` : "H.264"})`,
			);
		if (f.hasAlpha)
			warnings.push(
				"the clip has alpha: CapCut's own import of this file is not checked by this command (AC-5 records the open check)",
			);

		// 4. the edit: a video 조각 of the clip, placed by the editor's rules
		return await applyEdit(
			draftInput,
			(doc) => {
				const add = addCommands(doc, {
					name: "insert",
					seed: seedOfNew(
						"insert",
						{
							kind: "video",
							name: fileName,
							props: {
								width: f.width,
								height: f.height,
								duration_us: f.durationUs,
								has_audio: f.hasAudio,
							},
						},
						{ path: clipPath },
					),
					idSeed: `${sha}|${atUs}|${inUs}|${outUs}`,
					atUs,
					durationUs: outUs - inUs,
					source: { in_us: inUs, out_us: outUs },
					sourceLimitUs: f.durationUs,
					track: args.track,
					file: clipFile,
				});
				return {
					name: "capcut insert",
					commands: add.commands,
					warnings: [...add.warnings, ...warnings],
					files: [{ rel: `${CLIP_DIR}/${fileName}`, source: clipFile }],
				};
			},
			flags,
		);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
