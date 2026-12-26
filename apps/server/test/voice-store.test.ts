import { describe, expect, test } from "bun:test";
import {
	MAX_VOICE_DURATION_US,
	MIN_VOICE_DURATION_US,
	normalizeVoiceArgs,
	VOICE_NAME,
	voiceStoreRoot,
} from "../src/speech/voice-store.ts";

describe("local clone voice store", () => {
	test("accepts safe names and rejects path-like names", () => {
		expect(VOICE_NAME.test("aiden")).toBe(true);
		expect(VOICE_NAME.test("my.voice-2")).toBe(true);
		expect(VOICE_NAME.test("../outside")).toBe(false);
		expect(VOICE_NAME.test(".hidden")).toBe(false);
	});

	test("uses the configured store and normalizes to a private mono wav", () => {
		expect(voiceStoreRoot({ TTS_VOICE_DIR: "/tmp/voice-store" })).toBe(
			"/tmp/voice-store",
		);
		const args = normalizeVoiceArgs("/tmp/source.webm", "/tmp/ref.wav");
		expect(args).toContain("24000");
		expect(args).toContain("-ac");
		expect(args).toContain("1");
		expect(MIN_VOICE_DURATION_US).toBe(3_000_000);
		expect(MAX_VOICE_DURATION_US).toBe(30_000_000);
	});
});
