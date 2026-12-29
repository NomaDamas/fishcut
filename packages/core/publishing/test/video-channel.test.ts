// 올릴 채널 and a channel's 기본 목소리 (glossary, #2290) in the publishing state: what is picked for a video, what a screen
// shows first, and what a channel keeps. Every channel here is made up; nothing calls a service.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applyDefaultsPatch,
	type Channel,
	MemoryVault,
	Publisher,
	PublishingStore,
} from "../index.ts";

const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const channel = (id: string, name: string): Channel => ({
	id,
	platform: "youtube",
	name,
	createdAt: "2026-12-01T00:00:00Z",
});
const KO = channel("ch_ko", "두부랩 한국");
const EN = channel("ch_en", "Dubu Lab");

function storeWith(...channels: Channel[]): PublishingStore {
	const dir = mkdtempSync(join(tmpdir(), "fishcut-video-channel-"));
	dirs.push(dir);
	const store = new PublishingStore(dir);
	for (const c of channels) store.saveChannel(c);
	return store;
}

describe("the channel a video goes to", () => {
	test("nothing is picked and nothing is suggested until a channel was picked once", () => {
		const store = storeWith(KO, EN);
		expect(store.videoChannel("/videos/a")).toEqual({ picked: false });
		expect(store.suggestedChannel("en")).toBeUndefined();
		store.pickVideoChannel("/videos/a", EN.id, "en");
		expect(store.videoChannel("/videos/a")).toEqual({
			picked: true,
			channel: EN,
		});
		// the next video starts from it, and it is not that video's channel yet
		expect(store.videoChannel("/videos/b")).toEqual({ picked: false });
		expect(store.suggestedChannel("en")).toEqual(EN);
	});

	test("what is suggested is the channel picked last for a video in the same language (#2944)", () => {
		const third = channel("ch_3", "dubulab");
		const store = storeWith(KO, EN, third);
		const suggested = () =>
			["ko", "en", undefined].map((l) => store.suggestedChannel(l)?.id);
		store.pickVideoChannel("/videos/ko", KO.id, "ko");
		// a first video in another language, or in one that nothing says, is not shown the Korean one
		expect(suggested()).toEqual([KO.id, undefined, undefined]);
		store.pickVideoChannel("/videos/en", EN.id, "en");
		store.pickVideoChannel("/videos/plain", third.id, undefined);
		expect(suggested()).toEqual([KO.id, EN.id, third.id]);
		store.pickVideoChannel("/videos/ko-2", third.id, "ko");
		expect(suggested()).toEqual([third.id, EN.id, third.id]);
	});

	test("the only channel is suggested before anything was picked", () => {
		for (const language of ["ko", undefined]) {
			expect(storeWith(KO).suggestedChannel(language)).toEqual(KO);
			expect(storeWith().suggestedChannel(language)).toBeUndefined();
		}
	});

	test("a video said to go to none stays so, and the channel picked last stays the one before it", () => {
		const store = storeWith(KO, EN);
		store.pickVideoChannel("/videos/a", KO.id, "ko");
		store.pickVideoChannel("/videos/b", undefined, "ko");
		expect(store.videoChannel("/videos/b")).toEqual({ picked: true });
		expect(store.suggestedChannel("ko")).toEqual(KO);
	});

	test("a channel that is gone is neither picked nor suggested", () => {
		const third = channel("ch_3", "dubulab");
		const store = storeWith(KO, EN, third);
		store.pickVideoChannel("/videos/b", KO.id, "ko");
		store.pickVideoChannel("/videos/a", EN.id, "en");
		store.pickVideoChannel("/videos/plain", EN.id, undefined);
		store.removeChannel(EN.id);
		const state = store.state();
		expect(state).not.toHaveProperty("lastChannel");
		expect(state.lastChannelByLanguage).toEqual({ ko: KO.id });
		expect(store.videoChannel("/videos/a")).toEqual({ picked: false });
		expect(store.suggestedChannel("en")).toBeUndefined();
		expect(store.suggestedChannel(undefined)).toBeUndefined();
		expect(store.videoChannel("/videos/b").channel).toEqual(KO);
		// the one that is left is the only one
		store.removeChannel(third.id);
		expect(store.suggestedChannel("en")).toEqual(KO);
		// a folder an older editor left with a channel nobody has any more
		store.update((s) => ({
			...s,
			selections: { ...s.selections, "/videos/old": "gone" },
		}));
		expect(store.videoChannel("/videos/old").picked).toBe(false);
	});

	test("removing another channel keeps the one picked last", () => {
		const third = channel("ch_3", "dubulab");
		const store = storeWith(KO, EN, third);
		store.pickVideoChannel("/videos/a", EN.id, "en");
		store.pickVideoChannel("/videos/plain", EN.id, undefined);
		store.removeChannel(third.id);
		expect(store.suggestedChannel("en")).toEqual(EN);
		expect(store.suggestedChannel(undefined)).toEqual(EN);
	});

	test("the one channel an editor before #2944 kept is shown for a video whose language nothing says", () => {
		const store = storeWith(KO, EN);
		store.update((s) => ({ ...s, lastChannel: EN.id }));
		expect(store.suggestedChannel(undefined)).toEqual(EN);
		expect(store.suggestedChannel("ko")).toBeUndefined();
	});

	test("a 새 판 goes where its original goes", () => {
		const store = storeWith(KO, EN);
		store.pickVideoChannel("/videos/a", KO.id, "ko");
		store.pickVideoChannel("/videos/b", EN.id, "ko");
		store.recordEdition("/videos/a", "/videos/a-2");
		expect(store.videoChannel("/videos/a-2").channel).toEqual(KO);
		// copying a video picks nothing
		expect(store.suggestedChannel("ko")).toEqual(EN);
	});
});

describe("a channel's default voice", () => {
	const IDS = ["ko-shared", "my.narrator"];

	test("is one of this computer's voice presets, kept beside the other settings", () => {
		const saved = applyDefaultsPatch(
			{ description: "Common words" },
			{ voice_preset: "my.narrator" },
			[],
			IDS,
		);
		expect(saved).toEqual({
			description: "Common words",
			voicePreset: "my.narrator",
		});
		expect(applyDefaultsPatch(saved, { tags: ["a"] }, [], IDS)).toMatchObject({
			voicePreset: "my.narrator",
		});
		for (const clear of [null, ""])
			expect(
				applyDefaultsPatch(saved, { voice_preset: clear }, [], IDS),
			).toEqual({ description: "Common words" });
	});

	test("a preset this computer does not have is refused, and the refusal names the ones it has", () => {
		for (const wrong of ["my.other", 3, {}])
			expect(() =>
				applyDefaultsPatch(undefined, { voice_preset: wrong }, [], IDS),
			).toThrow(/ko-shared, my\.narrator/);
		expect(() =>
			applyDefaultsPatch(undefined, { voice_preset: "my.narrator" }, []),
		).toThrow();
	});

	test("Publisher.setChannelDefaults writes it to the channel", () => {
		const dir = mkdtempSync(join(tmpdir(), "fishcut-channel-voice-"));
		dirs.push(dir);
		const publisher = new Publisher({
			dir,
			vault: new MemoryVault(),
			fetch: (() => {
				throw new Error("no network in this test");
			}) as unknown as typeof fetch,
		});
		publisher.store.saveChannel(KO);
		publisher.setChannelDefaults(KO.name, { voice_preset: "my.narrator" }, IDS);
		const file = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
		expect(file.channels[0].defaults).toEqual({ voicePreset: "my.narrator" });
	});
});
