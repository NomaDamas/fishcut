// Video export (worker side): planner mix -> AAC under the ceiling -> frames drawn in the hidden Chromium renderer
// (at the export size when that is larger than the document, else at the document size and ffmpeg scales it down) ->
// ffmpeg encodes the export settings' codec + AAC into mp4 or mov -> the final file's true peak measured again (and, if AAC muxing still read hot, the audio encoded again with
// less gain and muxed onto the same video). An export at another frame rate plans the document at that rate (times
// are µs, so the plan is the same document sampled more or less often). The sound file (오디오 절) is the final AAC
// copied out (m4a) or the same mix at the final gain as 16-bit PCM (wav); without video only that file is written.
// Each file is written to a temporary sibling. Check all requested destinations for directories before the first rename.
import { lstatSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { VideoDocument } from "@fishcut/core/document";
import {
	decodeAudioSources,
	measureIntegratedLoudness,
	measureTruePeak,
	SAMPLE_RATE,
} from "@fishcut/core/ffmpeg/audio";
import { truthy } from "@fishcut/core/kernel";
import {
	frameStartUs,
	mixPlanner,
	Planner,
	sampleAtOrAfterUs,
} from "@fishcut/core/planner";
import {
	codecById,
	type ExportCodec,
	type ExportSettings,
	estimateVideoKbps,
	exportFps,
	exportSize,
} from "@fishcut/core/protocol/export-settings";
import {
	audioDuckingForDocument,
	loudnessTarget as styleLoudnessTarget,
} from "@fishcut/core/templates/audio-mix";
import { playable, playableImage } from "../derived-media.ts";
import {
	type AudioPass,
	CEILING_DBTP,
	correction,
	encodeUnderCeiling,
	encodeWav,
	loudnessWarning,
	writeMix,
} from "./audio.ts";
import { writeCover } from "./cover.ts";
import { ffmpeg } from "./ffmpeg.ts";
import type { PageFaults } from "./page/page.ts";
import { type RenderResult, renderFrames } from "./render.ts";
import type { ExportSources } from "./sources.ts";

export interface ExportOptions {
	doc: VideoDocument;
	documentRevision?: string;
	sources: ExportSources;
	projectDir?: string;
	fontDirs: readonly string[];
	/** The video file, or the sound file when `settings.video` is false. */
	out: string;
	/** The sound file next to the video (settings.audio), or null. */
	audioOut?: string | null;
	/** The cover JPEG destination (settings.cover), or null. */
	coverOut?: string | null;
	/** The image file of an image cover (settings.cover kind image). */
	coverImage?: string | null;
	settings: ExportSettings;
	workDir: string;
	/** Where derived media (alpha copies the browser can play) are kept between exports; default: under `workDir`. */
	derivedDir?: string;
	preset?: string;
	faults?: PageFaults;
	onProgress?: (fraction: number, message: string) => void;
	/** Capture identities of completed files before the final rename for explicit output receipts. */
	beforePublish?: (files: readonly string[]) => void;
	signal?: AbortSignal;
}

export interface ExportSummary {
	path: string;
	audio_path?: string;
	cover_path?: string;
	/** The settings the file was made with (packages/core/protocol/export-settings.ts). */
	settings: ExportSettings;
	width: number;
	height: number;
	fps: { num: number; den: number };
	frames: number;
	/** Document duration (end of the last segment), µs. */
	duration_us: number;
	/** Video duration: frames / fps, µs (>= duration_us by less than one frame). */
	video_duration_us: number;
	audio_samples: number;
	/** Planner meter on the limited PCM mix. */
	mix_true_peak_dbtp: number | null;
	/** ffmpeg ebur128 on the final mp4 (the AC-3 reading). */
	true_peak_dbtp: number | null;
	/** ffmpeg ebur128 integrated loudness on the final encoded file. */
	integrated_loudness_lufs: number | null;
	/** The style profile's integrated loudness target, when the document has a style. */
	loudness_target_lufs: number | null;
	/** Final integrated loudness minus the profile target, in LU. */
	loudness_delta_lu: number | null;
	/** Set when the file is more than LOUDNESS_TOLERANCE_LU off the target: a warning, never a failure (#1391). */
	loudness_warning?: string;
	/** Every AAC encode: gain and its reading. */
	audio_passes: AudioPass[];
	/** ffmpeg ebur128 on the sound file (오디오 절), when one was written. */
	audio_file_true_peak_dbtp?: number | null;
	/** ffmpeg ebur128 integrated loudness on the sound file, when one was written. */
	audio_file_integrated_loudness_lufs?: number | null;
	render_ms: number;
	/** Frame loop time by stage in ms (page.ts `stages`): decode wait, draw, canvas readback, hand-off to ffmpeg. */
	render_stages?: RenderResult["stages"];
	elapsed_ms: number;
	decoders: Record<string, string>;
	fonts: RenderResult["fonts"];
	/** Colour lookups (필터, LUT) the document names that were drawn without: not in this Mac's CapCut files, or unreadable. */
	missing_luts: string[];
	electron: string;
	chrome: string;
	native: RenderResult["native"];
}

/** Puts the encoded sound next to the encoded picture without re-encoding; the picture file's container tags stay. */
export async function remux(
	video: string,
	audio: string,
	out: string,
): Promise<void> {
	await ffmpeg(
		[
			"-i",
			video,
			"-i",
			audio,
			"-map",
			"0:v",
			"-map",
			"1:a",
			// keep the video file's container tags (main.cjs names Fishcut there)
			"-map_metadata",
			"0",
			"-c",
			"copy",
			"-movflags",
			"+faststart",
			"-f",
			out.endsWith(".mov") ? "mov" : "mp4",
			out,
		],
		"remux",
	);
}

function finite(x: number): number | null {
	return Number.isFinite(x) ? x : null;
}

/** File extension with the dot ("" when none). */
function extensionOf(file: string): string {
	return /\.[A-Za-z0-9]+$/.exec(file)?.[0] ?? "";
}

/** Where a file is written before it is complete: same folder, same extension (ffmpeg picks the muxer by it). */
function partialOf(file: string): string {
	const ext = extensionOf(file);
	return `${file.slice(0, file.length - ext.length)}.partial-${process.pid}${ext}`;
}

export async function exportVideo(o: ExportOptions): Promise<ExportSummary> {
	const t0 = performance.now();
	const progress = o.onProgress ?? (() => {});
	const check = () => {
		if (o.signal?.aborted) throw new Error("export cancelled");
	};
	const s = o.settings;
	const fps = exportFps(o.doc.canvas.fps, s.fps);
	// the plan at the export frame rate: the same document sampled at that rate (segment times are µs)
	const doc: VideoDocument =
		fps.num === o.doc.canvas.fps.num && fps.den === o.doc.canvas.fps.den
			? o.doc
			: { ...o.doc, canvas: { ...o.doc.canvas, fps } };
	const size = exportSize(o.doc.canvas, s.resolution);
	const codec = codecById(s.codec) as ExportCodec;
	const loudnessTarget = styleLoudnessTarget(doc) ?? null;
	const ducking = audioDuckingForDocument(doc);
	const mixOptions = { sample_rate: SAMPLE_RATE, ...truthy({ ducking }) };
	const planner = new Planner(doc, mixOptions);
	const frames = planner.frames;
	if (frames === 0) throw new Error("the document is empty (no segments)");
	const videoUs = frameStartUs(frames, fps);
	const samples = sampleAtOrAfterUs(videoUs, SAMPLE_RATE);
	mkdirSync(o.workDir, { recursive: true });
	mkdirSync(dirname(o.out), { recursive: true });
	const partial = partialOf(o.out);
	const audioPartial = o.audioOut ? partialOf(o.audioOut) : null;
	const coverPartial =
		o.coverOut && s.cover && s.video ? partialOf(o.coverOut) : null;
	const mixFile = join(o.workDir, "mix.f32");
	const m4a = join(o.workDir, "audio.m4a");
	const remuxed = `${partial}.remux${extensionOf(o.out)}`;
	try {
		// 1. Audio: the one mix point, then AAC under the ceiling.
		progress(0, "소리 읽는 중");
		const pcm = await decodeAudioSources(o.sources.audio, check);
		progress(0.02, "소리 섞는 중");
		// 음량 맞춤: a 조각 with a target and no stored measurement is measured on its decoded source range
		const mixPlans = mixPlanner(doc, (id) => pcm.get(id), mixOptions, planner);
		const mixPeak = writeMix(mixPlans, (id) => pcm.get(id), samples, mixFile);
		check();
		progress(0.05, "소리 압축하는 중");
		const passes = await encodeUnderCeiling(mixFile, m4a);
		check();

		let render: RenderResult | null = null;
		let peak: number;
		let integratedLoudness: number | null = null;
		if (s.video) {
			// 2. Video: the renderer plans and draws every frame, ffmpeg scales, encodes and muxes the AAC in.
			progress(0.06, "영상 준비하는 중");
			const visual = await playableVisual(
				o.sources.visual,
				o.derivedDir ?? join(o.workDir, "derived"),
				o.signal,
			);
			check();
			render = await renderFrames({
				doc,
				...(o.documentRevision ? { documentRevision: o.documentRevision } : {}),
				sources: visual,
				...(o.projectDir ? { projectDir: o.projectDir } : {}),
				fontDirs: o.fontDirs,
				mode: "export",
				kind: "encoded",
				out: partial,
				audio: m4a,
				video: {
					encoder: codec.encoder,
					args: [...codec.args],
					width: size.width,
					height: size.height,
					container: s.container,
					...(codec.alpha ? { alpha: true } : {}),
					...(codec.rate === "fixed"
						? {}
						: s.bitrate === "custom" && s.bitrate_kbps
							? { kbps: s.bitrate_kbps }
							: codec.rate === "kbps" || !codec.crf
								? // no crf in this encoder: the quality step's bitrate from the estimate
									{ kbps: Math.round(estimateVideoKbps(s, size, fps)) }
								: {
										crf:
											s.crf ??
											codec.crf[
												s.bitrate === "custom" ? "recommended" : s.bitrate
											],
									}),
				},
				// Exports are encode-bound. Keep the requested quality setting and use a faster preset by default.
				...(o.preset ? { preset: o.preset } : { preset: "fast" }),
				...(o.faults ? { faults: o.faults } : {}),
				workDir: o.workDir,
				onProgress: (done, total) =>
					progress(
						0.1 + 0.85 * (done / Math.max(1, total)),
						`프레임 ${done}/${total}`,
					),
				...(o.signal ? { signal: o.signal } : {}),
			});
			check();

			// 3. The final file is what counts: measure it again; if it reads hot, less gain on the same PCM.
			progress(0.96, "소리 크기 재는 중");
			peak = await measureTruePeak(partial);
			for (let i = 0; i < 2; i++) {
				const next = correction(passes.at(-1)?.gain_db ?? 0, peak);
				if (next === null) break;
				check();
				const again = await encodeUnderCeiling(mixFile, m4a, next);
				passes.push(...again);
				await remux(partial, m4a, remuxed);
				renameSync(remuxed, partial);
				peak = await measureTruePeak(partial);
			}
			if (peak > CEILING_DBTP)
				throw new Error(
					`the exported audio reads ${peak} dBTP, above the -1 dBTP ceiling`,
				);
			integratedLoudness = await measureIntegratedLoudness(partial);
		} else peak = passes.at(-1)?.true_peak_dbtp ?? Number.NEGATIVE_INFINITY;

		// 4. The sound file: the final AAC (m4a) or the mix at the final gain as PCM (wav).
		let audioPeak: number | null = null;
		let audioIntegratedLoudness: number | null = null;
		const soundTarget = s.video ? audioPartial : partial;
		if (s.audio && soundTarget) {
			check();
			progress(0.98, "오디오 파일 쓰는 중");
			if (s.audio === "m4a") {
				const from = s.video ? partial : m4a;
				// no new encode: the same samples the video carries
				await ffmpeg(
					["-i", from, "-vn", "-c:a", "copy", "-f", "ipod", soundTarget],
					"m4a copy",
				);
			} else await encodeWav(mixFile, soundTarget, passes.at(-1)?.gain_db ?? 0);
			audioPeak = await measureTruePeak(soundTarget);
			audioIntegratedLoudness = await measureIntegratedLoudness(soundTarget);
			if (!s.video) integratedLoudness = audioIntegratedLoudness;
			if (audioPeak > CEILING_DBTP)
				throw new Error(
					`the sound file reads ${audioPeak} dBTP, above the -1 dBTP ceiling`,
				);
		}
		// 5. The cover: a frame of the finished file, or the image asset at the video's size.
		if (coverPartial && s.cover) {
			check();
			progress(0.99, "커버 쓰는 중");
			await writeCover({
				video: partial,
				frame:
					s.cover.kind === "frame"
						? Math.min(frames - 1, planner.frameAt(s.cover.time_us))
						: null,
				image: s.cover.kind === "image" ? (o.coverImage ?? null) : null,
				width: size.width,
				height: size.height,
				out: coverPartial,
			});
		}
		const warning = loudnessWarning(integratedLoudness, loudnessTarget);
		const outputs = [{ staged: partial, destination: o.out }];
		if (audioPartial && o.audioOut)
			outputs.push({ staged: audioPartial, destination: o.audioOut });
		if (coverPartial && o.coverOut)
			outputs.push({ staged: coverPartial, destination: o.coverOut });
		o.beforePublish?.(outputs.map(({ staged }) => staged));
		for (const { destination } of outputs) {
			if (lstatSync(destination, { throwIfNoEntry: false })?.isDirectory())
				throw new Error(`export destination is a directory: ${destination}`);
		}
		for (const { staged, destination } of outputs)
			renameSync(staged, destination);
		progress(1, "끝");
		return {
			path: o.out,
			...truthy({
				audio_path: o.audioOut,
				cover_path: coverPartial && o.coverOut,
			}),
			settings: s,
			width: size.width,
			height: size.height,
			fps,
			frames: s.video ? frames : 0,
			duration_us: planner.duration,
			video_duration_us: s.video ? videoUs : 0,
			audio_samples: samples,
			mix_true_peak_dbtp: finite(mixPeak),
			true_peak_dbtp: finite(peak),
			integrated_loudness_lufs: integratedLoudness,
			loudness_target_lufs: loudnessTarget,
			loudness_delta_lu:
				integratedLoudness !== null && loudnessTarget !== null
					? integratedLoudness - loudnessTarget
					: null,
			...truthy({ loudness_warning: warning }),
			audio_passes: passes,
			...(s.audio
				? {
						audio_file_true_peak_dbtp: finite(audioPeak ?? Number.NaN),
						audio_file_integrated_loudness_lufs: audioIntegratedLoudness,
					}
				: {}),
			render_ms: render?.ms ?? 0,
			...truthy({ render_stages: render?.stages }),
			native: render?.native ?? {
				attempted: 0,
				rendered: 0,
				fallback: 0,
				selected: 0,
				validation_matches: 0,
				validation_mismatches: 0,
				reader_sessions_created: 0,
				reader_sessions_reused: 0,
				reader_frames_decoded: 0,
				reader_frames_skipped: 0,
				reader_seeks: 0,
				fallback_reasons: {},
				validation_min_psnr_db: null,
				validation_max_mean_abs: 0,
				validation_raw_mismatches: 0,
				validation_tolerated_matches: 0,
				validation_max_mean_abs_channels: [0, 0, 0, 0],
				validation_first_browser_rgba: null,
				validation_first_native_rgba: null,
				file_handoffs: 0,
			},
			elapsed_ms: Math.round(performance.now() - t0),
			decoders: render?.decoders ?? {},
			fonts: render?.fonts ?? [],
			missing_luts: render?.missing_luts ?? [],
			electron: render?.electron ?? "",
			chrome: render?.chrome ?? "",
		};
	} finally {
		for (const f of [
			partial,
			remuxed,
			audioPartial,
			coverPartial,
			mixFile,
			m4a,
		])
			if (f) rmSync(f, { force: true });
	}
}

/** The page sources of a render: a video the browser cannot decode (or cannot read with its alpha) is swapped for its derived copy. */
export async function playableVisual(
	visual: ExportSources["visual"],
	derivedDir: string,
	signal?: AbortSignal,
): Promise<ExportSources["visual"]> {
	const out: ExportSources["visual"] = {};
	for (const [id, s] of Object.entries(visual)) {
		if (s.kind === "image") {
			const file = await playableImage(s.file, derivedDir, signal);
			out[id] = file === s.file ? s : { ...s, file };
			continue;
		}
		const p = await playable(s.file, derivedDir, signal);
		out[id] = p.derived
			? {
					...s,
					file: p.file,
					alpha: p.alpha,
					...truthy({ stacked: p.stacked }),
				}
			: s;
	}
	return out;
}
