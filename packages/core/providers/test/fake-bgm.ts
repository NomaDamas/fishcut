// Fake 원곡 찾기 providers for tests: no network, no yt-dlp, no Python. The resolver answers a fixed song (the one a
// person gave, else Pretty Little Baby by Connie Francis), the audio provider "downloads" the file named by
// FISHCUT_FAKE_BGM_FILE, and the aligner places the reference at 3 s of the song at speed 1.1. Load into a daemon with
// FISHCUT_PROVIDER_MODULES=<this file>; the last registered provider of a capability is the default.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import {
	Provider,
	ProviderError,
	type ProviderRegistry,
	type RunContext,
} from "../provider.ts";
import type {
	AlignInput,
	AlignResult,
	OriginalSong,
	OriginalSongAudio,
	OriginalSongResolution,
	ReferenceBgmAlignment,
	ResolveRequest,
	SongAudio,
	SongAudioRequest,
} from "../reference/bgm-types.ts";

export class FakeResolver extends Provider implements OriginalSongResolution {
	readonly id = "fake-resolver";
	readonly label = "Fake 원곡 찾기";
	readonly capabilities = [CAPABILITIES.originalSongResolution];
	readonly runs = "local" as const;
	async resolve(req: ResolveRequest): Promise<OriginalSong[]> {
		const title = req.given?.title ?? "Pretty Little Baby";
		const artist = req.given?.artist ?? "Connie Francis";
		return [
			{
				title,
				artist,
				status: "identified",
				evidence: [{ source: "given", text: `named by a person: ${artist}` }],
				musicbrainz_id: "00000000-0000-0000-0000-000000000000",
				length_ms: 3000,
			},
		];
	}
}

export class FakeSongAudio extends Provider implements OriginalSongAudio {
	readonly id = "fake-song-audio";
	readonly label = "Fake 원곡 소리";
	readonly capabilities = [CAPABILITIES.originalSongAudio];
	readonly runs = "local" as const;
	async fetch(_req: SongAudioRequest, ctx: RunContext): Promise<SongAudio> {
		const source = process.env.FISHCUT_FAKE_BGM_FILE;
		if (!source)
			throw new ProviderError(
				"tool_missing",
				"set FISHCUT_FAKE_BGM_FILE to the file the fake downloads",
			);
		const file = join(ctx.workDir, "original.wav");
		copyFileSync(source, file);
		return {
			file,
			source_url: "https://www.youtube.com/watch?v=FAKEFAKE123",
			source_title: "Fake Official Audio",
			source_channel: "Fake Channel",
			duration_s: 3,
			picked_by: ["fake"],
			skipped: [],
			tool: { name: "fake-song-audio", version: "0.0-fake" },
		};
	}
}

export class FakeAligner extends Provider implements ReferenceBgmAlignment {
	readonly id = "fake-aligner";
	readonly label = "Fake 원곡 구간";
	readonly capabilities = [CAPABILITIES.referenceBgmAlignment];
	readonly runs = "local" as const;
	async align(req: AlignInput): Promise<AlignResult> {
		const labels = req.references.map((r) => r.label).join(",");
		return {
			label: labels.includes("mix")
				? "mix"
				: (req.references[0]?.label ?? "mix"),
			method: "chroma-xcorr",
			speed: 1.1,
			speed_mode: "resample",
			pitch_shift_semitones: 2,
			origin_us: 500_000,
			ref_start_us: 0,
			ref_end_us: 2_000_000,
			original_start_us: 500_000,
			original_end_us: 2_700_000,
			original_duration_us: 3_000_000,
			score: 0.9,
			margin: 0.3,
			confidence: 0.92,
			runner_up: null,
			candidates: [
				{
					label: "mix",
					method: "chroma-xcorr",
					score: 0.9,
					margin: 0.3,
					confidence: 0.92,
					speed: 1.1,
				},
			],
			usage: {
				basis: "fake",
				gain_db: -6,
				fade_in_us: 250_000,
				fade_out_us: 500_000,
				ducking: [{ start_us: 1_000_000, end_us: 1_500_000, delta_db: -8 }],
				ducking_db: -8,
				step_us: 250_000,
				curve: [-6, -6, -14, -6],
			},
		};
	}
}

export function registerProviders(
	registry: ProviderRegistry,
	_catalog: ModelCatalog,
): void {
	registry
		.register(new FakeResolver())
		.register(new FakeSongAudio())
		.register(new FakeAligner());
}
