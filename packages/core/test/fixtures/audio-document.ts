// Audio documents and PCM for the planner's mix tests: sine tones on audio tracks.
import {
	createAsset,
	createDocument,
	createSegment,
	createTrack,
} from "../../document/build.ts";
import type { Keyframe, Props, VideoDocument } from "../../document/types.ts";
import { createDefaultKinds } from "../../kinds/index.ts";
import type { PcmBuffer } from "../../planner/audio.ts";

const SHA = "0".repeat(64);
export const RATE = 48_000;

/** A sine at `hz` with peak `amp`, starting at phase `phase` (radians), stereo. */
export function sine(
	seconds: number,
	hz: number,
	amp: number,
	phase = 0,
	rate = RATE,
): PcmBuffer {
	const n = Math.round(seconds * rate);
	const ch = new Float32Array(n);
	for (let i = 0; i < n; i++)
		ch[i] = amp * Math.sin((2 * Math.PI * hz * i) / rate + phase);
	return { sample_rate: rate, channels: [ch, ch.slice()] };
}

export interface Voice {
	id: string;
	at_us: number;
	duration_us: number;
	in_us?: number;
	props?: Props;
	volume?: readonly Keyframe[];
	muted?: boolean;
}

/** One audio track per voice, each with its own asset `<id>-pcm` 10 s long. */
export function audioDocument(voices: readonly Voice[]): VideoDocument {
	const kinds = createDefaultKinds();
	return {
		...createDocument({
			name: "audio",
			id: "0b6f3c1e-7d2a-4c9e-8f10-2a3b4c5d6e7f",
		}),
		assets: voices.map((v) =>
			createAsset(kinds, {
				id: `${v.id}-pcm`,
				kind: "audio",
				source: { root: "project", path: `${v.id}.wav`, sha256: SHA },
				props: { duration_us: 10_000_000, sample_rate: RATE, channels: 2 },
			}),
		),
		tracks: voices.map((v) => ({
			...createTrack({
				id: `trk-${v.id}`,
				type: "audio",
				segments: [
					{
						...createSegment(kinds, {
							id: v.id,
							kind: "audio",
							asset_id: `${v.id}-pcm`,
							at_us: v.at_us,
							duration_us: v.duration_us,
							source: {
								in_us: v.in_us ?? 0,
								out_us: (v.in_us ?? 0) + v.duration_us,
							},
							props: v.props,
						}),
						...(v.volume ? { keyframes: { volume: v.volume } } : {}),
					},
				],
			}),
			muted: v.muted === true,
		})),
	};
}
