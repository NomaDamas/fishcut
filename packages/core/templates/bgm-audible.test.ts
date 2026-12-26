// BGM이 들리는지 (#2154): the style check's `bgm_audible` warns when the narration fills nearly the whole video and the
// music carries no `loudness_target_lufs` of its own. The mixer then ducks the music all the time and it sits about 20 dB
// under the voice (audio-mix.md 「BGM」). A document-only check: no audio is rendered or measured, so every document
// here is synthetic (a few segments with a made-up wav path, no file is read).
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import { createDocument } from "../document/build.ts";
import type { VideoDocument } from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { audioMixProfile } from "./audio-mix.ts";
import {
	BGM_AUDIBLE_NARRATION_SHARE,
	checkStyle,
	findFrame,
	findStyle,
	type Style,
} from "./index.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());

const TOTAL_US = 10_000_000;

function apply(doc: VideoDocument, command: Command): VideoDocument {
	const r = runner.apply(doc, command, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

function started(frame = "letterbox", style = "dev-demo"): VideoDocument {
	return apply(createDocument({ name: "t" }), {
		type: "frame.apply",
		params: { frame, style },
	});
}

function audioAsset(id: string, durationUs: number) {
	return {
		id: `asset_${id}`,
		kind: "audio",
		source: { root: "project", path: `${id}.wav`, sha256: "0".repeat(64) },
		props: { duration_us: durationUs },
	};
}

/** A sound on a track (`segment.add`), the way an agent places narration and music. */
function place(
	doc: VideoDocument,
	trackId: string,
	id: string,
	atUs: number,
	durationUs: number,
	props: { [k: string]: number } = {},
): VideoDocument {
	return apply(doc, {
		type: "segment.add",
		params: {
			track_id: trackId,
			id: `seg_${id}`,
			at_us: atUs,
			duration_us: durationUs,
			asset: audioAsset(id, durationUs),
			props,
		},
	});
}

/** A 10 s video: the music runs all of it, the narration covers `voiced` microseconds from the start. */
function short(voicedUs: number, bgmProps: { [k: string]: number } = {}) {
	const withMusic = place(started(), "trk_bgm", "bgm", 0, TOTAL_US, bgmProps);
	return place(withMusic, "trk_narration", "voice", 0, voicedUs);
}

function audible(
	doc: VideoDocument,
	frame = "letterbox",
	style: Style | undefined = findStyle("dev-demo"),
) {
	const f = findFrame(frame);
	if (!style || !f) throw new Error("templates missing");
	return checkStyle(doc, style, f).checks.find((c) => c.id === "bgm_audible");
}

const profile = audioMixProfile("spoken");
// the gap the music sits at while the narration ducks it all the time: the frame's own gap (14) plus the duck (6)
const DUCKED_DB = profile.bgm_below_voice_db + Math.abs(profile.duck_db);

describe("bgm_audible (#2154)", () => {
	test("narration over nearly the whole video and music with no target of its own warns", () => {
		const c = audible(short(9_600_000));
		expect(c?.ok).toBe(false);
		expect(c?.level).toBe("warn");
		// the value says how much of the video the narration covers and how far under the voice the music sits
		expect(c?.value).toContain("96%");
		expect(c?.value).toContain(`${DUCKED_DB}dB`);
		expect(c?.message).toContain("loudness_target_lufs");
		expect(c?.message).toContain("audio-mix.md");
	});

	test("the numbers come from audio-mix.json: 14 dB under the voice and a 6 dB duck", () => {
		expect(profile.bgm_below_voice_db).toBe(14);
		expect(profile.duck_db).toBe(-6);
		expect(DUCKED_DB).toBe(20);
	});

	test("a music piece with its own loudness_target_lufs passes", () => {
		const c = audible(short(9_600_000, { loudness_target_lufs: -22 }));
		expect(c?.ok).toBe(true);
		expect(c?.level).toBe("warn");
		expect(c?.value).toContain("96%");
	});

	test("sparse narration passes without a target: the music comes back between the lines", () => {
		const c = audible(short(5_000_000));
		expect(c?.ok).toBe(true);
		expect(c?.value).toContain("50%");
	});

	test(`the share ${BGM_AUDIBLE_NARRATION_SHARE * 100}% is the line: at it warns, a hair under it passes`, () => {
		const at = Math.round(TOTAL_US * BGM_AUDIBLE_NARRATION_SHARE);
		expect(audible(short(at))?.ok).toBe(false);
		expect(audible(short(at - 1))?.ok).toBe(true);
	});

	test("narration pieces with gaps are counted by the time they cover, not by their number", () => {
		// 4 s + 4.5 s of 10 s: 85 percent, with a one second gap in the middle and half a second at the end
		let doc = place(started(), "trk_bgm", "bgm", 0, TOTAL_US);
		doc = place(doc, "trk_narration", "v1", 0, 4_000_000);
		doc = place(doc, "trk_narration", "v2", 5_000_000, 4_500_000);
		const c = audible(doc);
		expect(c?.ok).toBe(true);
		expect(c?.value).toContain("85%");
		// the same two pieces without the gap cover 95 percent
		let packed = place(started(), "trk_bgm", "bgm", 0, TOTAL_US);
		packed = place(packed, "trk_narration", "v1", 0, 4_500_000);
		packed = place(packed, "trk_narration", "v2", 4_500_000, 5_000_000);
		expect(audible(packed)?.ok).toBe(false);
		expect(audible(packed)?.value).toContain("95%");
	});

	test("overlapping narration pieces are counted once", () => {
		// two pieces of the same 5 s, written into the document as a hand edit could leave them
		const doc = short(5_000_000);
		const voice = doc.tracks
			.find((t) => t.id === "trk_narration")
			?.segments.find((s) => s.id === "seg_voice");
		if (!voice) throw new Error("voice missing");
		const doubled: VideoDocument = {
			...doc,
			tracks: doc.tracks.map((t) =>
				t.id === "trk_narration"
					? {
							...t,
							segments: [
								...t.segments,
								{ ...voice, id: "seg_voice_again", duration_us: 4_000_000 },
							],
						}
					: t,
			),
		};
		const c = audible(doubled);
		expect(c?.ok).toBe(true);
		expect(c?.value).toContain("50%");
	});

	test("a music piece without a target among pieces with one still warns, and the value counts it", () => {
		let doc = place(started(), "trk_bgm", "bgm1", 0, 5_000_000, {
			loudness_target_lufs: -22,
		});
		doc = place(doc, "trk_bgm", "bgm2", 5_000_000, 5_000_000);
		doc = place(doc, "trk_narration", "voice", 0, 9_800_000);
		const c = audible(doc);
		expect(c?.ok).toBe(false);
		expect(c?.value).toContain("1개");
	});

	test("nothing to judge without music, without narration, or when the music cannot be heard anyway", () => {
		const noMusic = place(started(), "trk_narration", "voice", 0, TOTAL_US);
		expect(audible(noMusic)).toBeUndefined();
		const noVoice = place(started(), "trk_bgm", "bgm", 0, TOTAL_US);
		expect(audible(noVoice)).toBeUndefined();
		// a muted music track is not heard
		const muted = apply(short(TOTAL_US), {
			type: "track.set",
			params: { track_id: "trk_bgm", muted: true },
		});
		expect(audible(muted)).toBeUndefined();
		// a disabled music piece is not heard either
		const base = short(TOTAL_US);
		const off: VideoDocument = {
			...base,
			tracks: base.tracks.map((t) =>
				t.id === "trk_bgm"
					? {
							...t,
							segments: t.segments.map((s) => ({ ...s, disabled: true })),
						}
					: t,
			),
		};
		expect(audible(off)).toBeUndefined();
	});

	test("a profile without a duck never keeps the music down: nothing to judge", () => {
		const style = findStyle("dev-demo");
		if (!style) throw new Error("dev-demo missing");
		expect(audioMixProfile("music").duck_db).toBe(0);
		const noDuck: Style = {
			...style,
			audio: { ...style.audio, mix_profile: "music" },
		};
		expect(audible(short(TOTAL_US), "letterbox", noDuck)).toBeUndefined();
	});

	test("a frame whose music sits only 0 dB under the voice stays audible while it is ducked", () => {
		// product-stage + motion-graphics (energetic): the music is placed at the voice level and the duck takes 6 dB, far
		// inside the profile's own 14 dB, so full narration is no reason to warn
		const doc = place(
			place(
				started("product-stage", "motion-graphics"),
				"trk_bgm",
				"bgm",
				0,
				TOTAL_US,
			),
			"trk_narration",
			"voice",
			0,
			TOTAL_US,
		);
		const c = audible(doc, "product-stage", findStyle("motion-graphics"));
		expect(c?.ok).toBe(true);
		expect(c?.value).toContain("100%");
		expect(c?.value).toContain(`${Math.abs(profile.duck_db)}dB`);
	});

	test("the warning leaves the report's ok alone and the other checks as they were", () => {
		const style = findStyle("dev-demo");
		const frame = findFrame("letterbox");
		if (!style || !frame) throw new Error("templates missing");
		const warned = checkStyle(short(9_600_000), style, frame);
		const targeted = checkStyle(
			short(9_600_000, { loudness_target_lufs: -22 }),
			style,
			frame,
		);
		const others = (r: typeof warned) =>
			r.checks.filter((c) => c.id !== "bgm_audible");
		expect(others(warned)).toEqual(others(targeted));
		expect(warned.ok).toBe(targeted.ok);
		// it is listed right after the `bgm` check
		const ids = warned.checks.map((c) => c.id);
		expect(ids.indexOf("bgm_audible")).toBe(ids.indexOf("bgm") + 1);
	});
});
