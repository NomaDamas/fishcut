// A style's `voice.if_registered` (letterbox `voice_if_registered`, #1040) picks a clone voice only when this
// machine has it: a folder <store>/<name>/ with ref.wav and ref.txt, the store of the clone provider (tts.py).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	findStyle,
	preferRegistered,
	styleVoice,
} from "@fishcut/core/templates";
import { cloneVoiceRegistered } from "../src/speech/speech-request.ts";

const store = mkdtempSync(join("/tmp", "fc-voices."));
afterAll(() => rmSync(store, { recursive: true, force: true }));

describe("clone voice registration (#1040)", () => {
	test("registered only with ref.wav and ref.txt; bad names never", () => {
		expect(cloneVoiceRegistered("aiden", store)).toBe(false);
		mkdirSync(join(store, "aiden"));
		writeFileSync(join(store, "aiden/ref.wav"), "");
		expect(cloneVoiceRegistered("aiden", store)).toBe(false);
		writeFileSync(join(store, "aiden/ref.txt"), "안녕하세요");
		expect(cloneVoiceRegistered("aiden", store)).toBe(true);
		expect(cloneVoiceRegistered("../aiden", store)).toBe(false);
		expect(cloneVoiceRegistered("", store)).toBe(false);
	});

	test("a letterbox style narrates with the clone when registered, else Supertonic M1", () => {
		const style = findStyle("twist-tale");
		if (!style) throw new Error("twist-tale missing");
		const v = styleVoice(style, "ko");
		expect(
			preferRegistered(v, (n) => cloneVoiceRegistered(n, store)),
		).toMatchObject({ model: "qwen3-tts-base-1.7b", voice: "aiden" });
		const empty = mkdtempSync(join("/tmp", "fc-voices-empty."));
		try {
			expect(
				preferRegistered(v, (n) => cloneVoiceRegistered(n, empty)),
			).toMatchObject({ model: "supertonic-3", voice: "M1", rate: 8.5 });
		} finally {
			rmSync(empty, { recursive: true, force: true });
		}
	});
});
