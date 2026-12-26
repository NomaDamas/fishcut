// The voice and the speed of a narration (#1675), as `speech.synthesize` and `speech.sample` ask for them
// (narratorRequest): the job's own fields, a named 목소리 프리셋 (shared or mine), the style's pick, and for a model
// nobody picked a rate for, its shared preset and then the language's planning estimate. Nothing is spoken here: the
// request is resolved against the real model catalog and provider list.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "@fishcut/core/kernel";
import {
	estimateRate,
	loadProviders,
	SHARED_VOICE_PRESETS,
} from "@fishcut/core/providers";
import type { ApiError } from "../src/errors.ts";
import type { Project } from "../src/project.ts";
import { narratorRequest } from "../src/speech/speech-request.ts";
import { VoicePresetStore } from "../src/speech/voice-presets.ts";

let root: string;
let presets: VoicePresetStore;
const previous = process.env.TTS_VOICE_DIR;
const set = loadProviders({});

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "fc-voice-rate."));
	presets = new VoicePresetStore(root);
	// no clone voice is registered here, whatever this machine has: a style's `if_registered` stays unused
	process.env.TTS_VOICE_DIR = join(root, "no-voices");
	presets.save({
		id: "my.slow-f1",
		label: "느린 F1",
		language: "ko",
		model: "supertonic-3",
		voice: "F1",
		rate: 7,
	});
	presets.save({
		id: "my.qwen-sohee",
		label: "Qwen sohee",
		language: "ko",
		model: "qwen3-tts-customvoice-1.7b",
		voice: "sohee",
		rate: 8.1,
		instruct: "calm and warm",
	});
});
afterAll(() => {
	if (previous === undefined) delete process.env.TTS_VOICE_DIR;
	else process.env.TTS_VOICE_DIR = previous;
	rmSync(root, { recursive: true, force: true });
});

/** What the job resolves for a document in `language` (the project only matters through its language). */
function ask(params: { [key: string]: Json }, language: string | null = "ko") {
	const project = {
		doc: { ...(language ? { language } : {}) },
	} as unknown as Project;
	const r = narratorRequest(set, project, params, presets);
	return {
		lang: r.lang,
		model: r.narrator.model.id,
		voice: r.narrator.voice,
		rate: r.rate,
		fx: r.fromStyle?.fx,
	};
}
const fails = (params: { [key: string]: Json }, language = "ko") => {
	try {
		ask(params, language);
	} catch (e) {
		return {
			status: (e as ApiError).status,
			code: (e as ApiError).body.code,
			message: (e as ApiError).body.message,
		};
	}
	throw new Error("expected the request to be refused");
};

describe("a style alone", () => {
	test("dev-demo speaks Supertonic M1 at 8.5 in Korean and ryan at 5.5 with the approved instruction in English", () => {
		expect(ask({ style: "dev-demo" })).toMatchObject({
			model: "supertonic-3",
			voice: { mode: "preset", name: "M1" },
			rate: 8.5,
		});
		const en = ask({ style: "dev-demo" }, "en");
		expect(en).toMatchObject({
			model: "qwen3-tts-customvoice-1.7b",
			voice: { name: "ryan" },
			rate: 5.5,
		});
		expect(en.voice.instruct).toContain("professional educational narrator");
	});

	test("hey-claude's dialogue rate is the style's own, not the preset's", () => {
		expect(ask({ style: "hey-claude" }, "ko").rate).toBe(5.4);
	});

	test("the same model with another voice keeps the style's rate", () => {
		expect(ask({ style: "hey-claude", voice: "M2" }, "ko")).toMatchObject({
			model: "supertonic-3",
			voice: { name: "M2" },
			rate: 5.4,
		});
		expect(ask({ style: "hey-claude", model: "supertonic-3" }, "ko").rate).toBe(
			5.4,
		);
	});
});

describe("a model changed by params does not borrow the style's rate", () => {
	test("hey-claude (Supertonic, 5.4) with Qwen in Korean has no shared preset: the language estimate", () => {
		const r = ask({
			style: "hey-claude",
			model: "qwen3-tts-customvoice-1.7b",
		});
		expect(r).toMatchObject({
			model: "qwen3-tts-customvoice-1.7b",
			voice: { name: "sohee" },
			rate: estimateRate("ko"),
		});
		// and the style's voice and instruction did not come along either
		expect(r.voice.instruct).toBeUndefined();
	});

	test("no style, no preset: the model's shared preset rate", () => {
		expect(ask({})).toMatchObject({ model: "supertonic-3", rate: 8.5 });
		expect(ask({ model: "supertonic-3" }).rate).toBe(8.5);
		expect(ask({}, "en")).toMatchObject({
			model: "qwen3-tts-customvoice-1.7b",
			rate: 5.5,
		});
		expect(
			ask(
				{ model: "qwen3-tts-base-1.7b", voice: "x", voice_mode: "clone" },
				"en",
			).rate,
		).toBe(estimateRate("en"));
	});

	test("the job's own rate beats everything", () => {
		expect(ask({ style: "dev-demo", rate: 9 }).rate).toBe(9);
		expect(ask({ model: "qwen3-tts-customvoice-1.7b", rate: 6.5 }).rate).toBe(
			6.5,
		);
		expect(ask({ preset: "ko-supertonic-m1", rate: 6 }).rate).toBe(6);
		expect(fails({ rate: 0 }).code).toBe("bad_params");
		expect(fails({ rate: 31 }).code).toBe("bad_params");
	});
});

describe("a named preset", () => {
	test("a shared preset gives the model, voice, instruction and rate", () => {
		expect(ask({ preset: "ko-supertonic-m1" })).toMatchObject({
			lang: "ko",
			model: "supertonic-3",
			voice: { name: "M1" },
			rate: 8.5,
		});
		const en = ask({ preset: "en-ryan-narrator" }, "en");
		expect(en).toMatchObject({
			model: "qwen3-tts-customvoice-1.7b",
			rate: 5.5,
		});
		expect(en.voice.instruct).toBe(
			SHARED_VOICE_PRESETS.find((p) => p.id === "en-ryan-narrator")?.instruct,
		);
	});

	test("one of mine works the same way, with its own rate and instruction", () => {
		expect(ask({ preset: "my.slow-f1" })).toMatchObject({
			model: "supertonic-3",
			voice: { name: "F1" },
			rate: 7,
		});
		expect(ask({ preset: "my.qwen-sohee" })).toMatchObject({
			model: "qwen3-tts-customvoice-1.7b",
			voice: { name: "sohee", instruct: "calm and warm" },
			rate: 8.1,
		});
	});

	test("the params replace the preset's fields one by one; another voice drops the preset's instruction", () => {
		expect(ask({ preset: "my.slow-f1", voice: "M3" })).toMatchObject({
			voice: { name: "M3" },
			rate: 7,
		});
		const other = ask({ preset: "my.qwen-sohee", voice: "vivian" });
		expect(other.voice.name).toBe("vivian");
		expect(other.voice.instruct).toBeUndefined();
		expect(other.rate).toBe(8.1);
		expect(
			ask({ preset: "my.qwen-sohee", instruct: "bright" }).voice.instruct,
		).toBe("bright");
	});

	test("it replaces the style's pick but the style's effects stay", () => {
		const r = ask({ style: "what-if", preset: "my.slow-f1" });
		expect(r).toMatchObject({
			model: "supertonic-3",
			voice: { name: "F1" },
			rate: 7,
		});
		expect(r.fx).toEqual({ preset: "megaphone+room" });
	});

	test("the language comes from the document, else from the preset", () => {
		expect(ask({ preset: "en-ryan-narrator" }, null).lang).toBe("en");
		const wrong = fails({ preset: "en-ryan-narrator" }, "ko");
		expect(wrong.code).toBe("bad_params");
		expect(wrong.message).toContain("en preset");
		expect(ask({ preset: "en-ryan-narrator", language: "en" }, "ko").lang).toBe(
			"en",
		);
	});

	test("an unknown preset lists the ids; a model that is not the preset's is refused", () => {
		const unknown = fails({ preset: "my.nope" });
		expect(unknown.code).toBe("bad_params");
		expect(unknown.message).toContain("ko-supertonic-m1");
		expect(unknown.message).toContain("my.slow-f1");
		const mixed = fails({
			preset: "ko-supertonic-m1",
			model: "qwen3-tts-customvoice-1.7b",
		});
		expect(mixed.code).toBe("bad_params");
		expect(mixed.message).toContain("supertonic-3");
		// naming the preset's own model is fine
		expect(
			ask({ preset: "ko-supertonic-m1", model: "supertonic-3" }).rate,
		).toBe(8.5);
	});
});
