// The tap skit template (#1635): the frame fullscreen-top-text, the script style tap-skit and the text style that
// sets the top text (glossary 위 고정 글, 짚기 콩트). The frame is a new file because fullscreen must not change:
// its styles (explainer, what-if, hey-claude) build every new project from the frame file, the example posters of
// what-if and hey-claude are stamped from that file, and a title track or banner there would change their steps and
// their style check.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
	titleSpanEnd,
} from "../commands/index.ts";
import {
	createDocument,
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import {
	checkStyle,
	FRAMES,
	findFrame,
	findPreset,
	findStyle,
	frameSteps,
	STYLES,
	styleFrames,
} from "./index.ts";

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());
const frame = findFrame("fullscreen-top-text");
const style = findStyle("tap-skit");
const preset = findPreset("fullscreen-top-text.text");
if (!frame || !style || !preset) throw new Error("tap skit template missing");

function apply(
	doc: VideoDocument,
	commands: Command | Command[],
): VideoDocument {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 1));
	return r.doc;
}

const seg = (doc: VideoDocument, id: string): Segment => {
	const s = doc.tracks.flatMap((t) => t.segments).find((x) => x.id === id);
	if (!s) throw new Error(`no segment ${id}`);
	return s;
};

/** A document of the frame with a filmed clip (a placeholder asset stands for the file) of the given length. */
function filmed(seconds: number): VideoDocument {
	return apply(createDocument({ name: "tap-skit-test" }), [
		{
			type: "frame.apply",
			params: { frame: "fullscreen-top-text", style: "tap-skit" },
		},
		{
			type: "segment.add",
			params: {
				track_id: "trk_screen",
				id: "seg_filmed",
				at_us: 0,
				duration_us: Math.round(seconds * 1_000_000),
				asset: {
					id: "asset_filmed",
					kind: "placeholder",
					props: { for_kind: "video" },
					provenance: { provider: "import", recipe_hash: "d".repeat(64) },
				},
			},
		},
	]);
}

// the safe-zone numbers are written only in safe-zones.json; the tests read them from there
const SAFE = JSON.parse(
	readFileSync(join(import.meta.dir, "safe-zones.json"), "utf8"),
) as {
	community: {
		platforms: {
			[name: string]: {
				margins: { top: number; left: number; right: number };
			};
		};
	};
	profiles: { exclusions: number[][] }[];
};
const TOP_BANDS = SAFE.profiles.flatMap((p) =>
	p.exclusions.filter(([x, y, w]) => x === 0 && y === 0 && w === 1080),
);
const TOP_EXCLUDED = Math.max(
	...TOP_BANDS.map(([, , , h]) => h as number),
	...Object.values(SAFE.community.platforms).map((p) => p.margins.top),
);
// TikTok's top margin: the platform the references of this script style come from (#1635, 2026-11-24 the text was moved up to it)
const TIKTOK_TOP = SAFE.community.platforms.tiktok?.margins.top as number;
const SIDE_MARGIN = {
	left: Math.max(
		...Object.values(SAFE.community.platforms).map((p) => p.margins.left),
	),
	right: Math.max(
		...Object.values(SAFE.community.platforms).map((p) => p.margins.right),
	),
};

describe("tap skit template (#1635)", () => {
	test("the frame and the style point at each other; fullscreen and its styles are not touched", () => {
		expect(frame.default_style).toBe("tap-skit");
		// only the new frame: every declared frame is one more fixture pair the Proof must build
		expect(styleFrames(style)).toEqual(["fullscreen-top-text"]);
		const fullscreen = findFrame("fullscreen");
		expect(fullscreen?.default_style).toBe("explainer");
		expect(fullscreen?.banner).toBeUndefined();
		expect(fullscreen?.tracks.map((t) => t.id)).toEqual([
			"trk_screen",
			"trk_subtitle",
			"trk_narration",
			"trk_bgm",
			"trk_sfx",
		]);
		for (const id of ["what-if", "hey-claude"])
			expect(findStyle(id)?.frame).toBe("fullscreen");
		expect(
			STYLES.filter((s) => styleFrames(s).includes("fullscreen-top-text")).map(
				(s) => s.id,
			),
		).toEqual(["tap-skit"]);
	});

	test("a silent frame: the screen, the fixed top text and an effects track; no subtitles, narration, music or title lines", () => {
		expect(frame.tracks.map((t) => [t.id, t.role])).toEqual([
			["trk_screen", "screen"],
			["trk_banner_top_text", "banner"],
			["trk_sfx", "sfx"],
		]);
		expect(frame.subtitle).toBeUndefined();
		expect(frame.regions.subtitle).toBeUndefined();
		expect(frame.regions.title).toBeUndefined();
		expect(frame.title.presets).toEqual([]);
		// the footage fills the canvas, 60 fps like the footage it is made from
		expect(frame.regions.screen).toEqual({ x: 0, y: 0, w: 1080, h: 1920 });
		expect(frame.canvas.fps).toEqual({ num: 60, den: 1 });
		expect(frameSteps(frame).map((s) => s.id)).toEqual(["script", "screen"]);
		expect(style.audio.narration).toBe("optional");
		expect(style.audio.bgm).toBe("optional");
		// the sound is the filmed taps: a library sound effect is a choice, so the sfx floor is not judged (#1673)
		expect(style.audio.sfx).toBe("optional");
	});

	test("frame.apply puts the top text on its banner track at the frame's place and it is a valid document", () => {
		const doc = apply(createDocument({ name: "x" }), {
			type: "frame.apply",
			params: { frame: "fullscreen-top-text", style: "tap-skit" },
		});
		expect(validateDocument(doc, kinds)).toEqual([]);
		expect(doc.frame).toBe("fullscreen-top-text");
		expect(doc.style).toBe("tap-skit");
		expect(doc.canvas.fps).toEqual({ num: 60, den: 1 });
		const top = seg(doc, "seg_banner_top_text");
		expect(top.at_us).toBe(0);
		expect(top.props.y).toBeCloseTo((350 / 1920) * 2 - 1, 6);
		const asset = doc.assets.find((a) => a.id === top.asset_id);
		expect(asset?.props).toMatchObject({
			style_preset: "fullscreen-top-text.text",
			font_size: 56,
			color: "#FFFFFF",
		});
	});

	test("the top text runs the whole filmed clip, follows a changed clip and keeps the person's words", () => {
		let doc = filmed(9.6);
		expect(seg(doc, "seg_banner_top_text").duration_us).toBe(9_600_000);
		doc = apply(doc, {
			type: "text.set_content",
			params: {
				segment_id: "seg_banner_top_text",
				text: "금요일 오후 5시 55분에 온 메시지",
			},
		});
		// a longer clip: the title rule (the same one that keeps post-app's banner) moves the end, the words stay
		doc = apply(doc, {
			type: "segment.trim",
			params: { segment_id: "seg_filmed", edge: "end", to_us: 12_000_000 },
		});
		expect(titleSpanEnd(doc)).toBe(12_000_000);
		expect(seg(doc, "seg_banner_top_text").duration_us).toBe(12_000_000);
		const top = seg(doc, "seg_banner_top_text");
		expect(doc.assets.find((a) => a.id === top.asset_id)?.props.text).toBe(
			"금요일 오후 5시 55분에 온 메시지",
		);
	});

	test("one to four lines stay below TikTok's top margin and above y 600, one line also below every guide's top band, inside the side margins", () => {
		const banner = frame.banner?.[0];
		expect(banner?.preset).toBe("fullscreen-top-text.text");
		const size = Number(preset.props.font_size);
		const lineHeight = Number(preset.props.line_height);
		const center = banner?.center_y as number;
		const lines = style.numeric.top_text?.max_lines as number;
		expect(lines).toBe(4);
		// the planner centres the text block on the position (no vertical_align) and a line is size x line_height
		for (let n = 1; n <= lines; n++) {
			const height = n * size * lineHeight;
			expect(center - height / 2).toBeGreaterThanOrEqual(TIKTOK_TOP);
			expect(center + height / 2).toBeLessThanOrEqual(600);
		}
		// one line clears every guide's top band; two or more reach into the YouTube and Instagram guides' bands
		expect(center - (size * lineHeight) / 2).toBeGreaterThanOrEqual(
			TOP_EXCLUDED,
		);
		expect(center - size * lineHeight).toBeLessThan(TOP_EXCLUDED);
		expect(preset.props.vertical_align).toBeUndefined();
		const half = (Number(preset.props.max_width) * frame.canvas.width) / 2;
		expect(frame.canvas.width / 2 - half).toBeGreaterThanOrEqual(
			SIDE_MARGIN.left,
		);
		expect(frame.canvas.width / 2 + half).toBeLessThanOrEqual(
			frame.canvas.width - SIDE_MARGIN.right,
		);
	});

	test("the tap rules agree with each other and with the duration range", () => {
		const n = style.numeric;
		const taps = n.taps;
		if (!taps) throw new Error("taps missing");
		for (const r of [
			{
				min: n.duration_us.min,
				max: n.duration_us.max ?? Number.POSITIVE_INFINITY,
			},
			taps.per_group,
			taps.group_gap_us,
			taps.flurry_start_share,
			taps.flurry_interval_us,
			taps.flurry_count,
		])
			expect(r.min).toBeLessThan(r.max);
		// the final flurry fits in the video: it starts at a share of the shortest length and its taps fit before the end
		const shortest = n.duration_us.min;
		const flurryStart = taps.flurry_start_share.min * shortest;
		expect(
			flurryStart + taps.flurry_count.min * taps.flurry_interval_us.min,
		).toBeLessThanOrEqual(shortest);
		expect(taps.first_max_us).toBeLessThan(taps.group_gap_us.max);
		expect(taps.flurry_start_share.max).toBeLessThan(1);
	});

	test("style check: the length decides ok, the filmed clip leaves no gap; the filmed taps are for a person", () => {
		const ok = checkStyle(filmed(9.6), style, frame);
		expect(ok.ok).toBe(true);
		expect(ok.checks.map((c) => c.id)).toEqual([
			"duration",
			"screen_gap",
			"timing_measured",
		]);
		expect(ok.checks.find((c) => c.id === "screen_gap")?.ok).toBe(true);
		const tooShort = checkStyle(filmed(4), style, frame);
		expect(tooShort.ok).toBe(false);
		expect(tooShort.checks.find((c) => c.id === "duration")?.ok).toBe(false);
		const tooLong = checkStyle(filmed(14), style, frame);
		expect(tooLong.checks.find((c) => c.id === "duration")?.ok).toBe(false);
		// the checklist keeps every rule a person reads, each with its id or null
		expect(ok.checklist.filter((c) => c.check === null).length).toBeGreaterThan(
			5,
		);
	});

	test("the frame is the only one with the top text preset", () => {
		expect(preset.frame).toBe("fullscreen-top-text");
		for (const f of FRAMES)
			expect((f.banner ?? []).some((b) => b.preset === preset.id)).toBe(
				f.id === "fullscreen-top-text",
			);
	});
});
