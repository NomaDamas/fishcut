// A document whose recorded frame no longer exists. `canvas-dark` was removed in #2178, and projects made from it keep
// `"frame": "canvas-dark"` in their document.json: that file is not migrated. Such a document reads like one made
// without a frame (an imported CapCut draft), keeps its frame id on save, and is refused only where a command names
// the missing frame, with a message that says so.
import { describe, expect, test } from "bun:test";
import type { Command } from "../commands/index.ts";
import {
	createAsset,
	createDocument,
	createSegment,
	parseDocument,
	serializeDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { spokenSegments } from "../project/language-version.ts";
import { apply, kinds, runner } from "../test/fixtures/letterbox-document.ts";
import { audioDuckingForDocument } from "./audio-mix.ts";
import { subtitleLook } from "./captions.ts";
import {
	checkStyle,
	findFrame,
	findPreset,
	findStyle,
	frameOfDocument,
	languageOfDocument,
	styleOfDocument,
} from "./index.ts";

const GONE = "canvas-dark";

/** What a canvas-dark project looked like: canvas, fullscreen and it share their tracks, so only `frame` differs. */
function removedFrameDoc(): VideoDocument {
	let doc = apply(createDocument({ name: "old explainer" }), [
		{
			type: "frame.apply",
			params: { frame: "fullscreen", style: "explainer" },
		},
		{
			type: "script.set",
			params: {
				lines: [
					{ id: "l1", text: "설명 쇼츠는 한 장면에 메시지 하나를 담습니다" },
				],
			},
		},
	]);
	const voice = createAsset(kinds, {
		id: "asset_voice",
		kind: "audio",
		source: { root: "project", path: "voice.wav", sha256: "0".repeat(64) },
		props: { duration_us: 4_000_000 },
	});
	const bgm = createAsset(kinds, {
		id: "asset_bgm",
		kind: "audio",
		source: { root: "project", path: "bgm.wav", sha256: "1".repeat(64) },
		props: { duration_us: 4_000_000 },
	});
	const clip = (id: string, asset_id: string) =>
		createSegment(kinds, {
			id,
			kind: "audio",
			asset_id,
			at_us: 0,
			duration_us: 4_000_000,
			source: { in_us: 0, out_us: 4_000_000 },
		});
	doc = {
		...doc,
		assets: [voice, bgm],
		tracks: doc.tracks.map((t) =>
			t.id === "trk_narration"
				? { ...t, segments: [clip("seg_voice", voice.id)] }
				: t.id === "trk_bgm"
					? { ...t, segments: [clip("seg_bgm", bgm.id)] }
					: t,
		),
	};
	// its subtitles were built on canvas-dark: their text assets name the preset that is gone too
	doc = apply(doc, {
		type: "subtitles.build",
		params: { frame: "fullscreen", style: "explainer" },
	});
	doc = {
		...doc,
		assets: doc.assets.map((a) =>
			a.props.style_preset === "fullscreen.subtitle"
				? { ...a, props: { ...a.props, style_preset: "canvas-dark.subtitle" } }
				: a,
		),
	};
	// the frame id the file records, as a canvas-dark project's did
	return { ...doc, frame: GONE, style: "explainer" };
}

const refuse = (doc: VideoDocument, command: Parameters<typeof apply>[1]) => {
	const r = runner.apply(doc, command, { actor: "ai" });
	if (r.ok) throw new Error("expected the command to be refused");
	return r.errors;
};

describe("a document whose recorded frame was removed (canvas-dark, #2178)", () => {
	test("the frame is gone from the catalog and the document still opens, validates and saves with its frame id", () => {
		expect(findFrame(GONE)).toBeUndefined();
		const doc = removedFrameDoc();
		expect(validateDocument(doc, kinds)).toEqual([]);
		const opened = parseDocument(serializeDocument(doc), { kinds });
		if (!opened.ok) throw new Error(JSON.stringify(opened.errors));
		expect(opened).toEqual({ ok: true, doc });
		// nothing rewrites the file: the id stays so a person can see where the project came from
		expect(opened.doc.frame).toBe(GONE);
		expect(serializeDocument(opened.doc)).toBe(serializeDocument(doc));
	});

	test("it reads as a document without a frame: no frame, its style kept, defaults for the look and the checks", () => {
		const doc = removedFrameDoc();
		expect(frameOfDocument(doc)).toBeUndefined();
		// the style the project was made with still exists and is not dropped for the missing frame
		expect(styleOfDocument(doc)?.id).toBe("explainer");
		expect(languageOfDocument(doc)).toBe("ko");
		// a new subtitle takes the default look, not a frame's
		const look = subtitleLook(doc);
		expect(look.props.style_preset).not.toBe("canvas-dark.subtitle");
		expect(
			doc.assets.filter((a) => a.props.style_preset === "canvas-dark.subtitle")
				.length,
		).toBeGreaterThan(0);
		expect(findPreset("canvas-dark.subtitle")).toBeUndefined();
		// the style check runs with the style's own frame (what the daemon's `style check` does for it)
		const explainer = findStyle("explainer");
		const canvas = findFrame("canvas");
		if (!explainer || !canvas) throw new Error("templates missing");
		const report = checkStyle(doc, explainer, canvas);
		expect(report.checks.length).toBeGreaterThan(0);
	});

	test("subtitles.build and frame.apply with the missing frame are refused as not_found and name it; the frame it fits now works", () => {
		const doc = removedFrameDoc();
		const commands: Command[] = [
			{
				type: "subtitles.build",
				params: { frame: GONE, style: "explainer" },
			},
			{ type: "frame.apply", params: { frame: GONE } },
		];
		for (const command of commands) {
			const errors = refuse(doc, command);
			expect(errors[0]?.code).toBe("not_found");
			expect(errors[0]?.message).toContain(`frame "${GONE}" does not exist`);
		}
		// fullscreen has the same tracks, so its subtitles build on this document; the recorded frame id stays
		const built = apply(doc, {
			type: "subtitles.build",
			params: { frame: "fullscreen", style: "explainer" },
		});
		expect(built.frame).toBe(GONE);
		// a language version still finds the subtitles and the narration to replace from the roles its tracks carry
		const spoken = spokenSegments(built);
		expect(spoken.subtitles.length).toBeGreaterThan(0);
		expect(spoken.narration).toEqual(["seg_voice"]);
		expect(
			built.tracks.find((t) => t.id === "trk_subtitle")?.segments.length,
		).toBeGreaterThan(0);
	});

	test("segment.insert still works and puts the picture on the screen track, where the frame put it", () => {
		const doc = removedFrameDoc();
		const made = apply(doc, {
			type: "segment.insert",
			params: {
				asset: {
					id: "asset_pic",
					kind: "image",
					source: {
						root: "project",
						path: "media/a.png",
						sha256: "a".repeat(64),
					},
					props: { width: 400, height: 300 },
				},
				id: "seg_pic",
				at_us: 0,
			},
		});
		const t = made.tracks.find((x) =>
			x.segments.some((s) => s.id === "seg_pic"),
		);
		expect(t?.id).toBe("trk_screen");
		expect(validateDocument(made, kinds)).toEqual([]);
	});

	test("the export mix still ducks the BGM under the narration from the roles its tracks carry", () => {
		const doc = removedFrameDoc();
		const policy = audioDuckingForDocument({
			...doc,
			script: {
				lines: [
					{
						id: "line_1",
						text: "첫 문장",
						words: [
							{ id: "w1", text: "첫", start_us: 500_000, end_us: 900_000 },
						],
					},
				],
			},
		});
		expect(policy).toMatchObject({
			reference_segment_ids: ["seg_voice"],
			target_segment_ids: ["seg_bgm"],
			// what canvas-dark's `audio.bgm.under_db` was, now the mix profile's
			bgm_below_voice_db: 14,
		});
		expect(policy?.windows).toHaveLength(1);
		// a document that never had a frame (an imported draft) keeps no policy
		const { frame: _no, ...frameless } = doc;
		expect(audioDuckingForDocument(frameless as VideoDocument)).toBeUndefined();
	});
});
