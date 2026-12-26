// Where a person gets free sounds, pictures and video (#1224, #1258, glossary 받는 곳): the list of
// packages/core/library/sources.json, read by the sound panel and the settings dialog's 무료 소리 section (sound) and by
// 사진과 영상 검색 (pictures and video). Browser safe (data only, no Node imports). An entry is a name, the official
// link, what it holds and a one-line condition; research prose stays out of tracked files.
import data from "./sources.json" with { type: "json" };

/** Sources whose files a person downloads by hand and imports (`manual`) or a search the app can run (`api`). */
export type AudioSourceKind = "manual" | "api";

/** What a source holds: sound, still pictures (photos, illustrations, vectors) or video. */
export type SourceMedia = "audio" | "image" | "video";

export interface AudioSource {
	id: string;
	name: string;
	/** The official page, opened in the system browser. */
	url: string;
	kind: AudioSourceKind;
	/** At least one. */
	media: SourceMedia[];
	/** One line, Korean; "조건은 사이트에서 확인" when the terms page could not be confirmed. */
	condition: string;
	/** `api` only: the provider id the search provider registers (providers/README.md). */
	provider?: string;
	/** `api` only: whether the search needs a key. */
	key_required?: boolean;
	/** `api` only: the page where a person makes a key (or learns how to); a source with no key at all has none. */
	key_signup_url?: string;
	/** `api` only: the key's name in providers/api-keys.json, when the search needs a key. */
	key_name?: string;
}

export const AUDIO_SOURCES: readonly AudioSource[] =
	data.sources as AudioSource[];

/** The sound sources of one kind, in list order. */
export const audioSourcesOf = (kind: AudioSourceKind): AudioSource[] =>
	AUDIO_SOURCES.filter((s) => s.kind === kind && s.media.includes("audio"));

/** The picture and video sources of one kind (사진과 영상 검색, #1258), in list order. */
export const visualSourcesOf = (kind: AudioSourceKind): AudioSource[] =>
	AUDIO_SOURCES.filter(
		(s) =>
			s.kind === kind &&
			(s.media.includes("image") || s.media.includes("video")),
	);
