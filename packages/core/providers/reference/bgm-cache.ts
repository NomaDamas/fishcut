// 원곡 소리 보관 (#1469): the same recording must give the same bytes on every run, so the original song's audio is kept by
// its sha256 and looked up before any search. `<dir>/<sha256>.<ext>` is the audio, `<dir>/index.json` maps a song (the
// MusicBrainz recording id, else title and artist) to the sha256 and where the file came from. A file a person supplies
// (a pinned original) is verified against its sha256 and never replaced by a search. Nothing here judges rights.

import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { basename, extname, join } from "node:path";
import { sha256FileSync } from "../../file-hash.ts";
import { ProviderError } from "../provider.ts";
import { compact } from "./bgm-resolve.ts";
import type { OriginalSong, SongAudio } from "./bgm-types.ts";

const AUDIO_EXT = /^\.(mp3|m4a|wav|opus|ogg|flac)$/;

export interface CacheEntry {
	readonly sha256: string;
	readonly ext: string;
	readonly source_url: string;
	readonly source_title: string;
	readonly source_channel: string | null;
	readonly duration_s: number | null;
	readonly fetched_at: string;
	readonly downloaded_with: string;
}

export function sha256Of(file: string): string {
	return sha256FileSync(file);
}

/** The cache key of a song: the recording id when MusicBrainz gave one, else the compared title and artist. */
export function songKey(
	song: Pick<OriginalSong, "title" | "artist" | "musicbrainz_id">,
): string {
	return song.musicbrainz_id
		? `mb:${song.musicbrainz_id}`
		: `ta:${compact(song.title)}|${compact(song.artist)}`;
}

export class SongAudioCache {
	constructor(readonly dir: string) {}

	#index(): { [key: string]: CacheEntry } {
		try {
			const v = JSON.parse(
				readFileSync(join(this.dir, "index.json"), "utf8"),
			) as { entries?: { [key: string]: CacheEntry } };
			return v.entries ?? {};
		} catch {
			return {};
		}
	}

	/** The kept audio of a song, or null. A file whose bytes no longer match its name is a miss, never served. */
	lookup(
		song: Pick<OriginalSong, "title" | "artist" | "musicbrainz_id">,
	): SongAudio | null {
		const keys = [songKey(song)];
		if (song.musicbrainz_id)
			keys.push(songKey({ title: song.title, artist: song.artist }));
		const index = this.#index();
		for (const key of keys) {
			const e = index[key];
			if (!e) continue;
			const file = join(this.dir, `${e.sha256}${e.ext}`);
			if (!existsSync(file) || sha256Of(file) !== e.sha256) continue;
			return {
				file,
				source_url: e.source_url,
				source_title: e.source_title,
				source_channel: e.source_channel,
				duration_s: e.duration_s,
				picked_by: [
					`kept earlier (${e.fetched_at.slice(0, 10)}), sha256 ${e.sha256.slice(0, 12)}`,
				],
				skipped: [],
				tool: { name: "cache", version: e.downloaded_with },
				origin: "cache",
			};
		}
		return null;
	}

	/** Keep a downloaded (or supplied) audio under its sha256 and index it for the song. */
	store(
		song: Pick<OriginalSong, "title" | "artist" | "musicbrainz_id">,
		audio: SongAudio,
		now: Date = new Date(),
	): void {
		mkdirSync(this.dir, { recursive: true });
		const ext = extname(audio.file).toLowerCase();
		if (!AUDIO_EXT.test(ext)) return;
		const sha256 = sha256Of(audio.file);
		const dest = join(this.dir, `${sha256}${ext}`);
		if (!existsSync(dest)) {
			const tmp = `${dest}.${process.pid}.tmp`;
			copyFileSync(audio.file, tmp);
			renameSync(tmp, dest);
		}
		const entry: CacheEntry = {
			sha256,
			ext,
			source_url: audio.source_url,
			source_title: audio.source_title,
			source_channel: audio.source_channel,
			duration_s: audio.duration_s,
			fetched_at: now.toISOString(),
			downloaded_with: `${audio.tool.name} ${audio.tool.version}`.trim(),
		};
		const entries = { ...this.#index() };
		for (const key of new Set([
			songKey(song),
			songKey({ title: song.title, artist: song.artist }),
		]))
			entries[key] = entry;
		const index = join(this.dir, "index.json");
		const tmp = `${index}.${process.pid}.tmp`;
		writeFileSync(tmp, `${JSON.stringify({ schema: 1, entries }, null, 1)}\n`);
		renameSync(tmp, index);
	}
}

export interface SuppliedAudio {
	/** Absolute path of the pinned file. */
	readonly file: string;
	readonly sha256: string;
	readonly source_url?: string;
}

/** A file a person pinned: its bytes must hash to the sha256 given, otherwise it is refused and nothing is searched. */
export function suppliedAudio(given: SuppliedAudio): SongAudio {
	if (!/^[0-9a-f]{64}$/.test(given.sha256))
		throw new ProviderError("bad_request", "audio_sha256 is not a sha256");
	if (!given.file.startsWith("/") || !existsSync(given.file))
		throw new ProviderError(
			"bad_request",
			`audio_file ${given.file} is not an existing absolute path`,
		);
	if (!AUDIO_EXT.test(extname(given.file).toLowerCase()))
		throw new ProviderError(
			"bad_request",
			`audio_file ${basename(given.file)} is not an audio file`,
		);
	const got = sha256Of(given.file);
	if (got !== given.sha256)
		throw new ProviderError(
			"sha256_mismatch",
			`audio_file ${basename(given.file)} has sha256 ${got}, not the ${given.sha256} that was asked for`,
		);
	return {
		file: given.file,
		source_url: given.source_url ?? `supplied:${given.sha256.slice(0, 11)}`,
		source_title: basename(given.file),
		source_channel: null,
		duration_s: null,
		picked_by: [`supplied file, sha256 ${given.sha256.slice(0, 12)} verified`],
		skipped: [],
		tool: { name: "supplied", version: "" },
		origin: "supplied",
	};
}
