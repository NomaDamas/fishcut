// 화면 트랙 틈 (#1813): the style check's `screen_gap` warns when time of 0..the document's end has no segment on the
// screen track (a black picture). The title card covers 0..its opening, a stretch under one frame is no gap, and the
// level is warn, so the report stays ok.
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	createDocument,
	documentDuration,
	type VideoDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { checkStyle, findFrame, findStyle } from "./index.ts";

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());
const US = 1_000_000;
const SHA = "a".repeat(64);
const SCRIPT = [
	{ id: "l1", text: "터미널 하나로 끝내는 영상 편집" },
	{ id: "l2", text: "명령 한 줄이면 자막과 음성이 같이 바뀜" },
	{ id: "l3", text: "대신 처음 한 번은 모델을 받아야 함" },
];

function apply(
	doc: VideoDocument,
	commands: Command | Command[],
): VideoDocument {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 1));
	return r.doc;
}

const picture = (id: string, at: number, duration: number): Command => ({
	type: "segment.add",
	params: {
		track_id: "trk_screen",
		id,
		at_us: at,
		duration_us: duration,
		asset: {
			id: `asset_${id}`,
			kind: "image",
			source: { root: "project", path: `media/${id}.png`, sha256: SHA },
			props: { width: 1080, height: 1470 },
		},
	},
});

const voice = (length: number): Command => ({
	type: "segment.add",
	params: {
		track_id: "trk_narration",
		id: "seg_voice",
		at_us: 0,
		duration_us: length,
		asset: {
			id: "asset_voice",
			kind: "placeholder",
			props: { for_kind: "audio" },
			provenance: { provider: "import", recipe_hash: "b".repeat(64) },
		},
	},
});

/** A 10 s letterbox video with its title card (estimated times) and no screen picture yet. */
function letterbox(): { doc: VideoDocument; opens: number } {
	const doc = apply(createDocument({ name: "gap-letterbox" }), [
		{
			type: "frame.apply",
			params: { frame: "letterbox", style: "dev-demo" },
		},
		{ type: "script.set", params: { lines: SCRIPT } },
		voice(10 * US),
		{
			type: "frame.set_title",
			params: {
				frame: "letterbox",
				style: "dev-demo",
				lines: ["터미널 하나로 끝내는", "영상 편집"],
			},
		},
	]);
	const open = doc.tracks
		.flatMap((t) => t.segments)
		.find((s) => s.id === "seg_card_panel_open");
	if (!open) throw new Error("the card has an opening piece");
	return { doc, opens: open.at_us };
}

/** A 10 s video on `frame` with no title card; `style` decides whether the opening is allowed (`first_change_max_us`). */
function plain(frameId: string, styleId: string): VideoDocument {
	return apply(createDocument({ name: `gap-${frameId}` }), [
		{ type: "frame.apply", params: { frame: frameId, style: styleId } },
		{ type: "script.set", params: { lines: SCRIPT } },
		voice(10 * US),
	]);
}
/** fullscreen + explainer: no card and no `first_change_max_us`, so the screen track is judged from 0. */
const fullscreen = () => plain("fullscreen", "explainer");

function must<T>(value: T | undefined): T {
	if (value === undefined) throw new Error("templates missing");
	return value;
}

function gapItem(doc: VideoDocument, frameId: string, styleId: string) {
	const frame = findFrame(frameId);
	const style = findStyle(styleId);
	if (!frame || !style) throw new Error("templates missing");
	const report = checkStyle(doc, style, frame);
	const item = report.checks.find((c) => c.id === "screen_gap");
	if (!item) throw new Error("the check has no screen_gap item");
	return { item, report };
}

const letterboxGap = (doc: VideoDocument) =>
	gapItem(doc, "letterbox", "dev-demo");
const tipsGap = (doc: VideoDocument) => gapItem(doc, "post-app", "tips");
const fullscreenGap = (doc: VideoDocument) =>
	gapItem(doc, "fullscreen", "explainer");

describe("style check screen_gap (#1813)", () => {
	test("no gap: the scenes follow each other from the card opening to the end", () => {
		const { doc: base, opens } = letterbox();
		const end = documentDuration(base);
		expect(end).toBe(10 * US);
		const doc = apply(base, [
			picture("seg_a", opens, 4 * US - opens),
			picture("seg_b", 4 * US, end - 4 * US),
		]);
		const { item } = letterboxGap(doc);
		expect(item.level).toBe("warn");
		expect(item.ok).toBe(true);
		expect(item.value).toBe("틈 없음");
	});

	test("a scene shrunk to one frame leaves a gap: count, longest and where it starts", () => {
		const { doc: base, opens } = letterbox();
		const end = documentDuration(base);
		// the real case: a picture shrank to one frame (33 333 us) and the next one starts 0.85 s later
		const doc = apply(base, [
			picture("seg_a", opens, 6 * US - opens),
			picture("seg_gif", 6 * US, 33_333),
			picture("seg_c", 6_850_000, end - 6_850_000),
		]);
		const { item, report } = letterboxGap(doc);
		expect(item.ok).toBe(false);
		expect(item.level).toBe("warn");
		expect(item.value).toBe("틈 1곳, 가장 긴 0.82초(6.03초부터)");
		// a warning: it does not fail the report on its own
		const errors = report.checks.filter((c) => !c.ok && c.level === "error");
		expect(errors.map((c) => c.id)).not.toContain("screen_gap");
	});

	test("two gaps: the count is of every gap and the value is the longest one", () => {
		const { doc: base, opens } = letterbox();
		const end = documentDuration(base);
		const doc = apply(base, [
			picture("seg_a", opens, 4 * US - opens),
			picture("seg_b", 5 * US, 2 * US),
			picture("seg_c", 8 * US, end - 8 * US),
		]);
		const { item } = letterboxGap(doc);
		expect(item.ok).toBe(false);
		expect(item.value).toBe("틈 2곳, 가장 긴 1.00초(4.00초부터)");
	});

	test("the title card covers the start: 0 to its opening is no gap, but a first scene later than the opening is", () => {
		const { doc: base, opens } = letterbox();
		expect(opens).toBeGreaterThan(0);
		const end = documentDuration(base);
		// the screen track is empty before the opening and the card hides that
		const fromOpening = apply(base, picture("seg_a", opens, end - opens));
		expect(letterboxGap(fromOpening).item.ok).toBe(true);
		// the first scene starts 1 s after the opening: the card has opened onto nothing
		const late = apply(base, picture("seg_a", opens + US, end - opens - US));
		const { item } = letterboxGap(late);
		expect(item.ok).toBe(false);
		expect(item.value).toBe(
			`틈 1곳, 가장 긴 1.00초(${(opens / US).toFixed(2)}초부터)`,
		);
	});

	test("the end: a last scene that stops before the document's end leaves a gap up to it", () => {
		const { doc: base, opens } = letterbox();
		const doc = apply(base, picture("seg_a", opens, 8 * US - opens));
		const { item } = letterboxGap(doc);
		expect(item.ok).toBe(false);
		expect(item.value).toBe("틈 1곳, 가장 긴 2.00초(8.00초부터)");
	});

	test("an empty screen track is one gap, from the card's opening", () => {
		const { doc, opens } = letterbox();
		const { item } = letterboxGap(doc);
		expect(item.ok).toBe(false);
		expect(item.value).toBe(
			`틈 1곳, 가장 긴 ${((10 * US - opens) / US).toFixed(2)}초(${(opens / US).toFixed(2)}초부터)`,
		);
	});

	test("no card and no first-change rule: the screen track is judged from 0", () => {
		expect(
			must(findStyle("explainer")).numeric.first_change_max_us,
		).toBeUndefined();
		const base = fullscreen();
		const covered = apply(base, picture("seg_a", 0, 10 * US));
		expect(fullscreenGap(covered).item.ok).toBe(true);
		const late = apply(base, picture("seg_a", US, 9 * US));
		const { item } = fullscreenGap(late);
		expect(item.ok).toBe(false);
		expect(item.value).toBe("틈 1곳, 가장 긴 1.00초(0.00초부터)");
	});

	test("a style with a first-change rule (tips) leaves the opening to it: a first scene inside the limit is no gap, a later one is", () => {
		const tips = must(findStyle("tips"));
		const limit = must(tips.numeric.first_change_max_us);
		expect(limit).toBe(3 * US);
		const base = plain("post-app", "tips");
		// the hook line is spoken before the first picture, as in the reference
		const inside = apply(
			base,
			picture("seg_a", 1_250_000, 10 * US - 1_250_000),
		);
		expect(tipsGap(inside).item.ok).toBe(true);
		const late = apply(base, picture("seg_a", 4 * US, 6 * US));
		const { item } = tipsGap(late);
		expect(item.ok).toBe(false);
		expect(item.value).toBe("틈 1곳, 가장 긴 1.00초(3.00초부터)");
	});

	test("a stretch shorter than one frame is no gap; one frame is", () => {
		const base = fullscreen();
		const frameUs = Math.ceil(US / 30);
		const crack = (gap: number) =>
			apply(base, [
				picture("seg_a", 0, 5 * US),
				picture("seg_b", 5 * US + gap, 5 * US - gap),
			]);
		expect(fullscreenGap(crack(frameUs - 1)).item.ok).toBe(true);
		expect(fullscreenGap(crack(20_000)).item.ok).toBe(true);
		const flagged = fullscreenGap(crack(frameUs));
		expect(flagged.item.ok).toBe(false);
		expect(flagged.item.value).toBe("틈 1곳, 가장 긴 0.03초(5.00초부터)");
	});
});
