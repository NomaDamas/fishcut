import { afterEach, expect, test } from "bun:test";
import { useListen } from "../src/widgets/library-sounds/ui/SoundRow.tsx";
import { runHook } from "./run-hook.ts";

type Handler = (() => void) | null;

class FakeAudio {
	static instances: FakeAudio[] = [];
	readonly url: string;
	onended: Handler = null;
	onplaying: Handler = null;
	onwaiting: Handler = null;
	onstalled: Handler = null;
	onerror: Handler = null;

	constructor(url: string) {
		this.url = url;
		FakeAudio.instances.push(this);
	}

	play(): Promise<void> {
		return new Promise(() => {});
	}

	pause(): void {}

	emit(name: "ended" | "playing" | "waiting" | "stalled" | "error"): void {
		this[`on${name}`]?.();
	}
}

const realAudio = globalThis.Audio;

afterEach(() => {
	globalThis.Audio = realAudio;
	FakeAudio.instances = [];
});

test("sound preview shows loading until playback starts and while buffering", async () => {
	globalThis.Audio = FakeAudio as unknown as typeof Audio;
	const errors: (string | null)[] = [];
	const hook = runHook(() => useListen((error) => errors.push(error)));

	hook.now().listen("sound-1", "/preview/sound-1");
	await Bun.sleep(0);
	const audio = FakeAudio.instances[0];
	expect(audio?.url).toBe("/preview/sound-1");
	expect(hook.now()).toMatchObject({ playing: "sound-1", loading: "sound-1" });

	audio?.emit("playing");
	await Bun.sleep(0);
	expect(hook.now()).toMatchObject({ playing: "sound-1", loading: null });

	audio?.emit("waiting");
	await Bun.sleep(0);
	expect(hook.now()).toMatchObject({ playing: "sound-1", loading: "sound-1" });

	hook.now().listen("sound-1", "/preview/sound-1");
	await Bun.sleep(0);
	expect(hook.now()).toMatchObject({ playing: null, loading: null });
	expect(errors.filter((error) => error !== null)).toEqual([]);
	hook.end();
});
