// 같은 원본 캡처의 연속 (#1951): the style check's `capture_run` warns when picture cuts of one source run back to back on
// the screen track beyond CAPTURE_RUN_MAX. "One source" is what the document records: the capture a crop says it was cut
// out of (`provenance.params.capture_source`, a sha256 set by agents with CAPTURE_PROVIDER), else the asset's own file.
// A video or GIF cut ends a run. A cut is what the viewer sees: the halves of one split picture are one cut. The level
// is warn, so the report stays ok.
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	CAPTURE_PROVIDER,
	captureSourceOf,
	createDocument,
	type VideoDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { CAPTURE_RUN_MAX, checkStyle, findFrame, findStyle } from "./index.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const US = 1_000_000;
/** sha256-shaped ids of captures: the full capture file a crop was cut from. */
const THREADS = "a".repeat(64);
const LUMA = "b".repeat(64);

function apply(
	doc: VideoDocument,
	commands: Command | Command[],
): VideoDocument {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 1));
	return r.doc;
}

/** A letterbox video with the dev-demo style and an empty screen track (the cuts below are placed by hand). */
const base = (): VideoDocument =>
	apply(createDocument({ name: "capture-run" }), {
		type: "frame.apply",
		params: { frame: "letterbox", style: "dev-demo" },
	});

let counter = 0;

/**
 * A picture cut `id` at `at`..`at + duration` of its own file (`file`: the sha256 of that file). `from` is the capture it
 * was cut out of; without it the asset records nothing about where it came from (a plain imported picture).
 */
function crop(
	id: string,
	at: number,
	from: string | undefined,
	file = `${(counter++).toString(16).padStart(8, "0")}${"c".repeat(56)}`,
	duration = 2 * US,
): Command {
	return {
		type: "segment.add",
		params: {
			track_id: "trk_screen",
			id,
			at_us: at,
			duration_us: duration,
			asset: {
				id: `asset_${id}`,
				kind: "image",
				source: { root: "project", path: `screen/${id}.png`, sha256: file },
				props: { width: 1080, height: 900 },
				...(from === undefined
					? {}
					: {
							provenance: {
								provider: CAPTURE_PROVIDER,
								recipe_hash: file,
								params: { capture_source: from },
							},
						}),
			},
		},
	};
}

/** A GIF (a video file) on the screen track. */
const gif = (id: string, at: number): Command => ({
	type: "segment.add",
	params: {
		track_id: "trk_screen",
		id,
		at_us: at,
		duration_us: 2 * US,
		asset: {
			id: `asset_${id}`,
			kind: "video",
			source: {
				root: "project",
				path: `screen/${id}.mp4`,
				sha256: `${(counter++).toString(16).padStart(8, "0")}${"d".repeat(56)}`,
			},
			props: { duration_us: 2 * US, width: 480, height: 480, has_audio: false },
		},
	},
});

/** The same, in a frame and style whose style check judges little besides the screen track (so `report.ok` can hold). */
const tapSkit = (): VideoDocument =>
	apply(createDocument({ name: "capture-run-tap-skit" }), {
		type: "frame.apply",
		params: { frame: "fullscreen-top-text", style: "tap-skit" },
	});

/** Cuts in a row, 2 s each from `at`: `froms` says which capture each crop was cut from (undefined: records nothing). */
function row(
	froms: readonly (string | "gif" | undefined)[],
	at = 3 * US,
): Command[] {
	return froms.map((from, i) =>
		from === "gif"
			? gif(`seg_${i}`, at + i * 2 * US)
			: crop(`seg_${i}`, at + i * 2 * US, from),
	);
}

function captureRun(
	doc: VideoDocument,
	frameId = "letterbox",
	styleId = "dev-demo",
) {
	const frame = findFrame(frameId);
	const style = findStyle(styleId);
	if (!frame || !style) throw new Error("templates missing");
	const report = checkStyle(doc, style, frame);
	return { item: report.checks.find((c) => c.id === "capture_run"), report };
}

const must = <T>(v: T | undefined): T => {
	if (v === undefined) throw new Error("the check has no capture_run item");
	return v;
};

describe("style check capture_run (#1951)", () => {
	test("the real case: crops of one Threads capture run back to back and warn", () => {
		const n = 7;
		const doc = apply(base(), row(Array(n).fill(THREADS)));
		const { item, report } = captureRun(doc);
		expect(must(item).level).toBe("warn");
		expect(must(item).ok).toBe(false);
		expect(must(item).value).toBe(
			"넘는 곳 1곳, 가장 긴 같은 원본 7컷(seg_0~seg_6, 3.00초~17.00초)",
		);
		expect(must(item).limit).toBe(
			`같은 원본의 사진 컷이 연달아 ${CAPTURE_RUN_MAX}컷 이하`,
		);
		expect(report.checks.filter((c) => !c.ok).map((c) => c.id)).toContain(
			"capture_run",
		);
	});

	test("a warning: the report is ok with the run exactly when it is ok without it", () => {
		// tap-skit judges only the duration and the gaps besides capture_run, so a document of picture cuts can be ok
		const run = apply(tapSkit(), row(Array(4).fill(THREADS), 0));
		const broken = apply(tapSkit(), row([THREADS, LUMA, THREADS, LUMA], 0));
		const withRun = captureRun(run, "fullscreen-top-text", "tap-skit");
		const without = captureRun(broken, "fullscreen-top-text", "tap-skit");
		expect(must(withRun.item).ok).toBe(false);
		expect(must(without.item).ok).toBe(true);
		expect(without.report.ok).toBe(true);
		expect(withRun.report.ok).toBe(without.report.ok);
		// capture_run is the only difference between the two reports
		const failing = (r: typeof withRun) =>
			r.report.checks.filter((c) => !c.ok).map((c) => c.id);
		expect(failing(withRun)).toEqual([...failing(without), "capture_run"]);
	});

	test(`the threshold: ${CAPTURE_RUN_MAX} cuts in a row pass, the next one warns`, () => {
		const atLimit = apply(base(), row(Array(CAPTURE_RUN_MAX).fill(THREADS)));
		expect(must(captureRun(atLimit).item).ok).toBe(true);
		expect(must(captureRun(atLimit).item).value).toBe(
			`가장 긴 같은 원본 ${CAPTURE_RUN_MAX}컷(seg_0~seg_2, 3.00초~9.00초)`,
		);
		const over = apply(base(), row(Array(CAPTURE_RUN_MAX + 1).fill(THREADS)));
		expect(must(captureRun(over).item).ok).toBe(false);
	});

	test("sources that alternate pass: no run is longer than one cut", () => {
		const doc = apply(
			base(),
			row([THREADS, LUMA, THREADS, LUMA, THREADS, LUMA, THREADS]),
		);
		const { item } = captureRun(doc);
		expect(must(item).ok).toBe(true);
		expect(must(item).value).toBe(
			"가장 긴 같은 원본 1컷(seg_0, 3.00초~5.00초)",
		);
	});

	test("a cut of another source ends the run: 3 + 1 + 3 passes", () => {
		const doc = apply(
			base(),
			row([THREADS, THREADS, THREADS, LUMA, THREADS, THREADS, THREADS]),
		);
		expect(must(captureRun(doc).item).ok).toBe(true);
	});

	test("a video or GIF cut ends the run: 3 + GIF + 3 passes, the same 7 cuts without it warn", () => {
		const broken = apply(
			base(),
			row([THREADS, THREADS, THREADS, "gif", THREADS, THREADS, THREADS]),
		);
		expect(must(captureRun(broken).item).ok).toBe(true);
		const joined = apply(base(), row(Array(7).fill(THREADS)));
		expect(must(captureRun(joined).item).ok).toBe(false);
	});

	test("several runs: the value counts those over the limit and names the longest", () => {
		const doc = apply(
			base(),
			row([
				THREADS,
				THREADS,
				THREADS,
				THREADS,
				"gif",
				LUMA,
				LUMA,
				LUMA,
				LUMA,
				LUMA,
			]),
		);
		const { item } = captureRun(doc);
		expect(must(item).ok).toBe(false);
		expect(must(item).value).toBe(
			"넘는 곳 2곳, 가장 긴 같은 원본 5컷(seg_5~seg_9, 13.00초~23.00초)",
		);
	});

	test("fallback: crops that record no capture are different files, so they are different sources (what the check cannot see)", () => {
		const doc = apply(base(), row(Array(7).fill(undefined)));
		expect(must(captureRun(doc).item).ok).toBe(true);
	});

	test("fallback: one file on several cuts is one source, as a reused asset or as the same file added twice", () => {
		const SAME = "e".repeat(64);
		const twice = apply(base(), [
			crop("seg_0", 3 * US, undefined, SAME),
			crop("seg_1", 5 * US, undefined, SAME),
			crop("seg_2", 7 * US, undefined, SAME),
			crop("seg_3", 9 * US, undefined, SAME),
		]);
		expect(must(captureRun(twice).item).ok).toBe(false);
		// one asset on four cuts (segment.add with asset_id): the zoom differs per cut, so they are four cuts
		let reused = apply(base(), crop("seg_0", 3 * US, undefined));
		for (const [i, at] of [5, 7, 9].entries())
			reused = apply(reused, [
				{
					type: "segment.add",
					params: {
						track_id: "trk_screen",
						id: `seg_r${i}`,
						asset_id: "asset_seg_0",
						at_us: at * US,
						duration_us: 2 * US,
					},
				},
				{
					type: "segment.set_transform",
					params: { segment_id: `seg_r${i}`, props: { scale_x: 1.25 + i / 4 } },
				},
			]);
		expect(must(captureRun(reused).item).ok).toBe(false);
	});

	test("the full capture and the crops cut from it are one source", () => {
		// the full capture is a cut of its own file; its crops say it is their capture
		const doc = apply(base(), [
			crop("seg_0", 3 * US, undefined, THREADS),
			crop("seg_1", 5 * US, THREADS),
			crop("seg_2", 7 * US, THREADS),
			crop("seg_3", 9 * US, THREADS),
		]);
		expect(must(captureRun(doc).item).ok).toBe(false);
	});

	/** One picture of `duration` from 3 s, cut by `segment.split` at each time of `at` (the halves are seg_0, seg_1, ...). */
	function split(at: readonly number[], duration = 8 * US): VideoDocument {
		let doc = apply(
			base(),
			crop("seg_0", 3 * US, THREADS, undefined, duration),
		);
		for (const [i, t] of at.entries())
			doc = apply(doc, {
				type: "segment.split",
				params: {
					segment_id: `seg_${i}`,
					at_us: t * US,
					new_id: `seg_${i + 1}`,
				},
			});
		return doc;
	}

	// 66e11f925 (#1951): count changes of appearance, independent of how many times the editor split the picture.
	test("the visible cut count equals the number of uninterrupted runs of the same look", () => {
		for (let mask = 0; mask < 32; mask++) {
			let doc = split([4, 5, 6, 8]);
			let cuts = 1;
			for (let i = 0; i < 5; i++) {
				const enlarged = (mask >> i) & 1;
				if (i > 0 && enlarged !== ((mask >> (i - 1)) & 1)) cuts++;
				if (enlarged) {
					doc = apply(doc, {
						type: "segment.set_transform",
						params: {
							segment_id: `seg_${i}`,
							props: { scale_x: 1.5, scale_y: 1.5 },
						},
					});
				}
			}
			const item = must(captureRun(doc).item);
			expect(item.value, `look mask ${mask}`).toContain(`같은 원본 ${cuts}컷(`);
			expect(item.ok, `look mask ${mask}`).toBe(cuts <= CAPTURE_RUN_MAX);
		}
	});

	test("the halves of one split picture are one cut, not one cut each (the viewer sees one shot)", () => {
		const doc = split([5, 7, 9]);
		expect(doc.tracks.find((t) => t.id === "trk_screen")?.segments.length).toBe(
			4,
		);
		const { item } = captureRun(doc);
		expect(must(item).ok).toBe(true);
		expect(must(item).value).toBe(
			"가장 긴 같은 원본 1컷(seg_0~seg_3, 3.00초~11.00초)",
		);
	});

	test("a split cut counts once next to other crops: 3 cuts in 5 segments pass, a 4th cut warns", () => {
		const three = apply(split([5]), [
			crop("seg_x", 11 * US, THREADS),
			crop("seg_y", 13 * US, THREADS),
		]);
		expect(must(captureRun(three).item).ok).toBe(true);
		expect(must(captureRun(three).item).value).toBe(
			`가장 긴 같은 원본 ${CAPTURE_RUN_MAX}컷(seg_0~seg_y, 3.00초~15.00초)`,
		);
		const four = apply(three, crop("seg_z", 15 * US, THREADS));
		expect(must(captureRun(four).item).ok).toBe(false);
	});

	test("halves that look different are two cuts: a zoom on one half, a gap between them", () => {
		const zoomed = apply(split([5, 7]), {
			type: "segment.set_transform",
			params: { segment_id: "seg_1", props: { scale_x: 1.5, scale_y: 1.5 } },
		});
		// seg_0 | seg_1 zoomed | seg_2 (different props from seg_1): three cuts
		expect(must(captureRun(zoomed).item).value).toBe(
			"가장 긴 같은 원본 3컷(seg_0~seg_2, 3.00초~11.00초)",
		);
		// one asset twice with the same props but a second between them: two cuts, not one
		let gapped = apply(base(), crop("seg_0", 3 * US, THREADS));
		gapped = apply(gapped, {
			type: "segment.add",
			params: {
				track_id: "trk_screen",
				id: "seg_1",
				asset_id: "asset_seg_0",
				at_us: 6 * US,
				duration_us: 2 * US,
			},
		});
		expect(must(captureRun(gapped).item).value).toBe(
			"가장 긴 같은 원본 2컷(seg_0~seg_1, 3.00초~8.00초)",
		);
	});

	test("a gap between two cuts does not end the run (screen_gap judges the gap)", () => {
		const doc = apply(base(), [
			crop("seg_0", 3 * US, THREADS),
			crop("seg_1", 5 * US, THREADS),
			crop("seg_2", 8 * US, THREADS),
			crop("seg_3", 10 * US, THREADS),
		]);
		expect(must(captureRun(doc).item).ok).toBe(false);
	});

	test("a cut turned off is not shown, so it neither ends nor joins a run", () => {
		const doc = apply(base(), [
			crop("seg_0", 3 * US, THREADS),
			crop("seg_1", 5 * US, THREADS),
			crop("seg_other", 7 * US, LUMA),
			crop("seg_2", 9 * US, THREADS),
			crop("seg_3", 11 * US, THREADS),
		]);
		expect(must(captureRun(doc).item).ok).toBe(true);
		const off = apply(doc, {
			type: "segment.set_disabled",
			params: { segment_id: "seg_other", disabled: true },
		});
		expect(must(captureRun(off).item).ok).toBe(false);
	});

	test("a hidden screen track is not shown, so its cuts are not judged", () => {
		const doc = apply(base(), row(Array(7).fill(THREADS)));
		expect(must(captureRun(doc).item).ok).toBe(false);
		const hidden = apply(doc, {
			type: "track.set",
			params: { track_id: "trk_screen", hidden: true },
		});
		expect(captureRun(hidden).item).toBeUndefined();
		const shown = apply(hidden, {
			type: "track.set",
			params: { track_id: "trk_screen", hidden: false },
		});
		expect(must(captureRun(shown).item).ok).toBe(false);
	});

	test("nothing to judge without a picture cut: no item", () => {
		expect(captureRun(base()).item).toBeUndefined();
		const onlyGif = apply(base(), gif("seg_gif", 3 * US));
		expect(captureRun(onlyGif).item).toBeUndefined();
	});

	test("captureSourceOf reads the capture an asset says it was cut from, and nothing else", () => {
		const doc = apply(base(), [
			crop("seg_a", 3 * US, ` ${THREADS} `),
			crop("seg_b", 5 * US, undefined),
		]);
		const [a, b] = doc.assets.slice(-2);
		if (!a || !b) throw new Error("assets missing");
		expect(captureSourceOf(a)).toBe(THREADS);
		expect(captureSourceOf(b)).toBeUndefined();
	});

	test("captureSourceOf takes a sha256 in either case and ignores what is not one (a path, a short id)", () => {
		const hex = "0123456789abcdef".repeat(4);
		const given = [
			hex.toUpperCase(),
			`\n${hex}\t`,
			"assets/visual/screen/threads-full.png",
			"a".repeat(63),
			`${"a".repeat(63)}g`,
			"",
		];
		const doc = apply(
			base(),
			given.map((from, i) => crop(`seg_${i}`, (3 + 2 * i) * US, from)),
		);
		expect(doc.assets.slice(-given.length).map(captureSourceOf)).toEqual([
			hex,
			hex,
			undefined,
			undefined,
			undefined,
			undefined,
		]);
	});

	// 66e11f925 (#1951): uppercasing any subset of digest characters and padding it preserves the capture identity.
	test("source digests stay identical under case and surrounding whitespace", () => {
		const hash = "a012b345c678d9ef".repeat(4);
		for (let width = 1; width <= 8; width++) {
			const mixed = [...hash]
				.map((ch, i) => (i % width === 0 ? ch.toUpperCase() : ch))
				.join("");
			const doc = apply(base(), row([hash, ` ${mixed}`, `${mixed}  `, mixed]));
			expect(must(captureRun(doc).item).ok, mixed).toBe(false);
			expect(
				doc.assets
					.filter((a) => a.kind === "image")
					.slice(-4)
					.map(captureSourceOf),
			).toEqual(Array(4).fill(hash));
		}
	});
	test("an uppercase capture_source matches the lowercase sha256 of the full capture; a path falls back to the asset's own file", () => {
		const doc = apply(base(), [
			crop("seg_0", 3 * US, undefined, THREADS),
			crop("seg_1", 5 * US, THREADS.toUpperCase()),
			crop("seg_2", 7 * US, THREADS.toUpperCase()),
			crop("seg_3", 9 * US, THREADS),
		]);
		expect(must(captureRun(doc).item).ok).toBe(false);
		// a capture_source that is a path names no source: four such crops are four files, so four sources
		const paths = apply(
			base(),
			row(Array(4).fill("assets/visual/screen/threads-full.png")),
		);
		expect(must(captureRun(paths).item).ok).toBe(true);
	});
});
