// The 3D fullscreen group (row 15, #411): the what-if and hey-claude script styles on the fullscreen frame. The
// styles carry the default voices (by language), the speakers' voices and subtitle colours and what-if's voice effects;
// subtitles.build paints each line's chunks in its speaker's colour, and a one-line style keeps chunks to one line
// of the frame's two-line box (the style check judges the same width).
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	createDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import {
	checkStyle,
	findFrame,
	findPreset,
	findStyle,
	styleFrames,
	textWidthPx,
} from "./index.ts";
import { styleVoice } from "./voice.ts";

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());

function apply(
	doc: VideoDocument,
	commands: Command | Command[],
): VideoDocument {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 1));
	return r.doc;
}

const must = <T>(v: T | undefined): T => {
	if (v === undefined) throw new Error("missing");
	return v;
};

// a narrator line, then three speakers; times 0.4 s per word
const LINES: { id: string; text: string; speaker?: string }[] = [
	{ id: "l1", text: "Late one night in a very small and quiet office" },
	{
		id: "l2",
		text: "Hey Claude, can you water my plants for me today?",
		speaker: "aiden",
	},
	{
		id: "l3",
		text: "I only have words, not a watering can.",
		speaker: "clawd",
	},
	{ id: "l4", text: "I would simply buy a robot.", speaker: "codey" },
];

function built(style: string): VideoDocument {
	let doc = apply(createDocument({ name: style }), [
		{ type: "frame.apply", params: { frame: "fullscreen" } },
		{ type: "script.set", params: { lines: LINES as unknown as Json } },
	]);
	let t = 0;
	const times: { word_id: string; start_us: number; end_us: number }[] = [];
	for (const l of doc.script.lines)
		for (const w of l.words) {
			times.push({ word_id: w.id, start_us: t, end_us: t + 350_000 });
			t += 400_000;
		}
	doc = apply(doc, { type: "script.set_word_times", params: { times } });
	return apply(doc, {
		type: "subtitles.build",
		params: { frame: "fullscreen", style },
	});
}

function chunks(doc: VideoDocument) {
	const track = must(doc.tracks.find((t) => t.id === "trk_subtitle"));
	return track.segments.map((s) => {
		const asset = must(doc.assets.find((a) => a.id === s.asset_id));
		const line = must(
			doc.script.lines.find((l) =>
				l.words.some((w) => w.id === s.anchors?.start?.word_id),
			),
		);
		return {
			line: line.id,
			text: String(asset.props.text),
			color: String(asset.props.color),
			size: Number(asset.props.font_size),
		};
	});
}

// covers(command): frame-fullscreen-styles
describe("3D fullscreen styles (row 15)", () => {
	test("what-if and hey-claude are fullscreen styles; fullscreen keeps the default explainer", () => {
		expect(must(findFrame("fullscreen")).default_style).toBe("explainer");
		for (const id of ["what-if", "hey-claude"])
			expect(styleFrames(must(findStyle(id)))).toEqual(["fullscreen"]);
		expect(styleFrames(must(findStyle("explainer")))).toContain("fullscreen");
	});

	test("voices: what-if speaks Korean with Supertonic, English with Qwen ryan, both through megaphone+room", () => {
		const style = must(findStyle("what-if"));
		const ko = styleVoice(style, "ko");
		expect(ko).toMatchObject({ model: "supertonic-3", voice: "M1", rate: 8.5 });
		const en = styleVoice(style, "en");
		expect(en).toMatchObject({
			model: "qwen3-tts-customvoice-1.7b",
			voice: "ryan",
			rate: 5.5,
		});
		for (const v of [ko, en])
			expect(v.fx).toEqual({ preset: "megaphone+room" });
	});

	test("voices: hey-claude's speakers keep their Qwen voices; Korean Claude is Supertonic M1", () => {
		const style = must(findStyle("hey-claude"));
		const en = styleVoice(style, "en");
		expect(en).toMatchObject({ voice: "ryan", rate: 5.5 });
		expect(en.speakers).toMatchObject({
			aiden: { model: "qwen3-tts-customvoice-1.7b", voice: "aiden" },
			clawd: { model: "qwen3-tts-customvoice-1.7b", voice: "ryan" },
			codey: { model: "qwen3-tts-customvoice-1.7b", voice: "dylan" },
		});
		const ko = styleVoice(style, "ko");
		expect(ko).toMatchObject({ model: "supertonic-3", voice: "M1", rate: 5.4 });
		expect(ko.speakers.clawd).toEqual({ model: "supertonic-3", voice: "M1" });
		expect(ko.speakers.aiden?.voice).toBe("aiden");
		expect(en.fx).toBeUndefined();
	});

	test("subtitles.build paints each line in its speaker's colour; the narrator keeps the preset's", () => {
		const style = must(findStyle("hey-claude"));
		const doc = built("hey-claude");
		const preset = must(findPreset("fullscreen.subtitle")).props;
		const want: Record<string, string> = {
			l1: String(preset.color),
			l2: "#FFFFFF",
			l3: "#FFD57A",
			l4: "#9EF2DF",
		};
		const got = chunks(doc);
		expect(new Set(got.map((c) => c.line))).toEqual(
			new Set(["l1", "l2", "l3", "l4"]),
		);
		for (const c of got) expect(c.color).toBe(want[c.line] as string);
		// the colours come from the style, so they match voice.speakers
		expect(style.voice.speakers?.clawd?.caption_color).toBe("#FFD57A");
		expect(validateDocument(doc, kinds)).toEqual([]);
		// a style without speakers (what-if) leaves every chunk in the preset's colour
		for (const c of chunks(built("what-if")))
			expect(c.color).toBe(String(preset.color));
	});

	test("one-line style: hey-claude chunks fit one line of the two-line box, and the style check agrees", () => {
		const frame = must(findFrame("fullscreen"));
		const box = must(frame.regions.subtitle);
		const one = chunks(built("hey-claude"));
		for (const c of one)
			expect(textWidthPx(c.text, c.size)).toBeLessThanOrEqual(box.max_width);
		const doc = built("hey-claude");
		const report = checkStyle(doc, must(findStyle("hey-claude")), frame);
		const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
		expect(byId.subtitle_one_line?.ok).toBe(true);
		expect(byId.subtitle_one_line?.limit).toBe(`폭 ${box.max_width}px`);
		// what-if may wrap to the box's two lines, so the style check has no one-line item for it
		expect(
			checkStyle(
				built("what-if"),
				must(findStyle("what-if")),
				frame,
			).checks.some((c) => c.id === "subtitle_one_line"),
		).toBe(false);
	});

	test("what-if has English tone rules and no link to the videos they were read from (#411, #2611)", () => {
		const style = must(findStyle("what-if"));
		const rules = style.tone_by_language?.en ?? [];
		expect(rules.length).toBeGreaterThanOrEqual(8);
		expect(new Set(rules.map((r) => r.id)).size).toBe(rules.length);
		for (const r of rules)
			expect(Object.keys(r).sort()).toEqual(["id", "rule"]);
		expect(JSON.stringify(style)).not.toContain("://");
	});
});
