import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import {
	createAsset,
	createDocument,
	createSegment,
} from "../document/build.ts";
import { validTemplateSnapshot } from "../document/template-snapshot.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import {
	audioDuckingForDocument,
	audioMixProfile,
	sfxLevelRule,
	sfxLevelTargets,
} from "./audio-mix.ts";
import { findFrame } from "./catalog.ts";
import { templateSnapshot } from "./snapshot.ts";

const kinds = createDefaultKinds();
const runner = new CommandRunner(kinds, createDefaultCommands());

function frameDocument() {
	let doc = createDocument({ name: "mix" });
	const applied = runner.apply(
		doc,
		{ type: "frame.apply", params: { frame: "letterbox" } },
		{ actor: "ai" },
	);
	if (!applied.ok) throw new Error(JSON.stringify(applied.errors));
	doc = applied.doc;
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
	const voiceSegment = createSegment(kinds, {
		id: "seg_voice",
		kind: "audio",
		asset_id: voice.id,
		at_us: 0,
		duration_us: 4_000_000,
		source: { in_us: 0, out_us: 4_000_000 },
	});
	const bgmSegment = createSegment(kinds, {
		id: "seg_bgm",
		kind: "audio",
		asset_id: bgm.id,
		at_us: 0,
		duration_us: 4_000_000,
		source: { in_us: 0, out_us: 4_000_000 },
	});
	return {
		...doc,
		assets: [voice, bgm],
		script: {
			lines: [
				{
					id: "line_1",
					text: "첫 문장",
					words: [{ id: "w1", text: "첫", start_us: 500_000, end_us: 900_000 }],
				},
			],
		},
		tracks: doc.tracks.map((track) =>
			track.id === "trk_narration"
				? { ...track, segments: [voiceSegment] }
				: track.id === "trk_bgm"
					? { ...track, segments: [bgmSegment] }
					: track,
		),
	};
}

describe("audio mix policy", () => {
	// 45fa8529c (#1391): any missing endpoint switches the entire mix to the narration clip's boundaries.
	test("duck the full narration clip until every spoken word has a complete interval", () => {
		const frame = frameDocument();
		for (let mask = 0; mask < 64; mask++) {
			const words = Array.from({ length: 3 }, (_, i) => ({
				id: `w${i}`,
				text: "말",
				...(mask & (1 << (2 * i)) ? { start_us: 200_000 + i * 300_000 } : {}),
				...(mask & (2 << (2 * i)) ? { end_us: 400_000 + i * 300_000 } : {}),
			}));
			const lines = [
				{ id: "blank", text: "", words: [] },
				{ id: "first", text: "말 말", words: words.slice(0, 2) },
				{ id: "last", text: "말", words: words.slice(2) },
			];
			const policy = audioDuckingForDocument({ ...frame, script: { lines } });
			const spans = policy?.windows.map(({ start_us, end_us }) => [
				start_us,
				end_us,
			]);
			expect(spans, `timing mask ${mask}`).toEqual(
				mask === 63
					? [
							[200_000, 700_000],
							[800_000, 1_000_000],
						]
					: [[0, 4_000_000]],
			);
		}
	});

	test("keeps final loudness targets in the shared profile data", () => {
		expect(audioMixProfile("spoken").target_lufs).toBe(-16);
		expect(audioMixProfile("energetic").target_lufs).toBe(-14);
		expect(() => audioMixProfile("missing")).toThrow("audio mix profile");
	});

	test("builds a spoken BGM ducking window from measured script words", () => {
		const policy = audioDuckingForDocument(frameDocument());
		expect(policy).toEqual({
			reference_segment_ids: ["seg_voice"],
			target_segment_ids: ["seg_bgm"],
			bgm_below_voice_db: 14,
			windows: [
				{
					start_us: 500_000,
					end_us: 900_000,
					duck_db: -6,
					attack_us: 80_000,
					release_us: 180_000,
				},
			],
		});
	});

	test("uses the narration segment when any spoken line is not fully timed", () => {
		const doc = {
			...frameDocument(),
			script: {
				lines: [
					{
						id: "line_1",
						text: "첫 문장",
						words: [
							{ id: "w1", text: "첫", start_us: 500_000, end_us: 900_000 },
						],
					},
					{
						id: "line_2",
						text: "둘째 문장",
						words: [{ id: "w2", text: "둘째" }],
					},
				],
			},
		};
		const policy = audioDuckingForDocument(doc);

		expect(policy?.windows).toEqual([
			{
				start_us: 0,
				end_us: 4_000_000,
				duck_db: -6,
				attack_us: 80_000,
				release_us: 180_000,
			},
		]);
	});
});

test("a portable mix keeps the saved BGM gap and duck envelope without a catalog entry", () => {
	const doc = frameDocument();
	const frame = findFrame("letterbox");
	if (!frame) throw new Error("missing frame");
	const saved = templateSnapshot({
		...frame,
		id: "portable",
		audio: { bgm: { library_id: "bgm_009", under_db: 7 } },
	});
	if (!saved) throw new Error("missing snapshot");
	const mix = audioDuckingForDocument({
		...doc,
		frame: "portable",
		template_snapshot: { ...saved, mix: { ...saved.mix, duck_db: -2 } },
	});
	expect(mix?.bgm_below_voice_db).toBe(7);
	expect(mix?.windows[0]?.duck_db).toBe(-2);
});

// 효과음 음량 정하기 (#2362): the two numbers are the profile's, and a document saved before they existed keeps working
describe("sound effect level rule (#2362)", () => {
	test("every profile holds the two numbers: 9 dB under the voice, a -4 dBFS peak ceiling", () => {
		for (const id of ["spoken", "energetic", "music"]) {
			expect(audioMixProfile(id).sfx_below_voice_db).toBe(9);
			expect(audioMixProfile(id).sfx_peak_ceiling_dbfs).toBe(-4);
		}
	});

	test("a snapshot saved without the two keys stays valid and takes the profile's numbers; a saved value wins", () => {
		const frame = findFrame("letterbox");
		if (!frame) throw new Error("missing frame");
		// a frame that is not bundled keeps its own snapshot in the document
		const saved = templateSnapshot({ ...frame, id: "portable" });
		if (!saved) throw new Error("missing snapshot");
		const {
			sfx_below_voice_db: _a,
			sfx_peak_ceiling_dbfs: _b,
			...old
		} = saved.mix;
		const doc = {
			...frameDocument(),
			frame: "portable",
			template_snapshot: { ...saved, mix: old },
		};
		expect(validTemplateSnapshot(doc as never)).toBe(true);
		expect(sfxLevelRule(doc)).toEqual({
			below_voice_db: 9,
			peak_ceiling_dbfs: -4,
		});
		const own = {
			...doc,
			template_snapshot: {
				...saved,
				mix: { ...saved.mix, sfx_below_voice_db: 6, sfx_peak_ceiling_dbfs: -2 },
			},
		};
		expect(validTemplateSnapshot(own as never)).toBe(true);
		expect(sfxLevelRule(own)).toEqual({
			below_voice_db: 6,
			peak_ceiling_dbfs: -2,
		});
		// a value that is there must still be a number
		const bad = {
			...doc,
			template_snapshot: {
				...saved,
				mix: { ...saved.mix, sfx_below_voice_db: "9" },
			},
		};
		expect(validTemplateSnapshot(bad as never)).toBe(false);
	});

	test("the narration and the effects are found by the roles of the frame's tracks, and by track id without a frame", () => {
		const doc = frameDocument();
		expect(sfxLevelTargets(doc)).toEqual({
			narration_segment_ids: ["seg_voice"],
			sfx_segment_ids: [],
		});
		const { frame: _frame, ...frameless } = doc;
		expect(sfxLevelTargets(frameless)).toEqual({
			narration_segment_ids: ["seg_voice"],
			sfx_segment_ids: [],
		});
	});
});
