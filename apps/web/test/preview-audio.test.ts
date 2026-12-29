import { afterEach, describe, expect, test } from "bun:test";
import { AudioMixer, mixPlanner, Planner } from "@fishcut/core/planner";
import { audioDocument } from "../../../packages/core/test/fixtures/audio-document.ts";
import { AudioPreview } from "../src/shared/lib/compositor/audio-preview.ts";

const originalContext = globalThis.AudioContext,
	originalFetch = globalThis.fetch;
const contexts: FakeContext[] = [];
class FakeContext {
	state = "running";
	sampleRate = 48000;
	currentTime = 0;
	destination = {};
	starts = 0;
	/** What the samples are connected to, and the volume of the one gain between them and the device. */
	heard: unknown[] = [];
	out = { gain: { value: 1 }, to: undefined as unknown };
	decodes = 0;
	constructor() {
		contexts.push(this);
	}
	resume() {
		return Promise.resolve();
	}
	close() {
		this.state = "closed";
		return Promise.resolve();
	}
	decodeAudioData() {
		this.decodes++;
		return Promise.resolve({
			numberOfChannels: 1,
			sampleRate: 48000,
			getChannelData() {
				return new Float32Array(1024);
			},
		});
	}
	createGain() {
		const { out } = this;
		return Object.assign(out, {
			connect(to: unknown) {
				out.to = to;
			},
		});
	}
	createBuffer() {
		return { copyToChannel() {} };
	}
	createBufferSource() {
		const owner = this;
		return {
			connect(to: unknown) {
				owner.heard.push(to);
			},
			start() {
				owner.starts++;
			},
			stop() {},
			onended: null,
			buffer: null,
		};
	}
}
function install(
	fetcher: (url: string, init?: RequestInit) => Promise<Response>,
) {
	contexts.length = 0;
	globalThis.AudioContext = FakeContext as unknown as typeof AudioContext;
	globalThis.fetch = Object.assign(
		(input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			// the sound of a video is asked for as `?sound=1`: the daemon then never answers with the sound-less
			// picture copy of a ProRes file (#1305)
			if (!url.endsWith("?sound=1"))
				throw new Error(`a sound request must ask for ?sound=1: ${url}`);
			return fetcher(url.slice(0, -"?sound=1".length), init);
		},
		{ preconnect: originalFetch.preconnect },
	);
}
afterEach(() => {
	globalThis.AudioContext = originalContext;
	globalThis.fetch = originalFetch;
});
const voice = (id: string, at_us = 0) => ({ id, at_us, duration_us: 100_000 });
describe("preview audio document scope", () => {
	test("a silent timeline opens and plays without acquiring an audio device", async () => {
		install(async () => {
			throw new Error("unexpected request");
		});
		const doc = audioDocument([{ ...voice("off"), muted: true }]);
		const audio = new AudioPreview((id) => id);
		try {
			audio.setDocument(doc, new Planner(doc));
			await audio.unlock();
			await audio.play(0);
			expect(contexts).toHaveLength(0);
		} finally {
			audio.dispose();
		}
	});
	test("start at the playhead without blocking later clips behind stalled transfers", async () => {
		const gate = Promise.withResolvers<void>();
		const requests: string[] = [];
		install(async (url) => {
			requests.push(url);
			if (url !== "5-pcm") await gate.promise;
			return new Response(new Uint8Array(1));
		});
		const doc = audioDocument(
			[5, 4, 3, 2, 1, 0].map((i) => voice(String(i), i * 100_000)),
		);
		const audio = new AudioPreview((id) => id);
		try {
			audio.setDocument(doc, new Planner(doc), 100_000);
			expect(requests).toEqual([
				"1-pcm",
				"2-pcm",
				"3-pcm",
				"4-pcm",
				"5-pcm",
				"0-pcm",
			]);
			await audio.readyAt(500_000, new AbortController().signal);

			expect(audio.stats.decoded).toBe(1);
			gate.resolve();
			await Bun.sleep(0);
			expect(audio.stats.decoded).toBe(6);
		} finally {
			gate.resolve();
			audio.dispose();
		}
	});

	// V1 #552 (6d6e57c26) and #79 (58ed0dd96): when some sound files are unavailable, the others still play.
	test("playback starts with exactly the available sounds in every subset of a three-track mix", async () => {
		const ids = ["narration", "effect", "music"];
		const doc = audioDocument(ids.map((id) => voice(id)));
		for (let mask = 0; mask < 1 << ids.length; mask++) {
			const present = ids
				.filter((_, i) => (mask & (1 << i)) !== 0)
				.map((id) => `${id}-pcm`);
			install(async (url) =>
				present.includes(url)
					? new Response(new Uint8Array(1))
					: new Response(null, { status: 404 }),
			);
			const preview = new AudioPreview((id) => id);
			try {
				preview.setDocument(doc, new Planner(doc));
				await preview.play(0);
				expect(preview.playing, `available sources mask ${mask}`).toBe(true);
				expect(preview.stats.decoded).toBe(present.length);
				expect(contexts[0]?.decodes).toBe(present.length);
			} finally {
				preview.dispose();
			}
		}
	});

	test("unused media-bin sounds do not fetch or decode, future timeline audio does, muted audio waits for unmute", async () => {
		const requests: string[] = [];
		install(async (url) => {
			requests.push(url);
			return new Response(new Uint8Array(1));
		});
		const all = audioDocument([
			voice("active"),
			voice("future", 1_000_000),
			{ ...voice("muted"), muted: true },
			...Array.from({ length: 50 }, (_, i) => voice(`unused-${i}`)),
		]);
		const doc = { ...all, tracks: all.tracks.slice(0, 3) };
		const audio = new AudioPreview((id) => id);
		try {
			audio.setDocument(doc, new Planner(doc));
			await Bun.sleep(0);
			console.log(
				`PREVIEW_AUDIO_LOADS assets=${doc.assets.length} audible_timeline_assets=2 fetches=${requests.length} decoded=${audio.stats.decoded}`,
			);
			expect(requests).toEqual(["active-pcm", "future-pcm"]);
			expect(audio.stats.decoded).toBe(2);
			const unmuted = {
				...doc,
				tracks: doc.tracks.map((t) => ({ ...t, muted: false })),
			};
			audio.setDocument(unmuted, new Planner(unmuted));
			await Bun.sleep(0);
			expect(requests).toEqual(["active-pcm", "future-pcm", "muted-pcm"]);
			const removed = {
				...unmuted,
				assets: unmuted.assets.filter((m) => m.id === "future-pcm"),
				tracks: unmuted.tracks.filter((t) => t.id === "trk-future"),
			};
			audio.setDocument(removed, new Planner(removed));
			await Bun.sleep(0);
			expect(audio.stats.decoded).toBe(1);
		} finally {
			audio.dispose();
		}
	});
	test("mobile preload none keeps audio transfers out of the paused document setup", async () => {
		const requests: string[] = [];
		install(async (url) => {
			requests.push(url);
			return new Response(new Uint8Array(1));
		});
		const doc = audioDocument([voice("active"), voice("future", 1_000_000)]);
		const audio = new AudioPreview((id) => id);
		try {
			audio.setDocument(doc, new Planner(doc), 0, "none");
			await Bun.sleep(0);
			expect(requests).toEqual([]);
			await audio.unlock();
			await audio.readyAt(0, new AbortController().signal);
			expect(requests).toEqual(["active-pcm"]);
		} finally {
			audio.dispose();
		}
	});
	test("the first audible chunk starts while a later clip is still downloading", async () => {
		const gate = Promise.withResolvers<void>();
		install(async (url) => {
			if (url === "later-pcm") await gate.promise;
			return new Response(new Uint8Array(1));
		});
		const doc = audioDocument([voice("now"), voice("later", 2_000_000)]);
		const audio = new AudioPreview((id) => id);
		try {
			audio.setDocument(doc, new Planner(doc));
			await audio.play(0);
			expect(audio.stats.decoded).toBe(1);
			expect(contexts[0]?.starts).toBeGreaterThan(0);
		} finally {
			gate.resolve();
			audio.dispose();
		}
	});
	test("an active cold sound keeps the clock held past the optional-audio grace period", async () => {
		const gate = Promise.withResolvers<void>();
		install(async () => {
			await gate.promise;
			return new Response(new Uint8Array(1));
		});
		const doc = audioDocument([voice("delayed")]);
		const audio = new AudioPreview((id) => id);
		try {
			audio.setDocument(doc, new Planner(doc));
			let ready = false;
			const pending = audio
				.readyAt(0, new AbortController().signal)
				.then(() => {
					ready = true;
				});
			await Bun.sleep(1600);
			expect(ready).toBe(false);
			gate.resolve();
			await pending;
			expect(audio.stats.decoded).toBe(1);
		} finally {
			gate.resolve();
			audio.dispose();
		}
	});
	test("unlock resumes synchronously on the first gesture before a document arrives", async () => {
		install(async () => new Response(new Uint8Array(1)));
		let resumed = false;
		class SuspendedContext extends FakeContext {
			override state = "suspended";
			override resume() {
				resumed = true;
				this.state = "running";
				return Promise.resolve();
			}
		}
		globalThis.AudioContext =
			SuspendedContext as unknown as typeof AudioContext;
		const audio = new AudioPreview((id) => id);
		try {
			const ready = audio.unlock();
			expect(resumed).toBe(true);
			await ready;
			const doc = audioDocument([voice("first")]);
			audio.setDocument(doc, new Planner(doc));
			await audio.play(0);
			expect(contexts).toHaveLength(1);
			expect(contexts[0]?.starts).toBeGreaterThan(0);
		} finally {
			audio.dispose();
		}
	});
	for (const action of ["stop", "dispose"] as const)
		test(`${action} while audio loads cannot resurrect playback`, async () => {
			let release: (() => void) | undefined;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			install(async () => {
				await gate;
				return new Response(new Uint8Array(1));
			});
			const doc = audioDocument([voice("active")]);
			const audio = new AudioPreview((id) => id);
			audio.setDocument(doc, new Planner(doc));
			const pending = audio.play(0);
			audio[action]();
			release?.();
			await pending;
			expect(audio.playing).toBe(false);
			expect(contexts[0]?.starts).toBe(0);
			audio.dispose();
		});
	test("removed in-flight decode does not enter the cache or delay a new document", async () => {
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		install(async (url) => {
			if (url === "old-pcm") await gate;
			return new Response(new Uint8Array(1));
		});
		const old = audioDocument([voice("old")]),
			fresh = audioDocument([voice("fresh")]);
		const audio = new AudioPreview((id) => id);
		try {
			audio.setDocument(old, new Planner(old));
			audio.setDocument(fresh, new Planner(fresh));
			await Bun.sleep(0);
			expect(audio.stats.decoded).toBe(1);
			release?.();
			await Bun.sleep(0);
			expect(audio.stats.decoded).toBe(1);
		} finally {
			audio.dispose();
		}
	});
	test("a new play does not wait for an unreferenced old load or let the old play schedule again", async () => {
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const aborted: string[] = [];
		install(async (url, init) => {
			init?.signal?.addEventListener("abort", () => aborted.push(url));
			if (url === "old-pcm") await gate;
			return new Response(new Uint8Array(1));
		});
		const old = audioDocument([voice("old")]),
			fresh = audioDocument([voice("fresh")]);
		const audio = new AudioPreview((id) => id);
		try {
			audio.setDocument(old, new Planner(old));
			const stale = audio.play(0);
			audio.setDocument(fresh, new Planner(fresh));
			const status = await Promise.race([
				audio.play(0).then(() => "started"),
				Bun.sleep(30).then(() => "waiting"),
			]);
			expect(status).toBe("started");
			const starts = contexts[0]?.starts;
			expect(starts).toBeGreaterThan(0);
			release?.();
			await stale;
			expect(contexts[0]?.starts).toBe(starts);
			expect(aborted).toContain("old-pcm");
		} finally {
			release?.();
			audio.dispose();
		}
	});
	test("stop during suspended-context resume remains stopped", async () => {
		install(async () => new Response(new Uint8Array(1)));
		const doc = audioDocument([voice("active")]);
		const audio = new AudioPreview((id) => id);
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		try {
			audio.setDocument(doc, new Planner(doc));
			const ctx = contexts[0];
			if (!ctx) throw new Error("missing context");
			ctx.state = "suspended";
			ctx.resume = () => gate;
			const pending = audio.play(0);
			audio.stop();
			release?.();
			await pending;
			expect(audio.playing).toBe(false);
			expect(ctx.starts).toBe(0);
		} finally {
			release?.();
			audio.dispose();
		}
	});
	test("silent video skips decode and relinking an audible file drops its old PCM", async () => {
		const requests: string[] = [];
		install(async (url) => {
			requests.push(url);
			return new Response(new Uint8Array(1));
		});
		const doc = audioDocument([voice("active"), voice("silent")]);
		const silent = {
			...doc,
			assets: doc.assets.map((m) =>
				m.id === "silent-pcm"
					? { ...m, kind: "video", props: { ...m.props, has_audio: false } }
					: m,
			),
		};
		const audio = new AudioPreview((id) => id);
		try {
			audio.setDocument(silent, new Planner(silent));
			await Bun.sleep(0);
			expect(requests).toEqual(["active-pcm"]);
			const relink = {
				...silent,
				assets: silent.assets.map((m) =>
					m.id === "active-pcm"
						? {
								...m,
								source: {
									...(m.source ?? { root: "project", path: "" }),
									path: "relinked.wav",
									sha256: "1".repeat(64),
								},
							}
						: m,
				),
			};
			audio.setDocument(relink, new Planner(relink));
			await Bun.sleep(0);
			expect(requests).toEqual(["active-pcm", "active-pcm"]);
			expect(audio.stats.decoded).toBe(1);
		} finally {
			audio.dispose();
		}
	});
	test("cold decode samples the caller's current playhead after a 250ms clock advance", async () => {
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		install(async () => {
			await gate;
			return new Response(new Uint8Array(1));
		});
		const doc = audioDocument([
			{ id: "active", at_us: 0, duration_us: 1_000_000 },
		]);
		const planner = new Planner(doc);
		const blocks: number[] = [];
		const audio = new AudioPreview((id) => id);
		let playhead = 100_000;
		try {
			audio.setDocument(doc, {
				audioBlock(start, length, rate) {
					if (length !== 1) blocks.push(start); // Exclude the single-sample startup-readiness query.
					return planner.audioBlock(start, length, rate);
				},
			});
			const pending = audio.play(playhead, () => playhead);
			playhead += 250_000;
			release?.();
			await pending;
			expect(blocks.slice(0, 2)).toEqual([0, 16_800]);
			expect(audio.playing).toBe(true);
		} finally {
			release?.();
			audio.dispose();
		}
	});
});

// 1f1f7c726: preview scheduling must have the same PCM as the export mixer after source loudness is measured.
test("preview and export agree on normalized samples across input levels and target loudness", async () => {
	const rate = 48_000;
	for (const amplitude of [0.04, 0.3])
		for (const target of [-26, -18, -14]) {
			const tone = Float32Array.from(
				{ length: rate },
				(_, i) => amplitude * Math.sin((i * 2 * Math.PI * 440) / rate),
			);
			const scheduled: Float32Array[] = [];
			// One normalized source starts outside the scheduled horizon and decodes after play().
			const late = amplitude === 0.3 && target === -18;
			const gate = Promise.withResolvers<void>();
			install(async () => {
				if (late) await gate.promise;
				return new Response(new Uint8Array(1));
			});
			class ToneContext extends FakeContext {
				override decodeAudioData() {
					return Promise.resolve({
						numberOfChannels: 1,
						sampleRate: rate,
						getChannelData: () => tone,
					});
				}
				override createBuffer() {
					return {
						copyToChannel(samples?: Float32Array, channel?: number) {
							if (channel === 0 && samples) scheduled.push(samples.slice());
						},
					};
				}
			}
			globalThis.AudioContext = ToneContext as unknown as typeof AudioContext;
			const doc = audioDocument([
				{
					id: "voice",
					at_us: late ? 800_000 : 0,
					duration_us: 1_000_000,
					props: { loudness_target_lufs: target },
				},
			]);
			const lookup = () => ({ sample_rate: rate, channels: [tone] });
			const preview = new AudioPreview((id) => id);
			try {
				preview.setDocument(doc, new Planner(doc));
				await preview.play(0);
				if (late) {
					expect(preview.stats.decoded).toBe(0);
					gate.resolve();
					await Bun.sleep(0);
					expect(preview.stats.decoded).toBe(1);
					const ctx = contexts[0];
					if (!ctx) throw new Error("Missing audio context");
					ctx.currentTime = 1;
					await Bun.sleep(100);
				}
				expect(scheduled.length).toBeGreaterThan(0);
				const mixer = new AudioMixer(
					mixPlanner(doc, lookup, { sample_rate: rate }),
					lookup,
					{ sample_rate: rate, channels: 2 },
				);
				let maxError = 0;
				for (const chunk of scheduled) {
					const expected = mixer.read(chunk.length)[0];
					if (!expected) throw new Error("export produced no left channel");
					for (const [i, actual] of chunk.entries())
						maxError = Math.max(
							maxError,
							Math.abs(actual - (expected[i] ?? 0)),
						);
				}
				expect(preview.stats.peak).toBeGreaterThan(0.005);
				expect(maxError, `${amplitude}/${target}`).toBeLessThan(1e-6);
			} finally {
				gate.resolve();
				preview.dispose();
			}
		}
});

// #2224: the picture plays on without a sound it could not read, and the preview says which and why.
test("a sound that did not come is named with its cause until it is read", async () => {
	let status = 404;
	install(async () =>
		status === 200
			? new Response(new Uint8Array(1))
			: new Response(null, { status }),
	);
	const doc = audioDocument([voice("narration"), voice("music")]);
	const told: (string | null)[] = [];
	const audio = new AudioPreview(
		(id) => id,
		undefined,
		(problem) => told.push(problem),
	);
	try {
		audio.setDocument(doc, new Planner(doc));
		await audio.play(0);
		expect(audio.playing).toBe(true);
		expect(told.at(-1)).toMatch(
			/^소리를 읽지 못했습니다: .+ \(HTTP 404\) 외 1개$/,
		);
		status = 200;
		audio.setDocument(doc, new Planner(doc));
		await audio.play(0);
		expect(told.at(-1)).toBeNull();
	} finally {
		audio.dispose();
	}
});

test("a sound device that stays shut is told; stopping is not a failure", async () => {
	install(async () => new Response(new Uint8Array(1)));
	const doc = audioDocument([voice("narration")]);
	const told: (string | null)[] = [];
	const audio = new AudioPreview(
		(id) => id,
		undefined,
		(problem) => told.push(problem),
	);
	try {
		audio.setDocument(doc, new Planner(doc));
		const started = audio.play(0);
		audio.stop();
		await started;
		expect(told).toEqual([]);
		const ctx = contexts[0];
		if (!ctx) throw new Error("no context");
		ctx.state = "suspended";
		await audio.play(0);
		expect(audio.playing).toBe(false);
		expect(told).toEqual(["소리 장치가 열리지 않아 소리 없이 재생합니다"]);
	} finally {
		audio.dispose();
	}
});

test("a quiet timeline keeps its samples and its clock, and gives no sound and no level (#2543)", async () => {
	install(async () => new Response(new Uint8Array(1)));
	const doc = audioDocument([voice("narration")]);
	const audio = new AudioPreview((id) => id);
	try {
		// asked before there is a device: the first sound is quiet too
		audio.setQuiet(true);
		audio.setDocument(doc, new Planner(doc));
		await audio.play(0);
		const ctx = contexts[0];
		if (!ctx) throw new Error("no context");
		expect(ctx.starts).toBeGreaterThan(0);
		expect(ctx.out.to).toBe(ctx.destination);
		expect(new Set(ctx.heard)).toEqual(new Set([ctx.out]));
		expect(ctx.out.gain.value).toBe(0);
		expect(audio.playing).toBe(true);
		// turned while it plays: the samples already on their way follow
		const { starts } = ctx;
		audio.setQuiet(false);
		expect(ctx.out.gain.value).toBe(1);
		expect(ctx.starts).toBe(starts);
	} finally {
		audio.dispose();
	}
});
