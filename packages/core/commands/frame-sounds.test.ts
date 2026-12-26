// frame.set_bgm and frame.set_card_sfx (#2812): the music under the whole video, the same file again when it is
// shorter, and the title card's sound on the title line's first word.
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	endOf,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { checkStyle, findFrame, findStyle } from "../templates/index.ts";
import {
	apply,
	kinds,
	letterboxDoc,
	runner,
	seg,
} from "../test/fixtures/letterbox-document.ts";
import { bgmFit, type Command, contentEnd } from "./index.ts";

type Props = { [key: string]: Json };
const S = 1_000_000;

const sound = (name: string, seconds: number, extra: Props = {}): Props => ({
	kind: "audio",
	name,
	source: {
		root: "project",
		path: `media/imported/${name}.ogg`,
		sha256: name.charCodeAt(0).toString(16).padStart(64, "0"),
	},
	props: { duration_us: Math.round(seconds * S) },
	...extra,
});

/** A letterbox video whose narration (everything but the music) lasts `seconds`. */
const talking = (seconds: number): VideoDocument =>
	apply(letterboxDoc(), {
		type: "segment.add",
		params: {
			track_id: "trk_narration",
			id: "seg_voice",
			asset: sound("voice", seconds, { id: "asset_voice" }),
			at_us: 0,
			duration_us: Math.round(seconds * S),
		},
	});

const setBgm = (params: Props = {}): Command => ({
	type: "frame.set_bgm",
	params: { frame: "letterbox", ...params },
});
const letterbox = findFrame("letterbox");
if (!letterbox) throw new Error("templates missing");
const music = (doc: VideoDocument): readonly Segment[] =>
	doc.tracks.find((t) => t.id === "trk_bgm")?.segments ?? [];
/** Every piece as [start, end, source in, source out] in seconds. */
const spans = (doc: VideoDocument) =>
	music(doc).map((s) => [
		s.at_us / S,
		endOf(s) / S,
		(s.source?.in_us ?? 0) / S,
		(s.source?.out_us ?? 0) / S,
	]);
const refusal = (doc: VideoDocument, command: Command) =>
	runner.apply(doc, command, { actor: "ai" }).errors[0];

describe("frame.set_bgm lays the music under the whole video", () => {
	test("a file shorter than the video plays again until the end, the last time cut on it", () => {
		const doc = apply(talking(45), setBgm({ asset: sound("bike", 25.6) }));
		expect(spans(doc)).toEqual([
			[0, 25.6, 0, 25.6],
			[25.6, 45, 0, 19.4],
		]);
		// one file in the project, one entry in the history
		expect(new Set(music(doc).map((s) => s.asset_id)).size).toBe(1);
		expect(doc.assets.filter((a) => a.name === "bike")).toHaveLength(1);
		expect(validateDocument(doc, kinds)).toEqual([]);
	});

	test("a longer file is cut on the end, one that ends there is laid once, and no sliver is added after it", () => {
		expect(
			spans(apply(talking(45), setBgm({ asset: sound("long", 180) }))),
		).toEqual([[0, 45, 0, 45]]);
		expect(
			spans(apply(talking(45), setBgm({ asset: sound("half", 22.5) }))),
		).toEqual([
			[0, 22.5, 0, 22.5],
			[22.5, 45, 0, 22.5],
		]);
		// 10 ms short of the end is less than half a frame: the same picture, so nothing is laid for it
		expect(
			spans(apply(talking(45), setBgm({ asset: sound("near", 44.99) }))),
		).toEqual([[0, 44.99, 0, 44.99]]);
	});

	test("it plays at the frame's level under the voice, with no fade-out", () => {
		for (const s of music(
			apply(talking(45), setBgm({ asset: sound("bike", 25.6) })),
		)) {
			expect(s.props.volume).toBe(0.1995);
			expect(s.props.fade_in_us).toBe(0);
			expect(s.props.fade_out_us).toBe(0);
		}
	});

	test("the music in the video passes the style check's rule that it covers all of it", () => {
		const style = findStyle("dev-demo");
		if (!style) throw new Error("no dev-demo");
		const bgm = (doc: VideoDocument) =>
			checkStyle(doc, style, letterbox).checks.find((c) => c.id === "bgm")?.ok;
		expect(bgm(talking(45))).toBe(false);
		expect(
			bgm(apply(talking(45), setBgm({ asset: sound("bike", 25.6) }))),
		).toBe(true);
	});

	test("a video with nothing else in it takes the whole file once", () => {
		const doc = apply(letterboxDoc(), setBgm({ asset: sound("bike", 25.6) }));
		expect(contentEnd(doc, letterbox)).toBe(0);
		expect(spans(doc)).toEqual([[0, 25.6, 0, 25.6]]);
	});

	test("other music takes its place and keeps its segment id; the file that was there stays in the project", () => {
		const first = apply(talking(45), {
			type: "segment.add",
			params: {
				track_id: "trk_bgm",
				id: "seg_bgm",
				asset: sound("old", 45),
				at_us: 0,
				duration_us: 45 * S,
			},
		});
		const doc = apply(first, setBgm({ asset: sound("bike", 25.6) }));
		expect(music(doc).map((s) => s.id)).toEqual(["seg_bgm", "seg_bgm.2"]);
		expect(doc.assets.map((a) => a.name).filter(Boolean)).toContain("old");
		// an asset the project has is laid again without a second copy of it
		const old = doc.assets.find((a) => a.name === "old")?.id ?? "";
		const back = apply(doc, setBgm({ asset_id: old }));
		expect(spans(back)).toEqual([[0, 45, 0, 45]]);
		expect(back.assets).toHaveLength(doc.assets.length);
	});

	test("what cannot be laid is refused by name", () => {
		const doc = talking(45);
		const bike = sound("bike", 25.6);
		expect(refusal(doc, setBgm())).toMatchObject({
			code: "not_found",
			path: "params.asset",
		});
		expect(refusal(doc, setBgm({ asset: bike, asset_id: "x" }))).toMatchObject({
			code: "bad_params",
			path: "params.asset_id",
		});
		expect(refusal(doc, setBgm({ asset_id: "nope" }))).toMatchObject({
			code: "not_found",
			path: "params.asset_id",
		});
		expect(
			refusal(doc, setBgm({ asset: { kind: "text", props: { text: "a" } } })),
		).toMatchObject({ code: "bad_params", path: "params.asset" });
		// a file of a hundredth of a second would be thousands of pieces
		expect(refusal(doc, setBgm({ asset: sound("tick", 0.01) }))).toMatchObject({
			code: "bad_params",
			path: "params.asset",
		});
		// a frame that has no music track
		const bare = apply(createDocument({ name: "bare" }), {
			type: "frame.apply",
			params: { frame: "fullscreen-top-text" },
		});
		expect(
			refusal(bare, {
				type: "frame.set_bgm",
				params: { frame: "fullscreen-top-text", asset: bike },
			}),
		).toMatchObject({ code: "bad_params", path: "params.frame" });
	});
});

describe("frame.set_bgm without an asset fits the music that is there", () => {
	/** The narration made again, `seconds` long. */
	const retold = (doc: VideoDocument, seconds: number): VideoDocument =>
		apply(doc, [
			{ type: "segment.delete", params: { segment_id: "seg_voice" } },
			{
				type: "segment.add",
				params: {
					track_id: "trk_narration",
					id: "seg_voice",
					asset: sound(`voice${seconds}`, seconds),
					at_us: 0,
					duration_us: Math.round(seconds * S),
				},
			},
		]);
	const laid = (seconds: number, props: Props = {}, source = [0, seconds]) =>
		apply(talking(seconds), {
			type: "segment.add",
			params: {
				track_id: "trk_bgm",
				id: "seg_bgm",
				asset: sound("mine", 30),
				at_us: 0,
				duration_us: Math.round(seconds * S),
				source: {
					in_us: Math.round((source[0] ?? 0) * S),
					out_us: Math.round((source[1] ?? 0) * S),
				},
				props,
			},
		});

	test("a longer video: the piece goes on to its file's end, then the file starts again", () => {
		const doc = apply(retold(laid(20), 65), setBgm());
		expect(spans(doc)).toEqual([
			[0, 30, 0, 30],
			[30, 60, 0, 30],
			[60, 65, 0, 5],
		]);
	});

	test("a shorter video: the pieces after the end go and the last one is cut on it", () => {
		const long = apply(retold(laid(20), 65), setBgm());
		const doc = apply(retold(long, 40), setBgm());
		expect(spans(doc)).toEqual([
			[0, 30, 0, 30],
			[30, 40, 0, 10],
		]);
		expect(validateDocument(doc, kinds)).toEqual([]);
	});

	test("music that begins at its chorus begins there again, and the level a person set stays", () => {
		const doc = apply(
			retold(laid(18, { volume: 0.4 }, [12, 30]), 40),
			setBgm(),
		);
		expect(spans(doc)).toEqual([
			[0, 18, 12, 30],
			[18, 36, 12, 30],
			[36, 40, 12, 16],
		]);
		expect(music(doc).map((s) => s.props.volume)).toEqual([0.4, 0.4, 0.4]);
	});

	test("the fade-in stays with the start and the fade-out goes with the end", () => {
		const faded = laid(20, { fade_in_us: 2 * S, fade_out_us: 4 * S });
		const longer = apply(retold(faded, 65), setBgm());
		expect(
			music(longer).map((s) => [s.props.fade_in_us, s.props.fade_out_us]),
		).toEqual([
			[2 * S, 0],
			[0, 0],
			[0, 4 * S],
		]);
		// cut to a length that no longer holds it: what is left after the fade-in
		const shorter = apply(retold(longer, 5), setBgm());
		expect(
			music(shorter).map((s) => [
				s.duration_us,
				s.props.fade_in_us,
				s.props.fade_out_us,
			]),
		).toEqual([[5 * S, 2 * S, 3 * S]]);
	});

	test("music at another speed goes on and repeats at that speed", () => {
		// 10 s of the file in 5 s: twice as fast
		const doc = apply(
			retold(
				apply(laid(5), {
					type: "segment.set_source",
					params: {
						segment_id: "seg_bgm",
						in_us: 0,
						out_us: 10 * S,
						duration_us: 5 * S,
					},
				}),
				20,
			),
			setBgm(),
		);
		expect(spans(doc)).toEqual([
			[0, 15, 0, 30],
			[15, 20, 0, 10],
		]);
	});

	test("music without a fade-out gets none when it is cut", () => {
		const doc = apply(retold(laid(20), 9), setBgm());
		expect(spans(doc)).toEqual([[0, 9, 0, 9]]);
		expect(music(doc)[0]?.props.fade_out_us).toBe(0);
	});

	test("bgmFit says how the music stands to the end, the whole-video title lines left out", () => {
		expect(bgmFit(talking(20), letterbox)).toBeUndefined();
		expect(bgmFit(laid(20), letterbox)).toMatchObject({ state: "fits" });
		const title: Command = {
			type: "frame.set_title",
			params: { frame: "letterbox", lines: ["가", "나"] },
		};
		// the title runs over the longer music too, so it does not count as the video's own end
		const over = apply(retold(laid(20), 12), title);
		expect(
			over.tracks.find((t) => t.id === "trk_title_1")?.segments[0]?.duration_us,
		).toBe(20 * S);
		expect(bgmFit(over, letterbox)).toEqual({
			end_us: 12 * S,
			bgm_end_us: 20 * S,
			state: "long",
			fittable: true,
		});
		expect(bgmFit(retold(laid(20), 30), letterbox)?.state).toBe("short");
		// nothing yet to end with
		const alone = apply(letterboxDoc(), setBgm({ asset: sound("bike", 25.6) }));
		expect(bgmFit(alone, letterbox)?.state).toBe("fits");
	});

	test("music that ends with the video is left alone, and music after its end is not taken away", () => {
		const fits = laid(20);
		const r = runner.apply(fits, setBgm(), { actor: "human" });
		expect(r.ok).toBe(true);
		expect(r.doc).toBe(fits);
		const late = apply(retold(laid(20), 4), {
			type: "segment.move",
			params: { segment_id: "seg_bgm", at_us: 6 * S },
		});
		expect(bgmFit(late, letterbox)?.fittable).toBe(false);
		expect(refusal(late, setBgm())).toMatchObject({ code: "conflict" });
	});
});

describe("frame.set_card_sfx puts the card's sound on the title", () => {
	const titled = () =>
		apply(letterboxDoc(), {
			type: "frame.set_title",
			params: {
				frame: "letterbox",
				style: "dev-demo",
				lines: ["터미널 하나로", "끝내는 영상 편집"],
			},
		});
	const setSfx = (params: Props): Command => ({
		type: "frame.set_card_sfx",
		params: { frame: "letterbox", ...params },
	});
	const effects = (doc: VideoDocument) =>
		doc.tracks.find((t) => t.id === "trk_sfx")?.segments ?? [];

	test("the whole sound, bound to the title line's first word + the frame's offset", () => {
		const doc = apply(titled(), setSfx({ asset: sound("chime", 1.47) }));
		expect(effects(doc)).toHaveLength(1);
		const placed = seg(doc, "seg_card_sfx");
		expect(placed.duration_us).toBe(1.47 * S);
		expect(placed.anchors).toEqual({
			start: { word_id: "l1.w1", edge: "start", offset_us: 600_000 },
		});
		// the same place `frame.set_title` binds a sound it is given
		const old = apply(titled(), [
			{
				type: "segment.add",
				params: {
					track_id: "trk_sfx",
					id: "seg_card_sfx",
					asset: sound("chime", 1.47),
					at_us: 0,
					duration_us: 1.47 * S,
				},
			},
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["터미널 하나로", "끝내는 영상 편집"],
					sfx_segment_id: "seg_card_sfx",
				},
			},
		]);
		expect(placed.at_us).toBe(seg(old, "seg_card_sfx").at_us);
		expect(placed.at_us).toBeGreaterThanOrEqual(600_000);
		expect(validateDocument(doc, kinds)).toEqual([]);
	});

	test("another sound replaces it and leaves the other effects", () => {
		const doc = apply(titled(), [
			setSfx({ asset: sound("chime", 1.47) }),
			{
				type: "segment.add",
				params: {
					track_id: "trk_sfx",
					id: "seg_whoosh",
					asset: sound("whoosh", 1),
					at_us: 5 * S,
					duration_us: S,
				},
			},
			setSfx({ asset: sound("bell", 2) }),
		]);
		expect(effects(doc).map((s) => [s.id, s.duration_us])).toEqual([
			["seg_card_sfx", 2 * S],
			["seg_whoosh", S],
		]);
	});

	test("it goes on the line the card is on, not on the first line of the script", () => {
		const doc = apply(letterboxDoc(), [
			{
				type: "frame.set_title",
				params: {
					frame: "letterbox",
					style: "dev-demo",
					lines: ["명령 한 줄이면", "자막도 바뀜"],
					line_id: "l2",
					next_line_id: "l3",
				},
			},
			setSfx({ asset: sound("chime", 1) }),
		]);
		expect(seg(doc, "seg_card_sfx").anchors?.start?.word_id).toBe("l2.w1");
	});

	test("no title card, no sound to lay, or a frame without a card is refused", () => {
		const chime = sound("chime", 1);
		expect(refusal(letterboxDoc(), setSfx({ asset: chime }))).toMatchObject({
			code: "not_found",
			path: "params.frame",
		});
		expect(refusal(titled(), setSfx({}))).toMatchObject({
			code: "bad_params",
			path: "params.asset",
		});
		const canvas = apply(createDocument({ name: "c" }), {
			type: "frame.apply",
			params: { frame: "canvas" },
		});
		expect(
			refusal(canvas, {
				type: "frame.set_card_sfx",
				params: { frame: "canvas", asset: chime },
			}),
		).toMatchObject({ code: "bad_params", path: "params.frame" });
	});
});
