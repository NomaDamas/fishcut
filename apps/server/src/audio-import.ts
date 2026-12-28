// One encoded audio file a worker made or fetched, into the project's import folder the way an import lands
// (import-file.ts `placeImported`): probed first (sound only, with a measured length, WAV/MP3/FLAC/Ogg), then hashed
// and placed without overwriting. Shared by the music and sound-effect generation worker and 소리 검색's fetch worker.
import { join } from "node:path";
import type { GeneratedAudio } from "./audio-generation-jobs.ts";
import { importName, placeCopy } from "./import-file.ts";
import { MediaCache } from "./media-cache.ts";
import type { WorkerContext } from "./worker.ts";

const EXTENSIONS: { readonly [container: string]: string } = {
	wav: ".wav",
	mp3: ".mp3",
	flac: ".flac",
	ogg: ".ogg",
};

/** Place `raw` as `<name>-<suffix><ext>`; the caller removes `raw`. */
export async function importAudioFile(
	raw: string,
	name: string,
	suffix: string,
	projectDir: string,
	ctx: Pick<WorkerContext, "dataDir" | "assetWorkspace" | "signal">,
): Promise<Omit<GeneratedAudio, "generation_params">> {
	const checked = await new MediaCache(join(ctx.dataDir, "cache", "media")).get(
		raw,
	);
	if (
		!checked.metadata.has_audio ||
		checked.metadata.has_video ||
		!checked.metadata.duration_us
	)
		throw new Error(
			"bad_result: provider must produce audio with a measured duration",
		);
	const ext = EXTENSIONS[checked.metadata.container];
	if (!ext)
		throw new Error(
			"bad_result: provider must produce WAV, MP3, FLAC or Ogg audio",
		);
	ctx.signal.throwIfAborted();
	const file = `${importName(name).slice(0, 60)}-${suffix}${ext}`;
	return placeCopy(raw, file, checked.metadata, projectDir, ctx);
}
