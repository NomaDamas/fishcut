// The cut stage made CapCut식 (#1142), the command side: what the screen sends and the pure rules it draws with.
// 왼쪽 지우기 / 오른쪽 지우기 are one segment.trim each through the real command runner and history; a split's right
// part and an undo's restored segment are the ids the screen then selects; 시간 표시, 훑기, the 음량 막대 reading, the
// zoom about the playhead and the overlay row height are pure functions and view state. The screen side is
// cut-stage.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import { History } from "@fishcut/core/history";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	deleteSideCommand,
	splitAt,
	transformCommands,
	trimCommand,
} from "../src/features/edit/index.ts";
import {
	type Clock,
	Playback,
	shownTime,
} from "../src/features/playback/index.ts";
import type { CommandJson } from "../src/shared/api/index.ts";
import { durationTimecode, timecodeOf } from "../src/shared/lib/time.ts";
import {
	alignPosition,
	inspectorTabs,
} from "../src/widgets/inspector/lib/tabs.ts";
import { playheadScroll, timeToX } from "../src/widgets/timeline/lib/scale.ts";
import {
	rowHeight,
	TRACK_HEIGHT_STEPS,
	trackClass,
} from "../src/widgets/timeline/lib/track-height.ts";
import { trimGapWarning } from "../src/widgets/timeline/lib/trim-gap.ts";
import { meterFill } from "../src/widgets/transport/lib/meter.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

/** The sample with its main track's magnet on: clips a (0-2 s) and b (2-4 s). */
function magnet(): VideoDocument {
	const r = runner.apply(
		sampleDocument(),
		{ type: "track.set_main", params: { track_id: "trk_main" } },
		{ actor: "human" },
	);
	if (!r.ok) throw new Error("set_main");
	return r.doc;
}

const main = (doc: VideoDocument) =>
	(doc.tracks.find((t) => t.id === "trk_main")?.segments ?? []).map((s) => [
		s.id,
		s.at_us,
		s.duration_us,
	]);

function run(doc: VideoDocument, c: CommandJson | CommandJson[] | null) {
	if (!c) throw new Error("no command");
	const r = runner.apply(doc, c as never, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r));
	return r.doc;
}

describe("왼쪽 지우기 / 오른쪽 지우기", () => {
	// covers(command): segment-delete-side
	test("one trim to the playhead; the magnet closes the gap; nothing outside the segment", () => {
		const doc = magnet();
		// clip b is 2-4 s; the playhead at 3 s
		const left = deleteSideCommand(doc, "seg_clip_b", "left", 3_000_000);
		expect(left).toEqual({
			type: "segment.trim",
			params: { segment_id: "seg_clip_b", edge: "start", to_us: 3_000_000 },
		});
		expect(main(run(doc, left))).toEqual([
			["seg_clip_a", 0, 2_000_000],
			["seg_clip_b", 2_000_000, 1_000_000],
		]);
		const right = deleteSideCommand(doc, "seg_clip_a", "right", 1_500_000);
		expect(main(run(doc, right))).toEqual([
			["seg_clip_a", 0, 1_500_000],
			["seg_clip_b", 1_500_000, 2_000_000],
		]);
		// one history entry each
		const h = new History(runner, doc);
		h.apply(left as never, { actor: "human", label: "왼쪽 지우기" });
		expect(h.entries.map((e) => e.label)).toEqual(["왼쪽 지우기"]);
		// no selection, a playhead outside or on an edge, a locked track: nothing to send
		expect(deleteSideCommand(doc, null, "left", 3_000_000)).toBeNull();
		expect(deleteSideCommand(doc, "seg_clip_b", "left", 5_000_000)).toBeNull();
		expect(deleteSideCommand(doc, "seg_clip_b", "right", 2_000_000)).toBeNull();
		const locked = run(doc, {
			type: "track.set",
			params: { track_id: "trk_main", locked: true },
		});
		expect(
			deleteSideCommand(locked, "seg_clip_b", "left", 3_000_000),
		).toBeNull();
	});
});

describe("왼쪽 지우기 / 오른쪽 지우기 before a segment bound to words (#1814)", () => {
	/** The magnet sample with clip b bound to words: it stays at 2 s whatever happens to clip a. */
	function bound(): VideoDocument {
		const doc = magnet();
		return {
			...doc,
			tracks: doc.tracks.map((t) =>
				t.id === "trk_main"
					? {
							...t,
							segments: t.segments.map((s) =>
								s.id === "seg_clip_b"
									? {
											...s,
											anchors: {
												start: {
													word_id: "w_2",
													edge: "start" as const,
													offset_us: 0,
												},
											},
										}
									: s,
							),
						}
					: t,
			),
		};
	}

	// 6a8e21175: every frame the trim removes leaves exactly that much extra space before a pinned clip.
	test("each interior frame gives the same cut through the button and drag, and only a pinned successor leaves a gap", () => {
		for (const pinned of [false, true]) {
			const doc = pinned ? bound() : magnet();
			const [clip, next] =
				doc.tracks.find((t) => t.id === "trk_main")?.segments ?? [];
			if (!clip || !next) throw new Error("missing main clips");
			for (let at = 100_000; at < clip.duration_us; at += 100_000) {
				const button = deleteSideCommand(doc, clip.id, "right", at);
				if (!button) throw new Error(`no trim at ${at}`);
				const drag = trimCommand(doc, clip, "end", at);
				expect(drag).toEqual(button);
				const after = run(doc, drag);
				expect(main(after)).toEqual([
					[clip.id, 0, at],
					[next.id, pinned ? next.at_us : at, next.duration_us],
				]);
				const gap = trimGapWarning(doc, after, "trk_main");
				if (pinned)
					expect(gap).toContain(`${(next.at_us - at) / 1_000_000}s 틈`);
				else expect(gap).toBeUndefined();
			}
		}
	});
	// covers(command): segment-delete-side
	test("the button and a dragged edge to the same time are both taken and leave the same gap (as a split and a delete would)", () => {
		const doc = bound();
		expect(
			main(run(doc, deleteSideCommand(doc, "seg_clip_a", "right", 1_500_000))),
		).toEqual([
			["seg_clip_a", 0, 1_500_000],
			["seg_clip_b", 2_000_000, 2_000_000],
		]);
		expect(
			main(run(doc, deleteSideCommand(doc, "seg_clip_a", "left", 500_000))),
		).toEqual([
			["seg_clip_a", 0, 1_500_000],
			["seg_clip_b", 2_000_000, 2_000_000],
		]);
		const clip = doc.tracks
			.find((t) => t.id === "trk_main")
			?.segments.find((s) => s.id === "seg_clip_a");
		if (!clip) throw new Error("no clip a");
		const drag = trimCommand(doc, clip, "end", 1_500_000);
		expect(drag).toEqual(
			deleteSideCommand(doc, "seg_clip_a", "right", 1_500_000) as CommandJson,
		);
		expect(main(run(doc, drag))).toEqual([
			["seg_clip_a", 0, 1_500_000],
			["seg_clip_b", 2_000_000, 2_000_000],
		]);
	});

	test("the warning a dragged edge gets names the bound clip and the gap it left; nothing else warns", () => {
		const doc = bound();
		const clip = doc.tracks
			.find((t) => t.id === "trk_main")
			?.segments.find((s) => s.id === "seg_clip_a");
		if (!clip) throw new Error("no clip a");
		const shorter = run(doc, trimCommand(doc, clip, "end", 1_500_000));
		const warning = trimGapWarning(doc, shorter, "trk_main");
		expect(warning).toContain("앞에 0.5s 틈이 남았습니다");
		expect(warning).toContain("단어에 묶인 조각이라 자석이 당기지 않습니다");
		// growing it back closes the gap it left: no warning
		const back = run(
			shorter,
			trimCommand(
				shorter,
				{ ...clip, duration_us: 1_500_000 },
				"end",
				2_000_000,
			),
		);
		expect(trimGapWarning(shorter, back, "trk_main")).toBeUndefined();
		// another track, and the same trim with the magnet off, do not warn
		expect(trimGapWarning(doc, shorter, "trk_text")).toBeUndefined();
		const off = run(doc, {
			type: "track.set_main",
			params: { track_id: "trk_main", magnet: false },
		});
		const offShorter = run(off, trimCommand(off, clip, "end", 1_500_000));
		expect(trimGapWarning(off, offShorter, "trk_main")).toBeUndefined();
		// a clip with nothing bound after it pulls the next one: no gap, no warning
		const free = magnet();
		const freeShorter = run(free, trimCommand(free, clip, "end", 1_500_000));
		expect(trimGapWarning(free, freeShorter, "trk_main")).toBeUndefined();
	});
});

describe("the selection after a split and after an undo", () => {
	// covers(command): split-select-right
	test("the split's new id is the right part", () => {
		const doc = magnet();
		const commands = splitAt(doc, 1_000_000, "seg_clip_a");
		expect(commands).toHaveLength(1);
		const right = commands[0]?.params.new_id;
		const after = run(doc, commands);
		const seg = after.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === right);
		expect(seg?.at_us).toBe(1_000_000);
		expect(seg?.duration_us).toBe(1_000_000);
	});

	// covers(command): undo-select-restored
	test("an undone delete brings the same segment id back (the one the screen selects)", () => {
		const h = new History(runner, magnet());
		h.apply(
			{ type: "segment.delete", params: { segment_id: "seg_clip_a" } },
			{ actor: "human", label: "조각 지우기" },
		);
		const had = new Set(
			h.doc.tracks.flatMap((t) => t.segments.map((s) => s.id)),
		);
		h.undo();
		const back = h.doc.tracks
			.flatMap((t) => t.segments)
			.filter((s) => !had.has(s.id))
			.map((s) => s.id);
		// the words-bound title on clip a went with it (딸린 조각, #1626) and comes back too; the screen selects the
		// main track's one
		expect(back).toEqual(["seg_clip_a", "seg_title"]);
	});
});

describe("시간 표시", () => {
	// covers(command): timeline-timecode
	test("hh:mm:ss:ff for times (the frame a time falls in) and lengths (to the nearest frame)", () => {
		const fps = { num: 30, den: 1 };
		expect(timecodeOf(4_033_334, fps)).toBe("00:00:04:01");
		expect(timecodeOf(20_000_000, fps)).toBe("00:00:20:00");
		expect(durationTimecode(9_933_333, fps)).toBe("00:00:09:28");
		expect(timecodeOf(3_723_500_000, fps)).toBe("01:02:03:15");
		expect(durationTimecode(34_000, fps)).toBe("00:00:00:01");
		// At nonstandard rates the last microsecond before a frame still belongs to its predecessor.
		expect(timecodeOf(137_931, { num: 29, den: 1 })).toBe("00:00:00:03");
		expect(timecodeOf(137_932, { num: 29, den: 1 })).toBe("00:00:00:04");
		expect(timecodeOf(9_933_333, fps)).toBe("00:00:09:27");
		expect(timecodeOf(-5, fps)).toBe("00:00:00:00");
		// 29.97: frames count to the nominal 30
		expect(timecodeOf(1_000_000, { num: 30000, den: 1001 })).toBe(
			"00:00:00:29",
		);
	});
});

describe("훑기 and the 음량 막대", () => {
	const clock = (): Clock => ({
		now: () => 0,
		frame: () => 1,
		cancel: () => {},
	});

	// covers(command): timeline-hover-scrub
	test("the scrub time is what the preview shows; the playhead stays; a seek or play ends it", () => {
		const p = new Playback(clock());
		p.setDuration(10_000_000);
		p.seek(4_000_000);
		p.scrub(7_500_000);
		expect(p.state.time_us).toBe(4_000_000);
		expect(shownTime(p.state)).toBe(7_500_000);
		p.scrub(99_000_000);
		expect(p.state.scrub_us).toBe(10_000_000);
		p.setDuration(6_000_000);
		expect(shownTime(p.state)).toBe(6_000_000);
		expect(p.state.time_us).toBe(4_000_000);
		p.setDuration(8_000_000);
		expect(shownTime(p.state)).toBe(6_000_000);
		p.seek(2_000_000);
		p.setDuration(7_000_000);
		expect(p.state.scrub_us).toBeNull();
		expect(shownTime(p.state)).toBe(2_000_000);
		p.scrub(3_000_000);
		p.play();
		expect(p.state.scrub_us).toBeNull();
		p.scrub(5_000_000);
		expect(p.state.scrub_us).toBeNull();
	});

	// covers(command): player-level-meter
	test("a bar fills on a -60..0 dB scale and the levels start silent", () => {
		expect(new Playback(clock()).levels.get()).toEqual({ l: 0, r: 0 });
		expect(meterFill(0)).toBe(0);
		expect(meterFill(1)).toBe(1);
		expect(meterFill(0.001)).toBe(0);
		expect(meterFill(0.5)).toBeCloseTo(1 - 6.0206 / 60, 3);
		expect(meterFill(2)).toBe(1);
	});
});

describe("zoom about the playhead", () => {
	// covers(command): timeline-zoom-playhead
	test("the playhead keeps its place on screen; off screen it comes to the middle", () => {
		const head = 150;
		const from = 60;
		const to = 135;
		const t = 4_000_000;
		// on screen at 240px into the lanes with no scroll
		const left = playheadScroll(t, from, to, 0, 1400, head);
		expect(timeToX(t, to) - left).toBeCloseTo(timeToX(t, from), 6);
		// off screen (scrolled past it): the middle of the lanes
		const far = 40_000_000;
		const mid = playheadScroll(far, from, to, 0, 1400, head);
		expect(timeToX(far, to) - mid).toBe((1400 - head) / 2);
		// never a negative scroll
		expect(playheadScroll(0, from, to, 0, 1400, head)).toBe(0);
	});
});

describe("overlay rows", () => {
	// covers(command): overlay-row-frames
	test("a person's overlay track with video or pictures is taller than a thin row and shorter than the main track", () => {
		const clip = { kind: "video" } as const;
		expect(
			trackClass({ type: "visual", name: "visual", segments: [clip] }),
		).toBe("overlay");
		expect(trackClass({ type: "visual", name: "visual", segments: [] })).toBe(
			"thin",
		);
		// Registered frame tracks stay compact, as do text tracks.
		expect(
			trackClass({ type: "visual", name: "제목", segments: [clip] }, true),
		).toBe("thin");
		expect(
			trackClass({
				type: "visual",
				name: "visual",
				segments: [{ kind: "text" }],
			}),
		).toBe("thin");
		for (const { id } of TRACK_HEIGHT_STEPS) {
			expect(rowHeight("overlay", id)).toBeGreaterThan(rowHeight("audio", id));
			expect(rowHeight("overlay", id)).toBeLessThan(rowHeight("main", id));
		}
	});
	test("imported named and unnamed video tracks have thumbnail height without a Fishcut main designation", () => {
		for (const [name, count] of [
			["main", 5],
			["", 2],
		] as const) {
			const segments = Array.from(
				{ length: count },
				() => ({ kind: "video" }) as const,
			);
			const cls = trackClass({
				type: "visual",
				name,
				segments,
			});
			expect(cls).toBe("overlay");
			expect(rowHeight(cls, "default")).toBe(40);
		}
	});
});

describe("a drag that ends where it began", () => {
	// covers(command): timeline-drag-guide
	test("a move the magnet puts back and a trim back to its edge are one gesture with no history entry", () => {
		const h = new History(runner, magnet());
		for (const [type, params] of [
			["segment.move", { segment_id: "seg_clip_a", at_us: 66_667 }],
			[
				"segment.trim",
				{ segment_id: "seg_clip_b", edge: "end", to_us: 4_000_000 },
			],
		] as const) {
			h.begin({ actor: "human", label: "끌기" });
			h.update({ type, params } as never);
			expect(h.commit(), type).toBeUndefined();
		}
		expect(h.entries).toHaveLength(0);
	});
});

describe("the inspector's tabs and 정렬", () => {
	// covers(command): inspector-tabs
	test("tabs by kind; 정렬 puts the contained picture's box on an edge as one set_transform", () => {
		const ids = (kind: string, sound: boolean, animation: boolean) =>
			inspectorTabs(kind, kind, { sound, animation }).map(
				(t) => `${t.id}:${t.label}`,
			);
		expect(ids("video", true, false)).toEqual(["main:동영상", "audio:오디오"]);
		expect(ids("image", false, false)).toEqual(["main:이미지"]);
		expect(ids("audio", true, false)).toEqual(["main:오디오"]);
		expect(ids("text", false, true)).toEqual([
			"main:글자",
			"animation:애니메이션",
		]);
		// CapCut식 order with the #1160 tabs: kind, 오디오, 속도, 애니메이션, 조정, AI 화풍
		expect(
			inspectorTabs("video", "video", {
				sound: true,
				animation: false,
				speed: true,
				adjust: true,
				restyle: true,
			}).map((t) => t.label),
		).toEqual(["동영상", "오디오", "속도", "조정", "AI 화풍"]);
		// a 1920x1080 clip in a 1080x1920 canvas fills the width: x edges are the middle, y edges move it
		const canvas = { width: 1080, height: 1920 };
		const clip = { width: 1920, height: 1080 };
		const one = { x: 1, y: 1 };
		expect(alignPosition(canvas, clip, one, "x", -1)).toBe(0);
		const top = alignPosition(canvas, clip, one, "y", -1);
		expect(top).toBeCloseTo(-(1 - (1080 * (1080 / 1920)) / 1920), 6);
		expect(alignPosition(canvas, clip, one, "y", 1)).toBe(-top);
		expect(alignPosition(canvas, clip, { x: 0.5, y: 0.5 }, "x", 1)).toBe(0.5);
		expect(alignPosition(canvas, clip, one, "y", 0)).toBe(0);
		const doc = magnet();
		const seg = doc.tracks
			.flatMap((t) => t.segments)
			.find((s) => s.id === "seg_clip_a");
		if (!seg) throw new Error("seg_clip_a");
		const after = run(doc, transformCommands(doc, seg, { y: top }, 0));
		expect(
			after.tracks.flatMap((t) => t.segments).find((s) => s.id === "seg_clip_a")
				?.props.y,
		).toBeCloseTo(top, 6);
	});
});
