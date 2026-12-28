// Export settings (#1145): the lists the export dialog shows and the params the export.render job takes come from one
// table; the job refuses what it cannot honor, and the defaults are the long-standing CLI export (H.264 crf 18 at
// the document size and fps, mp4).
import { describe, expect, test } from "bun:test";
import { FRAME_RATES } from "../document/canvas.ts";
import {
	coverFileOf,
	DEFAULT_EXPORT_SETTINGS,
	documentFrameRate,
	documentResolution,
	EXPORT_CODECS,
	EXPORT_RESOLUTIONS,
	ExportSettingsError,
	estimateExportBytes,
	exportFps,
	exportSize,
	readExportSettings,
} from "./export-settings.ts";

const SHORT = { width: 1080, height: 1920 };
const FPS30 = { num: 30, den: 1 };

describe("export settings", () => {
	test("no params is the CLI default: H.264 crf 18 (추천) at the document size and frame rate, mp4", () => {
		expect(readExportSettings({})).toEqual(DEFAULT_EXPORT_SETTINGS);
		const h264 = EXPORT_CODECS.find((c) => c.id === "h264");
		expect(h264?.crf?.recommended).toBe(18);
		expect(exportSize(SHORT, null)).toEqual(SHORT);
		expect(exportFps(FPS30, null)).toEqual(FPS30);
	});

	test("the lists: 480P..8K, the seven frame rates, six codecs with a note each", () => {
		expect(EXPORT_RESOLUTIONS.map((r) => r.label)).toEqual([
			"480P",
			"720P",
			"1080P",
			"2K",
			"4K",
			"8K",
		]);
		expect(FRAME_RATES.map((f) => f.id)).toEqual([
			"24",
			"25",
			"29.97",
			"30",
			"50",
			"59.94",
			"60",
		]);
		expect(EXPORT_CODECS.map((c) => c.id)).toEqual([
			"h264",
			"hevc",
			"hevc_alpha",
			"prores_422",
			"prores_422_lt",
			"prores_422_hq",
		]);
		for (const c of EXPORT_CODECS) expect(c.note.length).toBeGreaterThan(0);
	});

	test("a resolution keeps the document's shape with even sides", () => {
		expect(exportSize(SHORT, "720p")).toEqual({ width: 720, height: 1280 });
		expect(exportSize(SHORT, "480p")).toEqual({ width: 480, height: 854 });
		expect(exportSize(SHORT, "4k")).toEqual({ width: 2160, height: 3840 });
		expect(exportSize(SHORT, "8k")).toEqual({ width: 4320, height: 7680 });
		expect(exportSize({ width: 1920, height: 1080 }, "720p")).toEqual({
			width: 1280,
			height: 720,
		});
		expect(documentResolution(SHORT)).toBe("1080p");
		expect(documentResolution({ width: 1000, height: 1000 })).toBeNull();
		expect(documentFrameRate(FPS30)).toBe("30");
		expect(documentFrameRate({ num: 30000, den: 1001 })).toBe("29.97");
		expect(exportFps(FPS30, "59.94")).toEqual({ num: 60000, den: 1001 });
	});

	test("odd document sizes are encodable and a named preset must reproduce the actual document size", () => {
		for (const canvas of [
			{ width: 481, height: 480 },
			{ width: 480, height: 481 },
			{ width: 1, height: 1 },
		]) {
			expect(documentResolution(canvas)).toBeNull();
			expect(exportSize(canvas, null)).toEqual({
				width: canvas.width + (canvas.width % 2),
				height: canvas.height + (canvas.height % 2),
			});
		}
		const even = { width: 482, height: 480 };
		expect(documentResolution(even)).toBe("480p");
		expect(exportSize(even, documentResolution(even))).toEqual(even);
	});

	test("ProRes goes into mov and fixes its own rate; HEVC takes the quality steps", () => {
		expect(readExportSettings({ codec: "prores_422" }).container).toBe("mov");
		const bad = [
			{ codec: "prores_422", container: "mp4" },
			{ codec: "prores_422", bitrate: "higher" },
			{ codec: "prores_422_hq", crf: 20 },
		];
		for (const params of bad)
			expect(() => readExportSettings(params)).toThrow(ExportSettingsError);
		expect(
			readExportSettings({ codec: "hevc", bitrate: "lower" }),
		).toMatchObject({ codec: "hevc", bitrate: "lower", container: "mp4" });
	});

	test("a custom bitrate needs kbps in range; crf and bitrate are not given together", () => {
		expect(
			readExportSettings({ bitrate: "custom", bitrate_kbps: 3000 }),
		).toMatchObject({ bitrate: "custom", bitrate_kbps: 3000 });
		expect(readExportSettings({ bitrate_kbps: 8000 }).bitrate).toBe("custom");
		for (const params of [
			{ bitrate: "custom" },
			{ bitrate_kbps: 10 },
			{ bitrate: "lower", bitrate_kbps: 3000 },
			{ crf: 20, bitrate: "lower" },
			{ crf: 52 },
		])
			expect(() => readExportSettings(params)).toThrow(ExportSettingsError);
	});

	test("names, values outside the lists and an export with nothing to write are refused", () => {
		expect(readExportSettings({ name: "내 쇼츠 1" }).name).toBe("내 쇼츠 1");
		for (const params of [
			{ name: "../x" },
			{ name: "a/b" },
			{ name: ".hidden" },
			{ name: "" },
			{ name: "tab\there" },
			{ resolution: "16k" },
			{ fps: "48" },
			{ container: "mkv" },
			{ codec: "av1" },
			{ video: false },
			{ audio: "mp3" },
		])
			expect(() => readExportSettings(params)).toThrow(ExportSettingsError);
		expect(readExportSettings({ video: false, audio: "wav" })).toMatchObject({
			video: false,
			audio: "wav",
		});
	});

	test("the size estimate grows with resolution, steps, frame rate, and adds the sound file", () => {
		const est = (params: { [key: string]: unknown }) =>
			estimateExportBytes(readExportSettings(params), SHORT, FPS30, 10e6);
		expect(est({ resolution: "4k" })).toBeGreaterThan(est({}));
		expect(est({ bitrate: "higher" })).toBeGreaterThan(est({}));
		expect(est({ bitrate: "lower" })).toBeLessThan(est({}));
		expect(est({ fps: "60" })).toBeGreaterThan(est({}));
		expect(est({ audio: "wav" })).toBeGreaterThan(est({}));
		// a custom rate is the rate: (3000 + 192 AAC) kbit/s for 10 s
		expect(est({ bitrate: "custom", bitrate_kbps: 3000 })).toBe(
			((3000 + 192) * 1000 * 10) / 8,
		);
		// sound only, wav: 48 kHz stereo 16-bit
		expect(est({ video: false, audio: "wav" })).toBe((1536 * 1000 * 10) / 8);
	});

	test("HEVC 알파 keeps transparency in mov and takes bitrate steps, not crf (#1164)", () => {
		const alpha = EXPORT_CODECS.find((c) => c.id === "hevc_alpha");
		expect(alpha).toMatchObject({
			encoder: "hevc_videotoolbox",
			containers: ["mov"],
			rate: "kbps",
			alpha: true,
		});
		expect(readExportSettings({ codec: "hevc_alpha" }).container).toBe("mov");
		expect(
			readExportSettings({ codec: "hevc_alpha", bitrate: "higher" }).bitrate,
		).toBe("higher");
		for (const params of [
			{ codec: "hevc_alpha", container: "mp4" },
			{ codec: "hevc_alpha", crf: 20 },
		])
			expect(() => readExportSettings(params)).toThrow(ExportSettingsError);
		for (const c of EXPORT_CODECS) expect(c.alpha).toBe(c.id === "hevc_alpha");
	});

	test("cover and folder: a frame time or an image asset, an absolute folder; the cover file sits next to the video (#1164)", () => {
		expect(readExportSettings({ cover_us: 500_000 }).cover).toEqual({
			kind: "frame",
			time_us: 500_000,
		});
		expect(readExportSettings({ cover_asset: "asset_a" }).cover).toEqual({
			kind: "image",
			asset_id: "asset_a",
		});
		expect(readExportSettings({ folder: "/home/me/Movies" }).folder).toBe(
			"/home/me/Movies",
		);
		for (const params of [
			{ cover_us: -1 },
			{ cover_us: 1.5 },
			{ cover_asset: "" },
			{ cover_us: 0, cover_asset: "asset_a" },
			{ video: false, audio: "m4a", cover_us: 0 },
			{ folder: "relative/dir" },
			{ folder: "/a\0b" },
		])
			expect(() => readExportSettings(params)).toThrow(ExportSettingsError);
		expect(coverFileOf("/p/exports/내 쇼츠.mp4")).toBe(
			"/p/exports/내 쇼츠.cover.jpg",
		);
		expect(coverFileOf("exports/a.b.mov")).toBe("exports/a.b.cover.jpg");
	});
});
