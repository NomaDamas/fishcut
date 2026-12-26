// Export settings (glossary 내보내기 설정, #1145): the choices the export dialog shows and the `export.render` job takes,
// in one place. The daemon checks job params with `readExportSettings`, the dialog builds its lists from the same
// tables, and both estimate the file size with `estimateExportBytes`. No I/O: which codecs this machine's ffmpeg can
// make is the daemon's answer (`GET /api/export/options`), joined to `EXPORT_CODECS` by `encoder`.

// The frame rates are core document's FRAME_RATES, the one list the project settings window offers too.
import {
	evenPixelSize,
	FRAME_RATES,
	type FrameRate,
	frameRateOf,
} from "../document/canvas.ts";

export interface ExportFps {
	readonly num: number;
	readonly den: number;
}

export interface ExportResolution {
	readonly id: string;
	readonly label: string;
	/** Pixels of the short side; the long side keeps the document's shape (rounded to even). */
	readonly short: number;
}

/** 480P..8K. A size above the document's is drawn at that size (the layout stays in document units, #2207); a smaller one
 * is drawn at the document size and ffmpeg scales it down (lanczos). 8K is 4320 px on the short side
 * (4320x7680 for 9:16), inside H.264 level 6.2 and HEVC level 6.2 (apps/web/README.md "내보내기 창", measured #1164). */
export const EXPORT_RESOLUTIONS: readonly ExportResolution[] = [
	{ id: "480p", label: "480P", short: 480 },
	{ id: "720p", label: "720P", short: 720 },
	{ id: "1080p", label: "1080P", short: 1080 },
	{ id: "2k", label: "2K", short: 1440 },
	{ id: "4k", label: "4K", short: 2160 },
	{ id: "8k", label: "8K", short: 4320 },
];

export interface ExportBitrate {
	readonly id: "lower" | "recommended" | "higher" | "custom";
	readonly label: string;
}

export const EXPORT_BITRATES: readonly ExportBitrate[] = [
	{ id: "lower", label: "낮추기" },
	{ id: "recommended", label: "추천" },
	{ id: "higher", label: "더 높게" },
	{ id: "custom", label: "사용자 지정" },
];

/** A custom bitrate in kbit/s (the dialog's 사용자 지정 field is in Mbit/s). */
export const CUSTOM_KBPS = { min: 500, max: 200_000, default: 10_000 };

export type ExportContainer = "mp4" | "mov";
export const EXPORT_CONTAINERS: readonly ExportContainer[] = ["mp4", "mov"];

export interface ExportCodec {
	readonly id: string;
	readonly label: string;
	/** One line under the name in the list. */
	readonly note: string;
	/** The ffmpeg encoder (a separate program, never linked: packages/core/ffmpeg/README.md). */
	readonly encoder: string;
	readonly containers: readonly ExportContainer[];
	/** How 낮추기 / 추천 / 더 높게 set the rate: a constant rate factor (`crf`), a bitrate from the estimate's bits per
	 * pixel (`kbps`, encoders without crf), or not at all (`fixed`, the codec fixes its rate). */
	readonly rate: "crf" | "kbps" | "fixed";
	/** The constant rate factor of each step when `rate` is crf, else null. */
	readonly crf: { lower: number; recommended: number; higher: number } | null;
	/** Keeps transparency: the renderer draws on a clear canvas and the encoder takes the alpha channel. */
	readonly alpha: boolean;
	/** Size estimate: bits per pixel per frame for each step, or the codec's fixed Mbit/s at 1920x1080 29.97. */
	readonly estimate:
		| { kind: "bpp"; lower: number; recommended: number; higher: number }
		| { kind: "fixed"; mbps_1080p30: number };
	/** ffmpeg arguments after `-c:v <encoder>` that make this codec (pixel format, profile, tag). */
	readonly args: readonly string[];
}

/**
 * The codecs Fishcut can make. 추천 for H.264 is the CLI's long-standing default (crf 18), so an export from the
 * dialog with every value left alone and `./fishcut export` give the same file. ProRes rates are Apple's target
 * data rates (Apple ProRes White Paper, 1920x1080 at 29.97). HEVC 알파 is VideoToolbox's HEVC with an alpha layer
 * (macOS only; where ffmpeg has no hevc_videotoolbox the daemon marks it unavailable): empty places of the document
 * stay transparent instead of the black background.
 */
export const EXPORT_CODECS: readonly ExportCodec[] = [
	{
		id: "h264",
		label: "H.264",
		note: "가장 널리 재생되는 압축",
		encoder: "libx264",
		containers: ["mp4", "mov"],
		rate: "crf",
		crf: { lower: 23, recommended: 18, higher: 14 },
		alpha: false,
		estimate: { kind: "bpp", lower: 0.04, recommended: 0.08, higher: 0.14 },
		args: ["-pix_fmt", "yuv420p"],
	},
	{
		id: "hevc",
		label: "HEVC",
		note: "같은 화질에 더 작은 파일",
		encoder: "libx265",
		containers: ["mp4", "mov"],
		rate: "crf",
		crf: { lower: 28, recommended: 23, higher: 19 },
		alpha: false,
		estimate: { kind: "bpp", lower: 0.025, recommended: 0.05, higher: 0.09 },
		args: [
			"-pix_fmt",
			"yuv420p",
			"-tag:v",
			"hvc1",
			"-x265-params",
			"log-level=error",
		],
	},
	{
		id: "hevc_alpha",
		label: "HEVC 알파",
		note: "빈 곳을 투명하게 남기는 HEVC, mov",
		encoder: "hevc_videotoolbox",
		containers: ["mov"],
		rate: "kbps",
		crf: null,
		alpha: true,
		estimate: { kind: "bpp", lower: 0.06, recommended: 0.1, higher: 0.16 },
		// VideoToolbox takes BGRA with the alpha channel; alpha_quality is the alpha layer's quality (0..1)
		args: [
			"-pix_fmt",
			"bgra",
			"-alpha_quality",
			"0.75",
			"-tag:v",
			"hvc1",
			"-allow_sw",
			"1",
		],
	},
	{
		id: "prores_422",
		label: "Apple ProRes 422",
		note: "편집 프로그램으로 넘길 때, 큰 파일",
		encoder: "prores_ks",
		containers: ["mov"],
		rate: "fixed",
		crf: null,
		alpha: false,
		estimate: { kind: "fixed", mbps_1080p30: 147 },
		args: ["-profile:v", "2", "-pix_fmt", "yuv422p10le", "-vendor", "apl0"],
	},
	{
		id: "prores_422_lt",
		label: "Apple ProRes 422 LT",
		note: "ProRes 422보다 작은 파일",
		encoder: "prores_ks",
		containers: ["mov"],
		rate: "fixed",
		crf: null,
		alpha: false,
		estimate: { kind: "fixed", mbps_1080p30: 102 },
		args: ["-profile:v", "1", "-pix_fmt", "yuv422p10le", "-vendor", "apl0"],
	},
	{
		id: "prores_422_hq",
		label: "Apple ProRes 422 HQ",
		note: "ProRes 422보다 높은 화질, 더 큰 파일",
		encoder: "prores_ks",
		containers: ["mov"],
		rate: "fixed",
		crf: null,
		alpha: false,
		estimate: { kind: "fixed", mbps_1080p30: 220 },
		args: ["-profile:v", "3", "-pix_fmt", "yuv422p10le", "-vendor", "apl0"],
	},
];

export interface ExportAudioFile {
	readonly id: "m4a" | "wav";
	readonly label: string;
	readonly note: string;
}

/** The separate sound file (오디오 절). m4a is the same AAC the video carries; wav is the mix as 16-bit PCM. */
export const EXPORT_AUDIO_FILES: readonly ExportAudioFile[] = [
	{ id: "m4a", label: "AAC (m4a)", note: "영상에 들어간 소리와 같은 파일" },
	{ id: "wav", label: "WAV", note: "압축하지 않은 16비트 소리" },
];

/** The dialog's 컬러 공간 line: what every export is tagged with (BT.709, limited range). Not a choice. */
export const EXPORT_COLOR_SPACE = "Rec. 709 SDR";

/** AAC bitrate of every export (apps/server/src/export/audio.ts AAC_BITRATE), for the size estimate. */
export const EXPORT_AAC_KBPS = 192;

/** What the `export.render` job takes, after defaults. */
export interface ExportSettings {
	/** File name without the extension in the default result folder; null: the daemon's default name. */
	readonly name: string | null;
	readonly resolution: string | null;
	readonly codec: string;
	readonly bitrate: ExportBitrate["id"];
	/** kbit/s when `bitrate` is custom. */
	readonly bitrate_kbps: number | null;
	/** An explicit constant rate factor (CLI `--crf`); wins over `bitrate`. */
	readonly crf: number | null;
	readonly container: ExportContainer;
	/** Frame rate id; null: the document's. */
	readonly fps: string | null;
	/** Write the video file (동영상 절). */
	readonly video: boolean;
	/** Also write a sound file (오디오 절), or null. */
	readonly audio: ExportAudioFile["id"] | null;
	/** The cover (커버) written as `<name>.cover.jpg`: the video's frame at a timeline time, or an
	 * image asset filled into the video's size; null: no cover. */
	readonly cover: ExportCover | null;
	/** The folder the files go into (저장 위치), absolute; null: the workspace result folder. */
	readonly folder: string | null;
}

export type ExportCover =
	| { readonly kind: "frame"; readonly time_us: number }
	| { readonly kind: "image"; readonly asset_id: string };

/** The cover name associated with a video or a chosen sidecar path. */
export function coverFileOf(videoFile: string): string {
	const dot = videoFile.lastIndexOf(".");
	const slash = Math.max(
		videoFile.lastIndexOf("/"),
		videoFile.lastIndexOf("\\"),
	);
	const stem = dot > slash ? videoFile.slice(0, dot) : videoFile;
	return `${stem}.cover.jpg`;
}

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
	name: null,
	resolution: null,
	codec: "h264",
	bitrate: "recommended",
	bitrate_kbps: null,
	crf: null,
	container: "mp4",
	fps: null,
	video: true,
	audio: null,
	cover: null,
	folder: null,
};

/** The job params keys these settings use (the job also takes `out`). */
export const EXPORT_SETTING_KEYS = [
	"cover_us",
	"cover_asset",
	"folder",
	"name",
	"resolution",
	"codec",
	"bitrate",
	"bitrate_kbps",
	"crf",
	"container",
	"fps",
	"video",
	"audio",
] as const;

export class ExportSettingsError extends Error {}

/** Characters a file name may not have (path separators, control characters, leading dots). */
const BAD_NAME = /[/\\:]|^\.|^\s|\s$/;

/** A control character (code below 0x20 or DEL) anywhere in the name. */
function hasControl(name: string): boolean {
	for (const ch of name) {
		const c = ch.codePointAt(0) ?? 0;
		if (c < 0x20 || c === 0x7f) return true;
	}
	return false;
}
export const MAX_NAME = 120;

export function codecById(id: string): ExportCodec | undefined {
	return EXPORT_CODECS.find((c) => c.id === id);
}

export function frameRateById(id: string): FrameRate | undefined {
	return FRAME_RATES.find((f) => f.id === id);
}

export function resolutionById(id: string): ExportResolution | undefined {
	return EXPORT_RESOLUTIONS.find((r) => r.id === id);
}

function oneOf<T extends string>(
	value: unknown,
	key: string,
	allowed: readonly T[],
): T {
	if (typeof value !== "string" || !allowed.includes(value as T))
		throw new ExportSettingsError(
			`params.${key} must be one of ${allowed.join(", ")}`,
		);
	return value as T;
}

/** Job params -> settings. Throws ExportSettingsError (the daemon answers bad_params) on anything it cannot honor. */
export function readExportSettings(params: {
	readonly [key: string]: unknown;
}): ExportSettings {
	const s: {
		-readonly [K in keyof ExportSettings]: ExportSettings[K];
	} = { ...DEFAULT_EXPORT_SETTINGS };
	if (params.name !== undefined) {
		const name = params.name;
		if (
			typeof name !== "string" ||
			!name.trim() ||
			name.length > MAX_NAME ||
			BAD_NAME.test(name) ||
			hasControl(name)
		)
			throw new ExportSettingsError(
				`params.name must be a file name without folders (1..${MAX_NAME} characters, no / \\ : or leading dot)`,
			);
		s.name = name;
	}
	if (params.resolution !== undefined)
		s.resolution = oneOf(
			params.resolution,
			"resolution",
			EXPORT_RESOLUTIONS.map((r) => r.id),
		);
	if (params.codec !== undefined)
		s.codec = oneOf(
			params.codec,
			"codec",
			EXPORT_CODECS.map((c) => c.id),
		);
	const codec = codecById(s.codec) as ExportCodec;
	if (params.container !== undefined)
		s.container = oneOf(params.container, "container", EXPORT_CONTAINERS);
	else if (!codec.containers.includes(s.container))
		s.container = codec.containers[0] as ExportContainer;
	if (!codec.containers.includes(s.container))
		throw new ExportSettingsError(
			`${codec.label} goes only into ${codec.containers.join(", ")}`,
		);
	if (params.bitrate !== undefined)
		s.bitrate = oneOf(
			params.bitrate,
			"bitrate",
			EXPORT_BITRATES.map((b) => b.id),
		);
	if (params.bitrate_kbps !== undefined) {
		const k = params.bitrate_kbps;
		if (
			typeof k !== "number" ||
			!Number.isInteger(k) ||
			k < CUSTOM_KBPS.min ||
			k > CUSTOM_KBPS.max
		)
			throw new ExportSettingsError(
				`params.bitrate_kbps must be an integer ${CUSTOM_KBPS.min}..${CUSTOM_KBPS.max}`,
			);
		if (params.bitrate !== undefined && params.bitrate !== "custom")
			throw new ExportSettingsError(
				"params.bitrate_kbps goes with bitrate custom",
			);
		s.bitrate = "custom";
		s.bitrate_kbps = k;
	}
	if (s.bitrate === "custom" && s.bitrate_kbps === null)
		throw new ExportSettingsError("bitrate custom needs params.bitrate_kbps");
	if (params.crf !== undefined) {
		const crf = params.crf;
		if (
			typeof crf !== "number" ||
			!Number.isInteger(crf) ||
			crf < 0 ||
			crf > 51
		)
			throw new ExportSettingsError("params.crf must be an integer 0..51");
		if (params.bitrate !== undefined || params.bitrate_kbps !== undefined)
			throw new ExportSettingsError(
				"params.crf and params.bitrate are two ways to say the same thing: give one",
			);
		s.crf = crf;
	}
	if (codec.rate === "fixed" && (s.crf !== null || s.bitrate !== "recommended"))
		throw new ExportSettingsError(
			`${codec.label} has a fixed bitrate: leave bitrate and crf out`,
		);
	if (codec.rate === "kbps" && s.crf !== null)
		throw new ExportSettingsError(
			`${codec.label} takes a bitrate, not crf: use params.bitrate`,
		);
	if (params.fps !== undefined)
		s.fps = oneOf(
			params.fps,
			"fps",
			FRAME_RATES.map((f) => f.id),
		);
	if (params.video !== undefined) {
		if (typeof params.video !== "boolean")
			throw new ExportSettingsError("params.video must be true or false");
		s.video = params.video;
	}
	if (params.audio !== undefined && params.audio !== null)
		s.audio = oneOf(
			params.audio,
			"audio",
			EXPORT_AUDIO_FILES.map((a) => a.id),
		);
	if (!s.video && !s.audio)
		throw new ExportSettingsError(
			"nothing to write: params.video is false and params.audio is not set",
		);
	if (params.cover_us !== undefined && params.cover_asset !== undefined)
		throw new ExportSettingsError(
			"params.cover_us and params.cover_asset both pick the cover: give one",
		);
	if (params.cover_us !== undefined) {
		const t = params.cover_us;
		if (typeof t !== "number" || !Number.isInteger(t) || t < 0)
			throw new ExportSettingsError(
				"params.cover_us must be a timeline time in µs (an integer >= 0)",
			);
		s.cover = { kind: "frame", time_us: t };
	}
	if (params.cover_asset !== undefined) {
		const id = params.cover_asset;
		if (typeof id !== "string" || !id)
			throw new ExportSettingsError("params.cover_asset must be an asset id");
		s.cover = { kind: "image", asset_id: id };
	}
	if (s.cover && !s.video)
		throw new ExportSettingsError(
			"a cover goes with the video file: params.video is false",
		);
	if (params.folder !== undefined && params.folder !== null) {
		const f = params.folder;
		if (
			typeof f !== "string" ||
			f.length > 4096 ||
			f.includes("\0") ||
			!/^(\/|[A-Za-z]:[\\/])/.test(f)
		)
			throw new ExportSettingsError(
				"params.folder must be an absolute folder path",
			);
		s.folder = f;
	}
	return s;
}

/** Output size: the resolution's short side with the document's shape, or the document size. Always even. */
export function exportSize(
	canvas: { readonly width: number; readonly height: number },
	resolution: string | null,
): { width: number; height: number } {
	const r = resolution ? resolutionById(resolution) : undefined;
	if (!r)
		return {
			width: evenPixelSize(canvas.width),
			height: evenPixelSize(canvas.height),
		};
	if (canvas.width <= canvas.height)
		return {
			width: evenPixelSize(r.short),
			height: evenPixelSize((r.short * canvas.height) / canvas.width),
		};
	return {
		width: evenPixelSize((r.short * canvas.width) / canvas.height),
		height: evenPixelSize(r.short),
	};
}

/** The resolution id whose size equals the document's (the dialog's first value), or null when none does. */
export function documentResolution(canvas: {
	readonly width: number;
	readonly height: number;
}): string | null {
	const short = Math.min(canvas.width, canvas.height);
	const preset = EXPORT_RESOLUTIONS.find((r) => r.short === short);
	if (!preset) return null;
	const size = exportSize(canvas, preset.id);
	return size.width === canvas.width && size.height === canvas.height
		? preset.id
		: null;
}

export function exportFps(
	documentFps: ExportFps,
	fps: string | null,
): ExportFps {
	return (fps ? frameRateById(fps)?.fps : undefined) ?? documentFps;
}

/** The frame rate id equal to the document's, or null. */
export function documentFrameRate(documentFps: ExportFps): string | null {
	return frameRateOf(documentFps)?.id ?? null;
}

/** Video bitrate in kbit/s the encoder aims at (custom), or the estimate's rate for a quality step. */
export function estimateVideoKbps(
	s: ExportSettings,
	size: { width: number; height: number },
	fps: ExportFps,
): number {
	if (s.bitrate === "custom" && s.bitrate_kbps) return s.bitrate_kbps;
	const codec = codecById(s.codec) as ExportCodec;
	const pixelsPerSecond = (size.width * size.height * fps.num) / fps.den;
	if (codec.estimate.kind === "fixed")
		return (
			(codec.estimate.mbps_1080p30 * 1000 * pixelsPerSecond) /
			((1920 * 1080 * 30000) / 1001)
		);
	const step = s.bitrate === "custom" ? "recommended" : s.bitrate;
	return (codec.estimate[step] * pixelsPerSecond) / 1000;
}

/**
 * About how many bytes the export writes (the dialog's 크기). A quality step's real size depends on the picture,
 * so this is a guess from a bits-per-pixel figure; a custom bitrate and ProRes are close.
 */
export function estimateExportBytes(
	s: ExportSettings,
	canvas: { readonly width: number; readonly height: number },
	documentFps: ExportFps,
	durationUs: number,
): number {
	const seconds = Math.max(0, durationUs) / 1e6;
	const fps = exportFps(documentFps, s.fps);
	// the video file carries the AAC; the sound file is that AAC again (m4a) or 48 kHz stereo 16-bit PCM (wav)
	const videoKbps = s.video
		? estimateVideoKbps(s, exportSize(canvas, s.resolution), fps) +
			EXPORT_AAC_KBPS
		: 0;
	const audioKbps =
		s.audio === "m4a" ? EXPORT_AAC_KBPS : s.audio === "wav" ? 1536 : 0;
	return Math.round(((videoKbps + audioKbps) * 1000 * seconds) / 8);
}

/** File extension of the video file. */
export function containerExtension(container: ExportContainer): string {
	return `.${container}`;
}
