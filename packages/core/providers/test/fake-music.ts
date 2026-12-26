// Fake MusicRecognition provider for tests: a real subprocess through the LocalProvider file contract, no
// network and no Shazam. Windows 1, 3, ... of a request are "recognized" as a made-up song, the others are not.
// A file whose name contains `ratelimited`, `offline` or `garbage` makes the program answer the way a rate
// limited service, a missing network or a broken program would. Load into a daemon with
// FISHCUT_PROVIDER_MODULES=<this file>.
import { join } from "node:path";
import { CAPABILITIES } from "../capabilities.ts";
import type { ModelCatalog } from "../catalog.ts";
import { type ExchangeFiles, LocalProvider } from "../local.ts";
import {
	checkMusicRequest,
	type MusicRecognition,
	type MusicRecognitionRequest,
	type MusicRecognitionResult,
	readMusicResult,
} from "../music/types.ts";
import type { ProviderRegistry, RunContext } from "../provider.ts";

const CLI = join(import.meta.dir, "fake-music-cli.ts");

export class FakeMusicProvider
	extends LocalProvider
	implements MusicRecognition
{
	readonly id = "fake-music";
	readonly label = "Fake music recognition (made-up song)";
	readonly capabilities = [CAPABILITIES.musicRecognition];

	protected command(files: ExchangeFiles): string[] {
		return ["bun", CLI, files.request, files.result];
	}

	async recognize(
		req: MusicRecognitionRequest,
		ctx: RunContext,
	): Promise<MusicRecognitionResult> {
		checkMusicRequest(req);
		const raw = await this.exchange<unknown>(
			"music",
			{ file: req.file, segments: req.segments },
			ctx,
		);
		return readMusicResult(raw, req.segments, this.id);
	}
}

export const FAKE_MUSIC_MODEL = {
	id: "fake-music-model",
	capability: CAPABILITIES.musicRecognition,
	served_by: "fake-music",
	label: "Fake music model",
	languages: ["ko", "en"],
	default_for: [],
	params: { window_us: 12_000_000 },
};

export function registerProviders(
	registry: ProviderRegistry,
	catalog: ModelCatalog,
): void {
	registry.register(new FakeMusicProvider());
	catalog.add(FAKE_MUSIC_MODEL);
}
