// 채널의 기본 목소리 (#2290): the rule that picks a narration's voice, as `narratorRequest` decides it against the real
// model catalog. Through a real daemon: channel-voice.native.test.ts. Channels and voices are made up.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import { loadProviders } from "@fishcut/core/providers";
import type { Channel } from "@fishcut/core/publishing";
import type { ApiError } from "../src/errors.ts";
import type { Project } from "../src/project.ts";
import { narratorRequest } from "../src/speech/speech-request.ts";
import { VoicePresetStore } from "../src/speech/voice-presets.ts";

type Params = { [key: string]: Json };
const channel = (id: string, name: string, voicePreset?: string): Channel => ({
	id,
	platform: "youtube",
	name,
	createdAt: "2026-12-01T00:00:00Z",
	...(voicePreset ? { defaults: { voicePreset } } : {}),
});

describe("which voice reads", () => {
	let root: string;
	let presets: VoicePresetStore;
	const set = loadProviders({});
	const previous = process.env.TTS_VOICE_DIR;
	const KO = channel("ch_ko", "두부랩 한국", "my.slow-f1");

	beforeAll(() => {
		root = mkdtempSync(join(tmpdir(), "fc-voice-rule."));
		// a clone voice is registered on this computer: it reads only where a preset names it
		process.env.TTS_VOICE_DIR = join(root, "voices");
		mkdirSync(join(root, "voices/aiden"), { recursive: true });
		for (const file of ["ref.wav", "ref.txt"])
			writeFileSync(join(root, "voices/aiden", file), "fixture");
		presets = new VoicePresetStore(root);
		presets.save({
			id: "my.slow-f1",
			label: "느린 F1",
			language: "ko",
			model: "supertonic-3",
			voice: "F1",
			rate: 7,
		});
		presets.save({
			id: "my.sohee",
			label: "sohee",
			language: "ko",
			model: "qwen3-tts-customvoice-1.7b",
			voice: "sohee",
			rate: 8.1,
		});
		presets.save({
			id: "my.own",
			label: "내 목소리",
			language: "ko",
			model: "qwen3-tts-base-1.7b",
			voice: "aiden",
			voice_mode: "clone",
			rate: 7.6,
		});
	});
	afterAll(() => {
		if (previous === undefined) delete process.env.TTS_VOICE_DIR;
		else process.env.TTS_VOICE_DIR = previous;
		rmSync(root, { recursive: true, force: true });
	});

	const ask = (
		params: Params,
		of: Channel | undefined,
		language: string | undefined = "ko",
	) => {
		const project = {
			doc: language ? { language } : {},
		} as unknown as Project;
		const r = narratorRequest(set, project, params, presets, of);
		return {
			from: r.from,
			unused: r.unused,
			preset: r.preset?.id,
			model: r.narrator.model.id,
			voice: r.narrator.voice.name,
			rate: r.rate,
			fx: r.fromStyle?.fx,
			speakers: r.fromStyle?.speakers,
		};
	};

	test("the channel's voice comes before the style's, with its own speed; the style's effects stay", () => {
		expect(ask({ style: "what-if" }, KO)).toEqual({
			from: "channel",
			unused: undefined,
			preset: "my.slow-f1",
			model: "supertonic-3",
			voice: "F1",
			rate: 7,
			fx: { preset: "megaphone+room" },
			speakers: {},
		});
		// a speed of the job's own does not name another voice
		expect(ask({ style: "dev-demo", rate: 9 }, KO)).toMatchObject({
			from: "channel",
			voice: "F1",
			rate: 9,
		});
	});

	test("a clone voice registered on this computer reads for a channel that has it, never by itself", () => {
		const own = channel("ch_own", "두부랩 한국", "my.own");
		for (const style of ["fact-narration", "post-story", "twist-tale"]) {
			expect(ask({ style }, undefined), style).toMatchObject({
				from: "style",
				model: "supertonic-3",
				voice: "M1",
				rate: 8.5,
			});
			expect(ask({ style }, own), style).toMatchObject({
				from: "channel",
				preset: "my.own",
				model: "qwen3-tts-base-1.7b",
				voice: "aiden",
				rate: 7.6,
			});
		}
	});

	test("a voice named for the video wins, and is read as it was without a channel", () => {
		const named: Params[] = [
			{ style: "dev-demo", voice: "M3" },
			{ style: "dev-demo", preset: "my.sohee" },
			{ style: "dev-demo", model: "qwen3-tts-customvoice-1.7b" },
		];
		for (const params of named) {
			const { from, unused, ...read } = ask(params, KO);
			expect(from).toBe("video");
			expect(unused).toBe("named");
			const alone = ask(params, undefined);
			expect(alone).toMatchObject({ from: "video", ...read });
			expect(alone.unused).toBeUndefined();
		}
	});

	test("a model that reads anyway names no other voice", () => {
		expect(ask({ style: "dev-demo", model: "supertonic-3" }, KO)).toMatchObject(
			{ from: "channel", voice: "F1", rate: 7 },
		);
		expect(
			ask({ style: "dev-demo", model: "supertonic-3" }, undefined).from,
		).toBe("style");
		expect(ask({ model: "supertonic-3" }, undefined).from).toBe("model");
	});

	test("a style's speakers keep their voices and their speed; the channel's voice reads the other lines", () => {
		const alone = ask({ style: "hey-claude" }, undefined);
		expect(alone).toMatchObject({ from: "style", voice: "M1", rate: 5.4 });
		expect(Object.keys(alone.speakers ?? {})).not.toBeEmpty();
		expect(ask({ style: "hey-claude" }, KO)).toEqual({
			...alone,
			from: "channel",
			preset: "my.slow-f1",
			model: "supertonic-3",
			voice: "F1",
		});
	});

	test("another language and a channel without a voice leave the style's voice", () => {
		expect(ask({ style: "dev-demo" }, KO, "en")).toMatchObject({
			from: "style",
			unused: "language",
			voice: "ryan",
		});
		expect(
			ask({ style: "dev-demo" }, channel("ch_x", "dubulab")),
		).toMatchObject({ from: "style", unused: "unset", voice: "M1", rate: 8.5 });
		expect(ask({ style: "dev-demo" }, undefined)).toMatchObject({
			from: "style",
			unused: undefined,
		});
		expect(ask({}, undefined).from).toBe("model");
	});

	test("a voice this computer lost stops the narration and says whose it was; naming one goes on", () => {
		const lost = channel("ch_lost", "Dubu Lab", "my.gone");
		let error: ApiError | undefined;
		try {
			ask({ style: "dev-demo" }, lost);
		} catch (e) {
			error = e as ApiError;
		}
		expect(error?.body.code).toBe("voice_preset_missing");
		expect(error?.body.message).toContain('"Dubu Lab"');
		expect(error?.body.message).toContain('"my.gone"');
		expect(ask({ style: "dev-demo", voice: "M3" }, lost).voice).toBe("M3");
		// a model is a voice of this video's own there, even the one the style reads with
		for (const [model, voice] of [
			["supertonic-3", "M1"],
			["qwen3-tts-customvoice-1.7b", "sohee"],
		] as const)
			expect(ask({ style: "dev-demo", model }, lost)).toMatchObject({
				from: "video",
				unused: "named",
				model,
				voice,
			});
	});
});
