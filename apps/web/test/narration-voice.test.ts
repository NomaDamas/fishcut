// What the narration step reads and sends to change the voice (#1623, #2290): the voice the narration was made with, what
// gave it that voice and the ones before it come from the asset's 출처 기록; a voice picked for the video is found again
// from them; 시험 듣기 sends the same style and voice options as the run, for one line; a record runs again with model and
// voice together.
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "@fishcut/core/commands";
import { createDocument, type VideoDocument } from "@fishcut/core/document";
import type { Json } from "@fishcut/core/kernel";
import { createDefaultKinds } from "@fishcut/core/kinds";
import { ModelCatalog, modelSummary } from "@fishcut/core/providers";
import type { VoiceRecord } from "@fishcut/core/providers/voice-record";
import { findFrame, findStyle, styleVoice } from "@fishcut/core/templates";
import type { VoicePresets } from "../src/features/channel-voice";
import { recordLabel } from "../src/features/channel-voice";
import {
	NO_VOICES,
	narrationVoices,
	recordOptions,
	sampleLine,
	sampleParams,
	scriptCommands,
	synthesizeParams,
} from "../src/widgets/short-steps/lib/short.ts";
import {
	choiceOfRecord,
	chosenModel,
	modelLabel,
	voiceOptions,
	voiceSummary,
} from "../src/widgets/short-steps/ui/VoiceSettings.tsx";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());
const frame = findFrame("letterbox");
const style = findStyle("dev-demo");
if (!frame || !style) throw new Error("no letterbox or dev-demo");

function apply(doc: VideoDocument, c: Command | Command[]): VideoDocument {
	const r = runner.apply(doc, c, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

const json = (v: unknown) => v as Json;
const rec = (model: string, name: string): VoiceRecord => ({
	model,
	voice: { mode: "preset", name },
});

/** A letterbox document with a finished narration whose provenance carries `params`. */
function narrated(params: { [key: string]: Json }): VideoDocument {
	return apply(createDocument({ name: "voice" }), [
		{ type: "frame.apply", params: { frame: "letterbox" } },
		{
			type: "script.set",
			params: {
				lines: [
					{ id: "l1", text: "첫 줄입니다", speaker: "clawd" },
					{ id: "l2", text: "둘째 줄입니다" },
				],
			},
		},
		{
			type: "segment.add",
			params: {
				track_id: "trk_narration",
				id: "seg_voice",
				at_us: 0,
				duration_us: 4_000_000,
				asset: {
					id: "asset_voice",
					kind: "audio",
					name: "Narration",
					source: {
						root: "project",
						path: "media/speech/0123456789abcdef.wav",
						sha256: "a".repeat(64),
						bytes: 100,
					},
					provenance: {
						provider: "supertonic",
						recipe_hash: "b".repeat(64),
						params,
					},
					props: { duration_us: 4_000_000, sample_rate: 48000, channels: 1 },
				},
			},
		},
	]);
}

describe("the voices of the narration", () => {
	test("the voice it was made with first, then the ones before it", () => {
		const doc = narrated({
			model: "supertonic-3",
			voice: json({ mode: "preset", name: "M2" }),
			voice_from: "channel",
			rate: 7.6,
			voice_history: json([rec("supertonic-3", "M1"), rec("fake", "x")]),
			language: "ko",
		});
		const v = narrationVoices(doc, frame);
		expect(v.now).toEqual(rec("supertonic-3", "M2"));
		expect([v.from, v.rate]).toEqual(["channel", 7.6]);
		expect(v.made).toEqual([
			rec("supertonic-3", "M2"),
			rec("supertonic-3", "M1"),
			rec("fake", "x"),
		]);
	});

	test("a narration made before the history existed has its own voice and nothing behind it", () => {
		const v = narrationVoices(
			narrated({
				model: "supertonic-3",
				voice: json({ mode: "preset", name: "M1" }),
			}),
			frame,
		);
		expect(v.made).toEqual([rec("supertonic-3", "M1")]);
		// nor does it say what gave it its voice (#2290)
		expect(v.from).toBeUndefined();
	});

	test("no narration, or one that is still a placeholder, has no voice", () => {
		const bare = apply(createDocument({ name: "none" }), [
			{ type: "frame.apply", params: { frame: "letterbox" } },
		]);
		expect(narrationVoices(bare, frame)).toEqual(NO_VOICES);
		const waiting = apply(bare, [
			{
				type: "segment.add",
				params: {
					track_id: "trk_narration",
					id: "seg_wait",
					at_us: 0,
					duration_us: 1_000_000,
					asset: {
						id: "asset_wait",
						kind: "placeholder",
						props: { for_kind: "audio" },
						provenance: {
							provider: "supertonic",
							recipe_hash: "c".repeat(64),
							params: {
								model: "supertonic-3",
								voice: json({ mode: "preset", name: "M1" }),
							},
						},
					},
				},
			},
		]);
		expect(narrationVoices(waiting, frame)).toEqual(NO_VOICES);
	});

	test("a re-make that did not finish has no voice now, but the voices it carried stay listed", () => {
		const placeholder = apply(
			narrated({
				model: "supertonic-3",
				voice: json({ mode: "preset", name: "M1" }),
			}),
			[
				{
					type: "asset.add",
					params: {
						id: "asset_again",
						kind: "placeholder",
						props: { for_kind: "audio" },
						provenance: {
							provider: "supertonic",
							recipe_hash: "d".repeat(64),
							params: {
								model: "supertonic-3",
								voice: json({ mode: "preset", name: "M2" }),
								voice_history: json([
									rec("supertonic-3", "M1"),
									rec("fake", "x"),
								]),
							},
						},
					},
				},
				{
					type: "asset.replace",
					params: { segment_id: "seg_voice", asset_id: "asset_again" },
				},
			],
		);
		expect(narrationVoices(placeholder, frame)).toEqual({
			...NO_VOICES,
			made: [rec("supertonic-3", "M1"), rec("fake", "x")],
		});
	});
});

describe("a record runs again with model and voice together", () => {
	test("a preset is the model and the voice name", () => {
		expect(recordOptions(rec("supertonic-3", "M2"))).toEqual({
			model: "supertonic-3",
			voice: "M2",
		});
	});

	test("a clone or a designed voice sends its mode and its instruction", () => {
		expect(
			recordOptions({
				model: "qwen3-tts-base-1.7b",
				voice: { mode: "clone", name: "aiden" },
			}),
		).toEqual({
			model: "qwen3-tts-base-1.7b",
			voice: "aiden",
			voiceMode: "clone",
		});
		expect(
			recordOptions({
				model: "qwen3-tts-base-1.7b",
				voice: { mode: "design", instruct: "낮고 느린 목소리" },
			}),
		).toEqual({
			model: "qwen3-tts-base-1.7b",
			voiceMode: "design",
			instruct: "낮고 느린 목소리",
		});
	});

	test("the narration job gets the mode and the instruction too", () => {
		const doc = narrated({ model: "m", voice: json({ mode: "preset" }) });
		const params = synthesizeParams(doc, frame, style, {
			model: "qwen3-tts-base-1.7b",
			voice: "aiden",
			voiceMode: "clone",
		});
		expect(params.model).toBe("qwen3-tts-base-1.7b");
		expect(params.voice).toBe("aiden");
		expect(params.voice_mode).toBe("clone");
		expect(params.segment_id).toBe("seg_voice");
	});
});

describe("시험 듣기 sends one line with the run's own style and speed", () => {
	test("the line is the first one without a speaker, else the first", () => {
		const doc = narrated({ model: "m", voice: json({ mode: "preset" }) });
		expect(sampleLine(doc)?.id).toBe("l2");
		const onlySpeakers = apply(doc, {
			type: "script.set",
			params: { lines: [{ id: "a", text: "하나", speaker: "clawd" }] },
		});
		expect(sampleLine(onlySpeakers)?.id).toBe("a");
		expect(
			sampleLine(
				apply(doc, {
					type: "script.set",
					params: { lines: [{ id: "a", text: "  " }] },
				}),
			),
		).toBeUndefined();
	});

	test("the params are the run's style, language and speed, one line id, the voice, and the paid confirmation only when given", () => {
		const doc = narrated({ model: "m", voice: json({ mode: "preset" }) });
		const line = sampleLine(doc);
		if (!line) throw new Error("no line");
		const run = synthesizeParams(doc, frame, style, {
			model: "supertonic-3",
			voice: "M2",
		});
		const sample = sampleParams(
			doc,
			style,
			line,
			{ model: "supertonic-3", voice: "M2" },
			false,
		);
		// what the clip cache is keyed by is the same in both
		for (const key of ["style", "language", "rate", "model", "voice"])
			expect(sample[key]).toEqual(run[key]);
		expect(sample.line_ids).toEqual(["l2"]);
		expect(sample).not.toHaveProperty("confirm_paid");
		expect(sample).not.toHaveProperty("segment_id");
		expect(
			sampleParams(
				doc,
				style,
				line,
				{ model: "typecast-ssfm-v31", voice: "tc_1" },
				true,
			).confirm_paid,
		).toBe(true);
	});
});

test("a language version is read and planned in its own language, not in the style's (#682)", () => {
	const korean = narrated({ model: "m", voice: json({ mode: "preset" }) });
	const english: VideoDocument = { ...korean, language: "en" };
	const line = sampleLine(english);
	if (!line) throw new Error("no line");
	for (const [doc, language] of [
		[korean, "ko"],
		[english, "en"],
	] as const) {
		expect(synthesizeParams(doc, frame, style, {}).language).toBe(language);
		expect(sampleParams(doc, style, line, {}, false).language).toBe(language);
		// before a narration the segments lie at the times that language is read in
		const planned = scriptCommands(
			{ ...doc, tracks: [], script: { ...doc.script, lines: [] } },
			"One line",
			style,
		).find((c) => c.type === "script.estimate");
		expect(planned?.params).toEqual({
			language,
			rate: styleVoice(style, language).rate,
		});
	}
});

describe("목소리 프리셋 in the run params (#1675)", () => {
	const models = ModelCatalog.shipped().list().map(modelSummary);

	test("the run and the sample send the preset id and no rate: the daemon takes the speed of the preset, the style or the model", () => {
		const doc = narrated({ model: "m", voice: json({ mode: "preset" }) });
		const line = sampleLine(doc);
		if (!line) throw new Error("no line");
		const o = { preset: "my.slow", model: "supertonic-3", voice: "F1" };
		const run = synthesizeParams(doc, frame, style, o);
		const sample = sampleParams(doc, style, line, o, false);
		for (const params of [run, sample]) {
			expect(params.preset).toBe("my.slow");
			expect(params.model).toBe("supertonic-3");
			expect(params).not.toHaveProperty("rate");
		}
		// nothing picked: no preset key either
		expect(synthesizeParams(doc, frame, style, {})).not.toHaveProperty(
			"preset",
		);
	});

	test("the settings' options carry the picked preset beside the model and voice", () => {
		expect(
			voiceOptions(models, "ko", {
				model: "supertonic-3",
				voice: "M1",
				alignModel: "",
				preset: "ko-supertonic-m1",
			}),
		).toEqual({
			preset: "ko-supertonic-m1",
			model: "supertonic-3",
			voice: "M1",
		});
	});

	test("a voice nobody picked is not named, so the daemon's rule gives one; a picked model names its voice too (#2290)", () => {
		expect(
			voiceOptions(models, "ko", {
				model: "",
				voice: "",
				alignModel: "whisper",
			}),
		).toEqual({ alignModel: "whisper" });
		// left out, the style's own voice would read with that model while the screen says the model's default
		expect(
			voiceOptions(models, "ko", {
				model: "supertonic-3",
				voice: "",
				alignModel: "",
			}),
		).toEqual({ model: "supertonic-3", voice: "M1" });
		expect(
			voiceSummary(models, "ko", {
				model: "supertonic-3",
				voice: "",
				alignModel: "",
			}),
		).toBe("Supertonic 3, M1");
	});

	test("시험 듣기 of the rule's voice reads at the rule's speed", () => {
		const doc = narrated({ model: "m", voice: json({ mode: "preset" }) });
		const line = sampleLine(doc);
		if (!line) throw new Error("no line");
		expect(
			sampleParams(
				doc,
				style,
				line,
				{
					preset: "my.voice",
					model: "qwen3-tts-base-1.7b",
					voice: "mine",
					voiceMode: "clone",
					rate: 6.4,
				},
				false,
			),
		).toMatchObject({
			preset: "my.voice",
			model: "qwen3-tts-base-1.7b",
			voice: "mine",
			voice_mode: "clone",
			rate: 6.4,
		});
	});
});

describe("a voice picked for this video is found again from its record", () => {
	const models = ModelCatalog.shipped().list().map(modelSummary);
	const listed = (state?: "key_missing" | "unsupported") =>
		models.map((m) =>
			state && m.id === "typecast-ssfm-v31" ? { ...m, state } : m,
		);
	const mine = {
		id: "my.voice",
		label: "내 목소리",
		language: "ko",
		model: "qwen3-tts-base-1.7b",
		voice: "mine",
		voice_mode: "clone" as const,
		rate: 7.6,
	};
	const designed = {
		...mine,
		id: "my.low",
		label: "낮은 목소리",
		voice: undefined,
		voice_mode: "design" as const,
		instruct: "낮은 목소리",
	};
	const presets: VoicePresets = { mine: [mine, designed], shared: [] };
	const find = (r: VoiceRecord, rate?: number, list = models, lang = "ko") =>
		choiceOfRecord(list, presets, lang, r, rate);
	const clone = (name: string): VoiceRecord => ({
		model: "qwen3-tts-base-1.7b",
		voice: { mode: "clone", name },
	});

	test("a preset voice of an offered model names that model, even the default one", () => {
		expect(find(rec("supertonic-3", "M2"))).toEqual({
			model: "supertonic-3",
			voice: "M2",
			alignModel: "",
		});
		expect(find(rec("typecast-ssfm-v31", "tc_1"))).toEqual({
			model: "typecast-ssfm-v31",
			voice: "tc_1",
			alignModel: "",
		});
	});

	test("the voice preset it was read with, by its voice and its speed (#2290)", () => {
		expect(find(clone("mine"), 7.6)).toEqual({
			model: "qwen3-tts-base-1.7b",
			voice: "mine",
			alignModel: "",
			preset: "my.voice",
		});
		// another speed is not that preset: the preset would read the next narration at its own
		expect(find(clone("mine"), 9)).toEqual({
			model: "qwen3-tts-base-1.7b",
			voice: "mine",
			alignModel: "",
		});
		expect(
			find(
				{
					model: "qwen3-tts-base-1.7b",
					voice: { mode: "design", instruct: "낮은 목소리" },
				},
				7.6,
			)?.preset,
		).toBe("my.low");
	});

	test("a registered voice of a model that speaks with those needs no preset", () => {
		expect(find(clone("other"), 7.6)).toEqual({
			model: "qwen3-tts-base-1.7b",
			voice: "other",
			alignModel: "",
		});
	});

	test("a voice the lists cannot show is not found", () => {
		// a designed voice no preset holds, a model that is gone, one without its key or not supported
		expect(
			find({
				model: "qwen3-tts-base-1.7b",
				voice: { mode: "design", instruct: "높은 목소리" },
			}),
		).toBeUndefined();
		expect(find(rec("no-such-model", "x"))).toBeUndefined();
		for (const state of ["key_missing", "unsupported"] as const)
			expect(
				find(rec("typecast-ssfm-v31", "tc_1"), undefined, listed(state)),
			).toBeUndefined();
		// a model that does not speak the language
		expect(
			find(rec("supertonic-3", "M1"), undefined, models, "en"),
		).toBeUndefined();
	});

	test("the model a choice names, else the language's default", () => {
		expect(
			chosenModel(models, "ko", { model: "", voice: "", alignModel: "" })?.id,
		).toBe("supertonic-3");
		expect(
			chosenModel(models, "ko", {
				model: "typecast-ssfm-v31",
				voice: "",
				alignModel: "",
			})?.id,
		).toBe("typecast-ssfm-v31");
	});

	test("a voice shows as its model and name; a clone or a designed one says so", () => {
		expect(recordLabel(models, rec("supertonic-3", "M1"))).toBe(
			"Supertonic 3, M1",
		);
		expect(recordLabel(null, rec("supertonic-3", "M1"))).toBe(
			"supertonic-3, M1",
		);
		expect(
			recordLabel(models, {
				model: "qwen3-tts-base-1.7b",
				voice: { mode: "clone", name: "aiden" },
			}),
		).toBe("Qwen3-TTS 내 목소리, aiden (복제)");
		expect(
			recordLabel(models, {
				model: "qwen3-tts-base-1.7b",
				voice: { mode: "design", instruct: "낮은 목소리" },
			}),
		).toBe("Qwen3-TTS 내 목소리, 설계한 목소리");
	});
});

describe("a model in the voice settings list", () => {
	const typecast = {
		...modelSummary(
			ModelCatalog.shipped()
				.list()
				.find((m) => m.id === "typecast-ssfm-v31") as never,
		),
		runs: "api" as const,
		key_name: "TYPECAST_API_KEY",
	};

	test("a model without its key says 키 없음 and never names the key (#1735)", () => {
		expect(modelLabel({ ...typecast, state: "key_missing" })).toBe(
			"Typecast SSFM 3.1 [API, 유료] - 키 없음",
		);
		expect(modelLabel({ ...typecast, state: "configured" })).toBe(
			"Typecast SSFM 3.1 [API, 유료]",
		);
		expect(modelLabel({ ...typecast, state: "unsupported" })).toBe(
			"Typecast SSFM 3.1 (지원 안 함)",
		);
	});
});
