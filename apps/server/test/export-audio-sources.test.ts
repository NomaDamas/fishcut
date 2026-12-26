import { expect, test } from "bun:test";
import { decodeAudioSources } from "@fishcut/core/ffmpeg/audio";
import {
	type AudioPlanSource,
	type PcmBuffer,
	renderMix,
} from "@fishcut/core/planner";

test("aliases share one exact-path decode only within this export; absent audio is cached too", async () => {
	const calls: string[] = [];
	const pcm: PcmBuffer = {
		sample_rate: 48000,
		channels: [new Float32Array([0, 0.1, 0.2])],
	};
	const read = async (file: string) => {
		calls.push(file);
		return file === "silent.mp4" ? undefined : pcm;
	};
	const sources = {
		first: "same.wav",
		second: "same.wav",
		silentA: "silent.mp4",
		silentB: "silent.mp4",
		other: "other.wav",
	};
	const assets = await decodeAudioSources(sources, () => {}, read);
	expect(calls).toEqual(["same.wav", "silent.mp4", "other.wav"]);
	expect(assets.get("first")).toBe(assets.get("second"));
	expect(assets.has("silentA")).toBe(false);
	await decodeAudioSources(sources, () => {}, read);
	expect(calls).toHaveLength(6);
});

test("shared PCM yields bit-identical mixed samples and never mutates the source", async () => {
	const samples = Float32Array.from(
		{ length: 1024 },
		(_, i) => Math.sin(i * 0.2) * 0.1,
	);
	const before = samples.slice();
	const source: PcmBuffer = { sample_rate: 48000, channels: [samples] };
	const cached = await decodeAudioSources(
		{ a: "same.wav", b: "same.wav" },
		() => {},
		async () => source,
	);
	const independent = new Map(
		["a", "b"].map((id) => [
			id,
			{ sample_rate: 48000, channels: [samples.slice()] },
		]),
	);
	const plans: AudioPlanSource = {
		audioBlock(start, length, rate) {
			return {
				start,
				length,
				sample_rate: rate,
				voices: ["a", "b"].map((id, i) => ({
					segment_id: id,
					source: id,
					from: 0,
					to: length,
					source_us: (start / 48000) * 1e6,
					speed: 1,
					gain_from: i ? 0.5 : 1,
					gain_to: i ? 0.5 : 1,
				})),
			};
		},
	};
	const a = renderMix(plans, (id) => independent.get(id), { from: 0, to: 512 });
	const b = renderMix(plans, (id) => cached.get(id), { from: 0, to: 512 });
	expect(b).toEqual(a);
	expect(
		b[0]?.some((value) => Number.isFinite(value) && Math.abs(value) > 0.001),
	).toBe(true);
	expect(samples).toEqual(before);
});

test("failure and cancellation stop later reads without retaining a cross-export cache", async () => {
	const calls: string[] = [];
	const read = async (file: string) => {
		calls.push(file);
		if (file === "bad") throw new Error("decode failed");
		return undefined;
	};
	await expect(
		decodeAudioSources({ a: "bad", b: "later" }, () => {}, read),
	).rejects.toThrow("decode failed");
	expect(calls).toEqual(["bad"]);
	let cancelled = false;
	await expect(
		decodeAudioSources(
			{ a: "first", b: "later" },
			() => {
				if (cancelled) throw new Error("cancelled");
			},
			async () => {
				cancelled = true;
				return undefined;
			},
		),
	).rejects.toThrow("cancelled");
});
