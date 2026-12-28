// 원곡 찾기, the song half: from what the platform tagged, what 곡 인식 heard and what the video's own text says, name
// the recording the music comes from (MusicBrainz, free and keyless, one request a second; a generic client name in
// the User-Agent). A cover, a sped-up upload or a lo-fi version is what Shazam often returns; the original is found by
// evidence, never by "earliest release" alone (an older song may share the title):
//   given (a person's answer) > platform_tag (the video's music tag) > text_hint (an artist named in the title or
//   hashtags) > recognition (what Shazam heard) > earliest_release (a tie-break).
// `identified` needs the song to exist in MusicBrainz and one of the first three to name it; otherwise `candidate`.
import { truthy } from "../../kernel/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { Provider, ProviderError, type RunContext } from "../provider.ts";
import type {
	OriginalSong,
	OriginalSongResolution,
	ResolveRequest,
	SongClue,
	SongEvidence,
} from "./bgm-types.ts";
import { cleanText } from "./download.ts";

export const MUSICBRAINZ_ID = "musicbrainz";
const API = "https://musicbrainz.org/ws/2/recording";
/** MusicBrainz asks for a name that says what the client is; this one carries no person's details. */
export const MUSICBRAINZ_AGENT = "Fishcut-open-source-video-editor/0";
const MIN_GAP_MS = 1100;
/** Waits before the retries of a search that was refused or did not arrive. */
const RETRY_MS = [3000, 8000, 20000];
const NOISE =
	/\b(sped up|speed up|slowed|reverb|nightcore|8d|remix|cover|live|karaoke|instrumental|acoustic|version|edit|remaster(ed)?( \d{4})?|mono|stereo|(?:feat|ft)\b\.?.*)\b/g;

/** A title as it is compared: lower case, brackets and version words out, letters and digits only. */
export function normalizeTitle(title: string): string {
	return title
		.toLowerCase()
		.replace(/[([{][^)\]}]*[)\]}]/g, " ")
		.replace(/\s+-\s+.*$/, " ")
		.replace(NOISE, " ")
		.normalize("NFKD")
		.replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Letters and digits only, for finding an artist's name inside free text and hashtags. */
export function compact(text: string): string {
	return text
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^\p{L}\p{N}]+/gu, "");
}

interface MbRecording {
	readonly id: string;
	readonly title: string;
	readonly artist: string;
	readonly length?: number;
	readonly first_release?: string;
	readonly disambiguation: string;
}

type Obj = { readonly [key: string]: unknown };
const obj = (v: unknown): Obj | undefined =>
	typeof v === "object" && v !== null && !Array.isArray(v)
		? (v as Obj)
		: undefined;

export function parseRecordings(raw: unknown): MbRecording[] {
	const list = obj(raw)?.recordings;
	if (!Array.isArray(list)) return [];
	const out: MbRecording[] = [];
	for (const item of list) {
		const r = obj(item);
		if (!r || typeof r.id !== "string" || typeof r.title !== "string") continue;
		const credit = Array.isArray(r["artist-credit"]) ? r["artist-credit"] : [];
		const artist = credit
			.map((c) => {
				const o = obj(c);
				return `${typeof o?.name === "string" ? o.name : ""}${typeof o?.joinphrase === "string" ? o.joinphrase : ""}`;
			})
			.join("")
			.trim();
		const title = cleanText(r.title, 200);
		const name = cleanText(artist, 200);
		if (!title || !name) continue;
		const date = r["first-release-date"];
		out.push({
			id: r.id,
			title,
			artist: name,
			...(typeof r.length === "number" ? { length: r.length } : {}),
			...(typeof date === "string" && /^\d{4}(-\d{2}){0,2}$/.test(date)
				? { first_release: date }
				: {}),
			disambiguation:
				typeof r.disambiguation === "string"
					? r.disambiguation.toLowerCase()
					: "",
		});
	}
	return out;
}

const BAD_VERSION = /cover|karaoke|tribute|remix|live|instrumental|sped|slowed/;

interface Group {
	readonly artist: string;
	readonly key: string;
	readonly recordings: MbRecording[];
}

/**
 * Rank the artists that recorded `title`, with the evidence for each. Pure: the network is in the provider.
 * Exported for tests.
 */
export function rankSongs(
	req: ResolveRequest,
	found: readonly MbRecording[],
	title: string,
): OriginalSong[] {
	const wanted = normalizeTitle(title);
	const hint = compact(req.hint_text);
	const tagArtist = req.platform_tag?.artist
		? compact(req.platform_tag.artist)
		: "";
	const givenArtist = req.given?.artist ? compact(req.given.artist) : "";
	const heardArtists = req.recognized
		.map((c) => (c.artist ? compact(c.artist) : ""))
		.filter(Boolean);
	const groups = new Map<string, Group>();
	for (const r of found) {
		if (normalizeTitle(r.title) !== wanted) continue;
		if (BAD_VERSION.test(r.disambiguation)) continue;
		const key = compact(r.artist);
		if (!key) continue;
		const g = groups.get(key) ?? { artist: r.artist, key, recordings: [] };
		g.recordings.push(r);
		groups.set(key, g);
	}
	const earliest = (g: Group) =>
		g.recordings
			.map((r) => r.first_release)
			.filter((d): d is string => !!d)
			.sort()[0];
	const years = [...groups.values()]
		.map((g) => earliest(g))
		.filter((d): d is string => !!d)
		.sort();
	const firstOverall = years[0];
	const ranked = [...groups.values()].map((g) => {
		const evidence: SongEvidence[] = [];
		let score = 0;
		const first = g.recordings
			.slice()
			.sort(
				(a, b) =>
					(a.first_release ?? "9").localeCompare(b.first_release ?? "9") ||
					a.id.localeCompare(b.id),
			)[0] as MbRecording;
		const given = givenArtist !== "" && g.key.includes(givenArtist);
		if (given) {
			score += 100;
			evidence.push({
				source: "given",
				text: `named by a person: ${g.artist}`,
			});
		}
		if (tagArtist && (g.key.includes(tagArtist) || tagArtist.includes(g.key))) {
			score += 8;
			evidence.push({
				source: "platform_tag",
				text: `the video's music tag names ${g.artist}`,
			});
		}
		if (g.key.length >= 5 && hint.includes(g.key)) {
			score += 6;
			evidence.push({
				source: "text_hint",
				text: `the video's title or hashtags name ${g.artist}`,
			});
		}
		if (
			heardArtists.some((h) => h && (g.key.includes(h) || h.includes(g.key)))
		) {
			score += 3;
			evidence.push({
				source: "recognition",
				text: `recognition heard ${g.artist}`,
			});
		}
		evidence.push({
			source: "musicbrainz",
			text: `MusicBrainz lists ${g.recordings.length} recording${g.recordings.length === 1 ? "" : "s"} "${first.title}" by ${g.artist}`,
		});
		const first_release = earliest(g);
		if (first_release && first_release === firstOverall && groups.size > 1) {
			score += 1;
			evidence.push({
				source: "earliest_release",
				text: `${g.artist}'s is the earliest release listed (${first_release})`,
			});
		}
		score += Math.min(g.recordings.length, 5) * 0.1;
		return { g, first, score, evidence, first_release };
	});
	ranked.sort((a, b) => b.score - a.score);
	const heard = req.recognized[0];
	return ranked.slice(0, 3).map(({ g, first, evidence, first_release }) => {
		const named = evidence.some((e) =>
			["given", "platform_tag", "text_hint"].includes(e.source),
		);
		const sameAsHeard =
			heard?.artist !== undefined && compact(heard.artist) !== g.key;
		return {
			title: first.title,
			artist: g.artist,
			status: named ? "identified" : "candidate",
			evidence:
				sameAsHeard && heard
					? [
							...evidence,
							{
								source: "recognition",
								text: `recognition heard "${heard.title}" by ${heard.artist ?? "?"}, another artist's version`,
							} as SongEvidence,
						]
					: evidence,
			musicbrainz_id: first.id,
			...truthy({ length_ms: first.length, first_release }),
			...(sameAsHeard && heard
				? { heard_as: { title: heard.title, artist: heard.artist ?? "" } }
				: {}),
		};
	});
}

/** The clue to search with: a person's answer, the platform's tag, then the most frequent recognized title. */
export function seedTitle(req: ResolveRequest): SongClue | undefined {
	if (req.given?.title)
		return { title: req.given.title, artist: req.given.artist };
	if (
		req.platform_tag &&
		!/^original sound$/i.test(req.platform_tag.title.trim())
	)
		return req.platform_tag;
	return req.recognized[0];
}

export class MusicBrainzProvider
	extends Provider
	implements OriginalSongResolution
{
	readonly id = MUSICBRAINZ_ID;
	readonly label = "원곡 찾기 (MusicBrainz)";
	readonly description =
		"MusicBrainz에서 곡 정보를 찾습니다. 무료이고 키 없이 인터넷으로 씁니다.";
	readonly capabilities = [CAPABILITIES.originalSongResolution];
	readonly runs = "api" as const;
	#last = 0;

	/** `fetchFn` and `sleep` are the seams a test replaces. */
	constructor(
		private readonly fetchFn: typeof fetch = fetch,
		private readonly sleep: (ms: number) => Promise<void> = (ms) =>
			Bun.sleep(ms),
	) {
		super();
	}

	/** One search; a 503 or 429 (MusicBrainz's "too fast") and a network error wait and try again, up to three more times. */
	async #get(query: string, ctx: RunContext): Promise<MbRecording[]> {
		for (let attempt = 0; ; attempt++) {
			const wait = this.#last + MIN_GAP_MS - Date.now();
			if (wait > 0) await this.sleep(wait);
			this.#last = Date.now();
			const url = `${API}?query=${encodeURIComponent(query)}&fmt=json&limit=40`;
			let failure: ProviderError;
			try {
				const res = await this.fetchFn(url, {
					headers: {
						"User-Agent": MUSICBRAINZ_AGENT,
						Accept: "application/json",
					},
					signal: ctx.signal,
				});
				if (res.ok) return parseRecordings(await res.json());
				failure =
					res.status === 503 || res.status === 429
						? new ProviderError(
								"rate_limited",
								`${this.id}: HTTP ${res.status}`,
								true,
							)
						: new ProviderError(
								"provider_failed",
								`${this.id}: HTTP ${res.status}`,
							);
			} catch (error) {
				if (ctx.signal?.aborted)
					throw new ProviderError("cancelled", `${this.id}: cancelled`, true);
				failure = new ProviderError(
					"network",
					`${this.id}: ${(error as Error).message}`,
					true,
				);
			}
			const pause = RETRY_MS[attempt];
			if (!failure.retryable || pause === undefined) throw failure;
			await this.sleep(pause);
		}
	}

	async resolve(req: ResolveRequest, ctx: RunContext): Promise<OriginalSong[]> {
		const seed = seedTitle(req);
		if (!seed) return [];
		const title = seed.title.replace(/"/g, " ").trim();
		const clean = normalizeTitle(title);
		if (clean === "") return [];
		const queries = [`recording:"${title}"`];
		// the artists the clues name are searched on their own too, so a title shared with other songs still reaches them
		const artists = new Set<string>();
		for (const a of [
			req.given?.artist,
			req.platform_tag?.artist,
			...req.recognized.map((c) => c.artist),
		])
			if (a) artists.add(a.replace(/"/g, " ").trim());
		for (const a of [...artists].slice(0, 2))
			queries.push(`recording:"${title}" AND artist:"${a}"`);
		const found: MbRecording[] = [];
		for (const q of queries) found.push(...(await this.#get(q, ctx)));
		return rankSongs(req, dedupe(found), title);
	}
}

function dedupe(list: readonly MbRecording[]): MbRecording[] {
	const seen = new Set<string>();
	return list.filter((r) => {
		if (seen.has(r.id)) return false;
		seen.add(r.id);
		return true;
	});
}

/** The song the clues themselves name, for when MusicBrainz knows nothing of it: always a `candidate`. */
export function clueSong(req: ResolveRequest): OriginalSong | undefined {
	const seed = seedTitle(req);
	if (!seed) return undefined;
	const source = req.given?.title
		? "given"
		: req.platform_tag && seed === req.platform_tag
			? "platform_tag"
			: "recognition";
	return {
		title: seed.title,
		artist: seed.artist ?? "",
		status: source === "given" ? "identified" : "candidate",
		evidence: [
			{
				source,
				text: `${source === "given" ? "named by a person" : source === "platform_tag" ? "the video's music tag" : "recognition heard"}: "${seed.title}"${seed.artist ? ` by ${seed.artist}` : ""}; MusicBrainz has no matching recording`,
			},
		],
	};
}
