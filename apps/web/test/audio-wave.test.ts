// The audio waveform size and a video's own sound (#1177), the command side. 오디오 파형 크기 (30%, 60%, 100%) is a
// view setting on this device, not the document; a video's sound band draws its waveform
// from the same peaks and columns as a sound clip, its height following the volume (CapCut식 music-03: -6 dB reads
// lower); the volume line and the fade handles on a video send the inspector's own segment.set_audio, one batch
// each. The screen side is audio-wave.e2e.test.ts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import {
	hashDocument,
	type Segment,
	type VideoDocument,
} from "@fishcut/core/document";
import { sounds } from "@fishcut/core/planner";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	dbToVolume,
	fadeCommand,
	volumeLineCommand,
	volumeToDb,
} from "../src/features/edit/index.ts";
import type { CommandJson } from "../src/shared/api/index.ts";
import {
	DEFAULT_WAVE_SIZE,
	keepsFrames,
	WAVE_SIZES,
} from "../src/widgets/timeline/lib/wave-size.ts";
import { waveColumns } from "../src/widgets/timeline/lib/waveform.ts";
import {
	readTimelineView,
	setWaveSize,
	timelineView,
	WAVE_SIZE_KEY,
} from "../src/widgets/timeline/model/view.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
function run(doc: VideoDocument, c: CommandJson) {
	const r = runner.apply(doc, c as never, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}
const seg = (doc: VideoDocument, id: string): Segment => {
	for (const t of doc.tracks)
		for (const s of t.segments) if (s.id === id) return s;
	throw new Error(`no segment ${id}`);
};

function fakeStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
		removeItem: (k: string) => void map.delete(k),
		map,
	};
}
let storage: ReturnType<typeof fakeStorage>;
beforeEach(() => {
	storage = fakeStorage();
	(globalThis as { localStorage?: unknown }).localStorage = storage;
});
afterEach(() => {
	delete (globalThis as { localStorage?: unknown }).localStorage;
	timelineView.set({
		trackHeight: "default",
		trackNames: true,
		waveSize: 30,
		snap: true,
	});
});

describe("오디오 파형 크기", () => {
	// covers(command): audio-wave-size
	test("30% (default), 60%, 100% as a view setting on this device; 100% drops the frame previews; the document untouched", () => {
		const doc = sampleDocument();
		const hash = hashDocument(doc);
		expect(WAVE_SIZES.map((x) => x.label)).toEqual(["30%", "60%", "100%"]);
		expect(DEFAULT_WAVE_SIZE).toBe(30);
		expect(readTimelineView().waveSize).toBe(30);
		setWaveSize(100);
		expect(storage.map.get(WAVE_SIZE_KEY)).toBe("100");
		expect(timelineView.get().waveSize).toBe(100);
		expect(readTimelineView().waveSize).toBe(100);
		expect(keepsFrames(30)).toBe(true);
		expect(keepsFrames(60)).toBe(true);
		expect(keepsFrames(100)).toBe(false);
		// a value it does not know falls back to 30%
		storage.map.set(WAVE_SIZE_KEY, "45");
		expect(readTimelineView().waveSize).toBe(30);
		setWaveSize(30);
		expect(storage.map.size).toBe(0);
		expect(hashDocument(doc)).toBe(hash);
	});
});

describe("a video's own sound", () => {
	const peaks = { rate: 200, values: new Uint8Array(4000).fill(200) };

	// covers(command): video-sound-band
	test("a video with sound draws its waveform from the same columns as a sound clip; the height follows the volume", () => {
		const doc = sampleDocument();
		const clip = seg(doc, "seg_clip_a");
		expect(sounds(doc.assets.find((a) => a.id === clip.asset_id))).toBe(true);
		const at = (s: Segment) => waveColumns(s, peaks, 100, 0, 50)[25] ?? 0;
		const loud = at(clip);
		const quiet = at(
			seg(run(doc, volumeLineCommand(clip, 0.125)), "seg_clip_a"),
		);
		expect(loud).toBeGreaterThan(0);
		// -6 dB reads lower by 6 dB of the 48 dB scale (CapCut식 music-03)
		const minus6 = {
			...clip,
			props: { ...clip.props, volume: dbToVolume(-6) },
		};
		expect(loud - at(minus6)).toBeCloseTo(6 / 48, 2);
		expect(quiet).toBeLessThan(loud);
		// a video without sound has no band
		expect(
			sounds({
				...doc.assets[0],
				props: { ...doc.assets[0]?.props, has_audio: false },
			} as never),
		).toBe(false);
	});

	// covers(command): clip-volume-line
	test("the volume line and the fade handles on a video send segment.set_audio, one batch each", () => {
		let doc = sampleDocument();
		const clip = seg(doc, "seg_clip_a");
		const line = volumeLineCommand(clip, 0.25);
		expect(line.type).toBe("segment.set_audio");
		doc = run(doc, line);
		expect(volumeToDb(Number(seg(doc, "seg_clip_a").props.volume))).toBe(0);
		doc = run(doc, volumeLineCommand(seg(doc, "seg_clip_a"), 0.125));
		expect(volumeToDb(Number(seg(doc, "seg_clip_a").props.volume))).toBe(-6);
		doc = run(doc, fadeCommand(doc, seg(doc, "seg_clip_a"), "in", 500_000));
		doc = run(doc, fadeCommand(doc, seg(doc, "seg_clip_a"), "out", 400_000));
		const s = seg(doc, "seg_clip_a");
		expect([s.props.fade_in_us, s.props.fade_out_us]).toEqual([
			500_000, 400_000,
		]);
	});
});
