import { expect, test } from "bun:test";
import { createDocument, documentDuration } from "@fishcut/core/document";
import { POSITION_LIMIT, VOLUME_MAX } from "@fishcut/core/kinds";
import { DESKTOP_MEDIA_ACCEPT } from "@fishcut/core/protocol/media-import";
import { FRAMES, STYLES, styleFrames } from "@fishcut/core/templates";
import { sampleDocument } from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	dbToVolume,
	volumeAtLevel,
	volumeLevel,
	volumeToDb,
} from "../src/features/edit/lib/audio.ts";
import { FIELD_LABELS } from "../src/features/edit/lib/look.ts";
import { refusalReason } from "../src/features/edit/model/draft-verdicts.ts";
import {
	DocumentEditor,
	isMediaFile,
} from "../src/features/edit/model/editor.ts";
import { exportSelection } from "../src/features/export-video/model/export-selection.ts";
import { type MenuKey, menuKeyOf } from "../src/pages/editor/lib/edit-keys.ts";
import { buildBanner } from "../src/shared/lib/build.ts";
import { estimatedCostText } from "../src/widgets/generation/lib/generation.ts";
import {
	positionDisplay,
	toStored,
} from "../src/widgets/inspector/ui/Inspector.tsx";
import { styleFor } from "../src/widgets/short-steps/lib/short.ts";

// 8a593ab28, 117a2e15c: timeline height is linear; the typed inspector can reach louder imported values.
test("dragged gain is proportional, and an inspector round trip loses at most half a display step", () => {
	for (let hundredths = 1; hundredths <= VOLUME_MAX * 100; hundredths++) {
		const volume = hundredths / 100;
		const level = volumeLevel(volume);
		expect(level, String(volume)).toBeCloseTo(Math.min(1, volume / 4), 10);
		const restored = dbToVolume(volumeToDb(volume));
		expect(
			Math.abs(20 * Math.log10(restored / volume)),
			String(volume),
		).toBeLessThan(0.051);
		if (volume <= 4) expect(volumeAtLevel(level)).toBe(restored);
	}
});

// 117a2e15c: both axes retain off-canvas positions imported from CapCut.
test("pixel offsets round-trip on both sides of every canvas until the document limit", () => {
	for (const [width, height] of [
		[320, 180],
		[1080, 1920],
		[4096, 2160],
		[641, 481],
	] as const) {
		const doc = createDocument({
			name: "canvas",
			canvas: { width, height, fps: { num: 30, den: 1 } },
		});
		for (const axis of ["x", "y"] as const) {
			const factor = (axis === "x" ? width : -height) / 2;
			const display = positionDisplay(axis, doc);
			for (
				let quarters = -4 * POSITION_LIMIT - 4;
				quarters <= 4 * POSITION_LIMIT + 4;
				quarters++
			) {
				const expected = quarters / 4;
				expect(
					toStored(display, factor * expected),
					`${width}x${height} ${axis} ${expected}`,
				).toBeCloseTo(
					Math.max(-POSITION_LIMIT, Math.min(expected, POSITION_LIMIT)),
					6,
				);
			}
		}
	}
});

// 48c09547b: the cover/playhead of an exported selection uses its local clock.
test("moving the selected clip and playhead together leaves the cover time and isolated duration invariant", () => {
	const sample = sampleDocument();
	for (const track of sample.tracks)
		for (const segment of track.segments) {
			for (const start of [0, 1, 33_367, 29_999_999, 3_600_000_000]) {
				const doc = {
					...sample,
					tracks: [{ ...track, segments: [{ ...segment, at_us: start }] }],
				};
				for (const offset of [
					-1,
					0,
					1,
					Math.floor(segment.duration_us / 2),
					segment.duration_us - 1,
					segment.duration_us,
					segment.duration_us * 2,
				]) {
					const selection = exportSelection(doc, segment.id, start + offset);
					const message = `${segment.id}, start=${start}, offset=${offset}`;
					expect(selection.available, message).toBe(true);
					expect(documentDuration(selection.doc), message).toBe(
						segment.duration_us,
					);
					expect(
						selection.doc.tracks.flatMap((t) =>
							t.segments.map((s) => [s.id, s.at_us]),
						),
						message,
					).toEqual([[segment.id, 0]]);
					expect(selection.playheadUs, message).toBe(
						Math.max(0, Math.min(segment.duration_us - 1, offset)),
					);
				}
			}
		}
});

// b2a2b2a7f: the displayed Mac/PC clipboard chords mean the same edit.
test("all letter, case, Shift and Alt combinations give equivalent Cmd and Ctrl clipboard actions", () => {
	for (const lower of "abcdefghijklmnopqrstuvwxyz")
		for (const key of [lower, lower.toUpperCase()]) {
			for (const shiftKey of [false, true])
				for (const altKey of [false, true]) {
					const press = {
						key,
						code: `Key${lower.toUpperCase()}`,
						shiftKey,
						altKey,
					};
					const mac = menuKeyOf({ ...press, ctrlKey: false, metaKey: true });
					const pc = menuKeyOf({ ...press, ctrlKey: true, metaKey: false });
					if (lower === "s" && shiftKey && !altKey) {
						expect(pc).toBe("extract-audio");
						expect(mac).toBeNull();
						continue;
					}
					expect(pc, JSON.stringify(press)).toBe(mac);
					const actions: Record<string, MenuKey> = shiftKey
						? { c: "copy-attributes", v: "paste-attributes" }
						: { c: "copy", x: "cut", v: "paste" };
					expect(mac, JSON.stringify(press)).toBe(
						altKey ? null : (actions[lower] ?? null),
					);
				}
		}
});

// 6e6fb780e: a refusal identifies the animated field separately from its static value.
test("every labelled field preserves the distinction between a rejected value and its keyframes", () => {
	for (const [field, label] of Object.entries(FIELD_LABELS)) {
		for (const keyframes of [false, true]) {
			const item = { field, keyframes, owner: "segment" as const, id: "clip" };
			const refused = {
				code: "draft_refused",
				message: "original",
				fields: [item, item],
			};
			const displayed = refusalReason(refused);
			expect(displayed, field).toContain(
				`(${label}${keyframes ? " 키프레임" : ""})`,
			);
			expect(
				refusalReason({
					...refused,
					fields: [item, { ...item, field: "unknown-field" }],
				}),
			).toBe("original");
		}
	}
});

// 5dfa2ee17: opening a saved project uses its compatible style ahead of the frame default.
test("the editor respects every registered frame and script style pairing", () => {
	const empty = createDocument({ name: "style pairs" });
	for (const frame of FRAMES) {
		expect(styleFor({ ...empty, frame: frame.id }, frame)?.id).toBe(
			frame.default_style,
		);
		for (const style of STYLES) {
			const expected = styleFrames(style).includes(frame.id)
				? style.id
				: frame.default_style;
			expect(
				styleFor({ ...empty, frame: frame.id, style: style.id }, frame)?.id,
				`${frame.id}/${style.id}`,
			).toBe(expected);
		}
	}
});

// c2897e9ff, 7ab21cf31: the panel prices the spoken text and never displays a positive tiny price as zero.
test("Korean speech estimates are invariant under replacing a term with its spoken form and stay positive below the display precision", () => {
	const now = new Date("2026-11-30T12:00:00Z");
	const model = {
		price: {
			unit: "character" as const,
			per: 1000,
			usd: 0.004,
			source_url: "https://example.com/pricing",
			checked_on: "2026-11-30",
		},
	};
	for (let repetitions = 1; repetitions <= 48; repetitions++) {
		const written = Array(repetitions).fill("24시간").join(" ");
		const spoken = Array(repetitions).fill("이십사 시간").join(" ");
		const line = (input: string) =>
			estimatedCostText("audio", model, input, "ko", {}, now);
		const usd = (spoken.length * 0.004) / 1000;
		expect(line(`  ${written}  `), String(repetitions)).toBe(line(spoken));
		expect(line(spoken)).toBe(
			usd < 0.0001
				? "예상 금액 $0.0001 미만"
				: `예상 금액 약 $${Number(usd.toFixed(4))}`,
		);
	}
});

// 58c7fa7f9, fcf33e654: comparing builds tells the person which program and folder can be refreshed.
test("build age depends on relative time and only an older daemon names its program folder", () => {
	const epoch = Date.UTC(2026, 10, 9);
	for (const days of [-180, -2, 0, 31, 365]) {
		const built = epoch + days * 86_400_000;
		const page = {
			git_sha: "a".repeat(40),
			source_stamp: "original",
			built_at: new Date(built).toISOString(),
		};
		for (const offset of [-86_400_000, -1000, 1000, 86_400_000]) {
			const daemon = {
				...page,
				started_at: new Date(built + offset).toISOString(),
				program_root: `/fixture/폴더 ${days}`,
			};
			expect(buildBanner(daemon, page)).toBeNull();
			const banner = buildBanner({ ...daemon, source_stamp: "edited" }, page);
			expect(banner?.older).toBe(offset < 0 ? "daemon" : "page");
			expect(banner?.text.includes(daemon.program_root)).toBe(offset < 0);
			if (offset < 0) expect(banner?.text).toContain("그 프로그램 폴더의 CLI");
		}
	}
});

test("the desktop picker recognizes still pictures when the platform omits a MIME type", () => {
	for (const ext of ["png", "BMP", "tif", "TIFF", "heic", "HEIF", "avif"]) {
		expect(isMediaFile({ name: `still.${ext}`, type: "" })).toBe(true);
		expect(DESKTOP_MEDIA_ACCEPT.split(",")).toContain(`.${ext.toLowerCase()}`);
	}
	expect(isMediaFile({ name: "picture", type: "image/png" })).toBe(true);
});

test("the desktop picker and drop take the sound, video and picture names the importer reads", () => {
	for (const ext of ["m4b", "CAF", "amr", "ogv", "jfif", "apng"]) {
		expect(isMediaFile({ name: `take.${ext}`, type: "" })).toBe(true);
		expect(DESKTOP_MEDIA_ACCEPT.split(",")).toContain(`.${ext.toLowerCase()}`);
	}
	// TypeScript shares .ts, so it is not one of them
	expect(isMediaFile({ name: "clip.ts", type: "" })).toBe(false);
});

// b3786bf7d, e95ca6283: reject nonmedia drops before any daemon request and describe the rejected file by name.
test("unsupported file drops always leave a readable local error and do not contact the daemon", async () => {
	const original = globalThis.fetch;
	let requests = 0;
	globalThis.fetch = (async () => {
		requests++;
		throw new Error("unexpected network call");
	}) as unknown as typeof fetch;
	try {
		const editor = new DocumentEditor("fixture");
		for (const stem of ["file", "자료 1", "many.parts.in.name"])
			for (const suffix of [".txt", ".md", ".tsv", ".zip", ""])
				for (const type of ["", "text/plain", "application/octet-stream"]) {
					const file = new File(["not media"], stem + suffix, { type });
					expect(await editor.importMedia(file)).toBeUndefined();
					const reason = editor.store.get().error;
					expect(reason).toContain(file.name);
					expect(reason).toContain("오디오 파일");
					expect(requests).toBe(0);
				}
	} finally {
		globalThis.fetch = original;
	}
});
