// Unit tests of what the 만들기 steps read from the document and send (#1012, #2812): the whole-video title needs no
// notice, the card and a title placed before #1012 still do, and the music and the card's sound go where the core
// commands put them (packages/core/commands/frame-sounds.test.ts).
import { describe, expect, test } from "bun:test";
import {
	bgmFit,
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "@fishcut/core/commands";
import { createDocument, type VideoDocument } from "@fishcut/core/document";
import { createDefaultKinds } from "@fishcut/core/kinds";
import {
	mergeReadings,
	type ReadingOverrides,
	spokenText,
} from "@fishcut/core/providers/readings";
import {
	FRAMES,
	findFrame,
	findStyle,
	STYLES,
	scriptLanguageOf,
	styleFor,
} from "@fishcut/core/templates";
import type { ImportAnswer } from "../src/shared/api/daemon.ts";
import {
	assetOf,
	bgmCommands,
	bgmFitCommands,
	cardSfxCommands,
	cardSfxSegment,
	compositionJob,
	currentTitle,
	defaultTitle,
	manimParams,
	narrationStale,
	playsSound,
	screenJobSegments,
	screenLines,
	scriptLanguage,
	segmentsOfRole,
	subtitlesStale,
	titleCommands,
	titleStale,
} from "../src/widgets/short-steps/lib/short.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const frame = findFrame("letterbox");
if (!frame) throw new Error("no letterbox");

function apply(doc: VideoDocument, c: Command | Command[]): VideoDocument {
	const r = runner.apply(doc, c, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

const audio = (track: string, id: string, at: number, length: number) => ({
	type: "segment.add",
	params: {
		track_id: track,
		id,
		at_us: at,
		duration_us: length,
		asset: {
			id: `asset_${id}`,
			kind: "placeholder",
			props: { for_kind: "audio" },
			provenance: { provider: "import", recipe_hash: "d".repeat(64) },
		},
	},
});

const LINES = [
	{ id: "l1", text: "터미널 하나로 끝내는 영상 편집" },
	{ id: "l2", text: "명령 한 줄이면 자막이 바뀜" },
	{ id: "l3", text: "처음 한 번은 모델을 받음" },
];

function titled(): VideoDocument {
	return apply(createDocument({ name: "steps" }), [
		{ type: "frame.apply", params: { frame: "letterbox" } },
		{ type: "script.set", params: { lines: LINES } },
		audio("trk_narration", "seg_voice", 0, 6_000_000),
		{
			type: "frame.set_title",
			params: {
				frame: "letterbox",
				style: "dev-demo",
				lines: ["터미널 하나로", "끝내는 영상 편집"],
			},
		},
	]);
}

describe("titleStale (#1012)", () => {
	test("a line added at the end needs nothing: the title already runs to the new end", () => {
		let doc = titled();
		expect(titleStale(doc, frame)).toBeNull();
		doc = apply(doc, [
			{
				type: "script.set",
				params: { lines: [...LINES, { id: "l4", text: "끝에 더 붙인 줄" }] },
			},
			{
				type: "segment.trim",
				params: { segment_id: "seg_voice", edge: "end", to_us: 8_000_000 },
			},
		]);
		expect(titleStale(doc, frame)).toBeNull();
	});

	test("a new second line: script.set moves the card to it, so nothing is stale (#1953)", () => {
		const doc = apply(titled(), {
			type: "script.set",
			params: {
				lines: [
					LINES[0] as (typeof LINES)[0],
					{ id: "l1b", text: "새로 끼운 둘째 줄" },
					...LINES.slice(1),
				],
			},
		});
		expect(
			doc.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.id === "seg_card_panel_open")?.anchors?.start?.word_id,
		).toBe("l1b.w1");
		expect(titleStale(doc, frame)).toBeNull();
	});

	test("a new first line leaves the card on the old title line", () => {
		const doc = apply(titled(), {
			type: "script.set",
			params: {
				lines: [{ id: "l0", text: "맨 앞에 끼운 줄" }, ...LINES],
			},
		});
		expect(titleStale(doc, frame)).toBe("card");
	});

	test("a title bound to words (placed before #1012) asks to be placed again", () => {
		const doc = apply(titled(), {
			type: "segment.set_anchors",
			params: {
				segment_id: "seg_title_1",
				end: { word_id: "l3.w4", edge: "end", offset_us: 900_000 },
			},
		});
		expect(titleStale(doc, frame)).toBe("old-title");
	});
});

describe("the sounds the steps lay (#2812)", () => {
	const media = (name: string, durationUs: number): ImportAnswer => ({
		path: `media/imported/${name}`,
		kind: "audio",
		asset: {
			kind: "audio",
			name,
			source: {
				root: "project",
				path: `media/imported/${name}`,
				sha256: "d".repeat(64),
			},
			props: { duration_us: durationUs },
		},
		default_duration_us: durationUs,
	});
	const on = (doc: VideoDocument, track: string) =>
		doc.tracks.find((t) => t.id === track)?.segments ?? [];

	test("a picked song runs to the end of the short, and the fit follows a new end", () => {
		const doc = apply(
			titled(),
			bgmCommands(frame, media("bed.mp3", 4_000_000)),
		);
		expect(on(doc, "trk_bgm").map((s) => s.duration_us)).toEqual([
			4_000_000, 2_000_000,
		]);
		const longer = apply(
			doc,
			audio("trk_sfx", "seg_late", 6_000_000, 1_000_000),
		);
		expect(bgmFit(longer, frame)).toMatchObject({
			state: "short",
			end_us: 7_000_000,
			bgm_end_us: 6_000_000,
			fittable: true,
		});
		const fitted = apply(longer, bgmFitCommands(frame));
		expect(bgmFit(fitted, frame)?.state).toBe("fits");
	});

	test("a picked file becomes the card's sound, and only a library file counts as the frame's own", () => {
		const doc = apply(
			titled(),
			cardSfxCommands(frame, media("chime.wav", 800_000)),
		);
		const placed = cardSfxSegment(doc, frame);
		expect(placed?.anchors?.start?.offset_us).toBe(600_000);
		const asset = assetOf(doc, placed);
		expect(playsSound(asset, "sfx_026")).toBe(false);
		const named = (name: string) => {
			const next = apply(doc, cardSfxCommands(frame, media(name, 800_000)));
			return assetOf(next, cardSfxSegment(next, frame));
		};
		expect(playsSound(named("sfx_026-026_띠딩2.wav"), "sfx_026")).toBe(true);
		// a 내 라이브러리 file is named by its id alone
		expect(
			playsSound(named("starter_sfx_chime_1.ogg"), "starter_sfx_chime_1"),
		).toBe(true);
		expect(
			playsSound(named("starter_sfx_chime_10.ogg"), "starter_sfx_chime_1"),
		).toBe(false);
		expect(playsSound(undefined, "sfx_026")).toBe(false);
	});
});

describe("a new project from the post-app frame (#1040)", () => {
	const postApp = findFrame("post-app");
	const tips = findStyle("tips");
	if (!postApp || !tips) throw new Error("no post-app or tips");

	test("new project: the frame's tracks and its banner pieces; the title step has one line and no card", () => {
		let doc = apply(createDocument({ name: "post" }), [
			{ type: "frame.apply", params: { frame: "post-app" } },
		]);
		for (const t of postApp.tracks)
			expect(doc.tracks.some((x) => x.id === t.id)).toBe(true);
		const banner = postApp.tracks.filter((t) => t.role === "banner");
		expect(banner.length).toBe(7);
		for (const t of banner)
			expect(doc.tracks.find((x) => x.id === t.id)?.segments.length).toBe(1);
		// applying the frame again adds nothing
		const again = apply(doc, [
			{ type: "frame.apply", params: { frame: "post-app" } },
		]);
		expect(again.tracks).toEqual(doc.tracks);

		doc = apply(doc, [{ type: "script.set", params: { lines: LINES } }]);
		expect(defaultTitle(doc, postApp.regions.title?.lines ?? 0)).toEqual([
			"터미널 하나로 끝내는 영상 편집",
		]);
		expect(currentTitle(doc, postApp)).toBeUndefined();
		doc = apply(
			doc,
			titleCommands(doc, postApp, tips, ["터미널 하나로 끝내는 영상 편집"]),
		);
		expect(currentTitle(doc, postApp)).toEqual([
			"터미널 하나로 끝내는 영상 편집",
		]);
		expect(titleStale(doc, postApp)).toBeNull();
		// the banner follows the end like the title line
		const end = Math.max(
			...doc.tracks.flatMap((t) =>
				t.segments.map((s) => s.at_us + s.duration_us),
			),
		);
		for (const t of banner) {
			const seg = doc.tracks.find((x) => x.id === t.id)?.segments[0];
			expect([seg?.at_us, seg?.duration_us]).toEqual([0, end]);
		}
	});

	test("letterbox keeps two title lines from the first script line", () => {
		const doc = apply(createDocument({ name: "lb" }), [
			{ type: "script.set", params: { lines: LINES } },
		]);
		expect(defaultTitle(doc)).toEqual(["터미널 하나로 끝내는", "영상 편집"]);
	});
});

describe("the screen steps follow the frame (#947 row 53, glossary 만들기 단계)", () => {
	const framed = (id: string) => {
		const f = findFrame(id);
		if (!f) throw new Error(`no ${id}`);
		return f;
	};
	const job = (
		track: string,
		id: string,
		params: { [key: string]: string },
		at = 0,
	) => ({
		type: "segment.add",
		params: {
			track_id: track,
			id,
			at_us: at,
			duration_us: 1_000_000,
			asset: {
				id: `asset_${id}`,
				kind: "placeholder",
				props: { for_kind: "video" },
				provenance: { provider: "x", recipe_hash: "e".repeat(64), params },
			},
		},
	});

	test("manim.render draws the frame's Manim folder on its screen track; its clip is found by manim_dir", () => {
		const manim = framed("manim-dark");
		expect(manimParams(manim)).toEqual({
			dir: "manim",
			track_id: "trk_screen",
		});
		expect(manimParams(manim, "fake-manimgl-model").model).toBe(
			"fake-manimgl-model",
		);
		const doc = apply(createDocument({ name: "d" }), [
			{ type: "frame.apply", params: { frame: "manim-dark" } },
			job("trk_screen", "seg_d", { manim_dir: "manim" }),
			job("trk_screen", "seg_other", { manim_dir: "elsewhere" }, 2_000_000),
		]);
		expect(screenJobSegments(doc, manim, "manim").map((s) => s.id)).toEqual([
			"seg_d",
		]);
		expect(screenJobSegments(doc, manim, "composition")).toEqual([]);
	});

	test("the composition step renders the frame's folder, then renders the placed clip again", () => {
		const canvas = framed("canvas");
		const empty = apply(createDocument({ name: "c" }), [
			{ type: "frame.apply", params: { frame: "canvas" } },
		]);
		expect(compositionJob(empty, canvas)).toEqual({
			type: "composition.render",
			params: { dir: "hf", entry: "index.html", track_id: "trk_screen" },
		});
		const placed = apply(
			empty,
			job("trk_screen", "seg_hf", { composition_dir: "hf" }),
		);
		expect(compositionJob(placed, canvas)).toEqual({
			type: "composition.rerender",
			params: { segment_id: "seg_hf" },
		});
	});

	test("screen pictures skip the title line only on a frame with a card", () => {
		const doc = apply(createDocument({ name: "s" }), [
			{ type: "frame.apply", params: { frame: "fullscreen" } },
			{ type: "script.set", params: { lines: LINES } },
			{ type: "script.estimate", params: { language: "ko", rate: 8 } },
		]);
		expect(screenLines(doc, framed("fullscreen")).map((l) => l.id)).toEqual([
			"l1",
			"l2",
			"l3",
		]);
		expect(screenLines(doc, framed("letterbox")).map((l) => l.id)).toEqual([
			"l2",
			"l3",
		]);
	});
});

describe("the steps read the document's script style first (#947 row 59)", () => {
	test("a template card's style (doc.style) is the panel's style; without one, or one that does not fit the frame, the frame default", () => {
		const made = (style?: string) =>
			apply(createDocument({ name: "style" }), [
				{
					type: "frame.apply",
					params: { frame: "letterbox", ...(style ? { style } : {}) },
				},
			]);
		const letterbox = findFrame("letterbox");
		if (!letterbox) throw new Error("no letterbox");
		expect(styleFor(made("twist-tale"), letterbox)?.id).toBe("twist-tale");
		expect(styleFor(made(), letterbox)?.id).toBe("dev-demo");
		// a style recorded for another frame does not apply here
		const odd = { ...made(), style: "tips" };
		expect(styleFor(odd, letterbox)?.id).toBe("dev-demo");
	});

	test("the language the panel reads in is the one the daemon suggests a channel by (#2944)", () => {
		for (const frame of FRAMES)
			for (const style of [undefined, ...STYLES.map((s) => s.id)])
				for (const language of [undefined, "es-mx"]) {
					const doc = {
						...createDocument({ name: "language" }),
						frame: frame.id,
						style,
						language,
					};
					const used = styleFor(doc, frame);
					if (!used) throw new Error(`no style on ${frame.id}`);
					expect(scriptLanguageOf(doc), `${frame.id}/${style}`).toBe(
						scriptLanguage(doc, used),
					);
				}
	});
});

// ac7d4a5b5: the make panel queries the same roles on every frame, including frames that don't have subtitle tracks.
test("every make-panel role query returns exactly that frame track's segments or an empty list", () => {
	for (const frame of FRAMES) {
		const doc = apply(createDocument({ name: frame.id }), {
			type: "frame.apply",
			params: { frame: frame.id },
		});
		for (const role of [
			"screen",
			"title",
			"subtitle",
			"card",
			"banner",
			"narration",
			"bgm",
			"sfx",
		] as const) {
			const id = frame.tracks.find((track) => track.role === role)?.id;
			const expected =
				doc.tracks.find((track) => track.id === id)?.segments ?? [];
			expect(segmentsOfRole(doc, frame, role), `${frame.id}/${role}`).toEqual(
				expected,
			);
		}
		expect(() => subtitlesStale(doc, frame)).not.toThrow();
	}
});

// a narration is also stale when a reading changed after it was made (#2168): the spoken text of each saved line
// through the readings stored with the narration is compared with the spoken text through the readings now
describe("narrationStale with readings (#2168)", () => {
	const lines = [
		{ id: "l1", text: "GPU 24시간을 돌려요" },
		{ id: "l2", text: "쉽게 만들어요" },
	];

	/** A narration that read `lines`, made through `made` (the readings stored in its provenance). */
	function narrated(made?: ReadingOverrides): VideoDocument {
		const track = frame?.tracks.find((t) => t.role === "narration")?.id ?? "";
		let doc = apply(createDocument({ name: "readings" }), {
			type: "frame.apply",
			params: { frame: "letterbox" },
		});
		doc = apply(doc, [
			{ type: "script.set", params: { lines } },
			audio(track, "seg_voice", 0, 6_000_000),
		]);
		return {
			...doc,
			assets: doc.assets.map((a) =>
				a.id === "asset_seg_voice"
					? ({
							...a,
							kind: "audio",
							provenance: {
								provider: "fake",
								recipe_hash: "e".repeat(64),
								params: {
									line_ids: lines.map((l) => l.id),
									line_texts: lines.map((l) => l.text),
									...(made ? { readings: made } : {}),
								},
							},
						} as unknown as (typeof doc.assets)[number])
					: a,
			),
		};
	}

	/** The reading state the screen passes: the readings the person has set now over readings.json. */
	const now = (overrides: ReadingOverrides) => {
		const dictionary = mergeReadings("ko", overrides);
		return {
			language: "ko",
			spokenOf: (text: string) => spokenText(text, "ko", dictionary),
		};
	};
	const GPU: ReadingOverrides = {
		project: [{ written: "GPU", spoken: "그래픽 카드" }],
	};

	test("no reading before or after: not stale", () => {
		expect(narrationStale(narrated(), frame, now({}))).toBeNull();
	});

	test("a reading set after the narration was made stales the line it changes, not the others", () => {
		expect(narrationStale(narrated(), frame, now(GPU))).toEqual({
			lines: 1,
			words: 0,
		});
	});

	test("the same reading as the narration was made through: not stale", () => {
		expect(narrationStale(narrated(GPU), frame, now(GPU))).toBeNull();
	});

	test("a reading removed after the narration was made stales its line", () => {
		expect(narrationStale(narrated(GPU), frame, now({}))).toEqual({
			lines: 1,
			words: 0,
		});
	});

	test("a reading changed to another spoken form stales its line", () => {
		const other: ReadingOverrides = {
			project: [{ written: "GPU", spoken: "지피유" }],
		};
		expect(narrationStale(narrated(GPU), frame, now(other))).toEqual({
			lines: 1,
			words: 0,
		});
	});

	test("without the readings argument only the script text is compared", () => {
		expect(narrationStale(narrated(GPU), frame)).toBeNull();
	});
});
