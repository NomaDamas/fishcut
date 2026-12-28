// 원곡 찾기, the audio half: search for the song's audio with yt-dlp (`ytsearchN:`), choose an upload by the song's
// length and its title and channel, download only the sound. The same safety as the reference download (yt-dlp.ts):
// the user's own yt-dlp configuration ignored, no cookies, no login, one video, the link after `--` so it can never be
// read as an option. Nothing here asks or blocks before the download (docs/decisions.md 2026-11-18, #1428).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { safeExternalTail } from "../error-text.ts";
import { startFailure } from "../external.ts";
import { onPath } from "../local.ts";
import { Provider, ProviderError, type RunContext } from "../provider.ts";
import { compact, normalizeTitle } from "./bgm-resolve.ts";
import type {
	OriginalSong,
	OriginalSongAudio,
	SongAudio,
	SongAudioRequest,
} from "./bgm-types.ts";
import { cleanText } from "./download.ts";
import { INSTALL_HINT, YT_DLP } from "./yt-dlp.ts";

export const SEARCH_RESULTS = 8;
const MAX_FILESIZE = "120M";
const DOWNLOAD_TRIES = 3;
/** Uploads that are another version of the song or not the song at all. */
const VARIANT =
	/\b(cover|remix|sped up|speed up|slowed|nightcore|karaoke|instrumental|8d|reverb|live|reaction|tutorial|lesson|piano|guitar|ukulele|bass boosted|mashup|tiktok|short|loop|1 hour|hour)\b/i;
const OFFICIAL = /official|topic|vevo|records|music/i;

export interface SearchEntry {
	readonly id: string;
	readonly title: string;
	readonly channel: string | null;
	readonly duration_s: number | null;
}

/** The yt-dlp search: one flat JSON line per hit, no download. */
export function searchArgs(query: string): string[] {
	return [
		"--ignore-config",
		"--no-playlist",
		"--no-warnings",
		"--no-colors",
		"--flat-playlist",
		"--dump-json",
		"--",
		`ytsearch${SEARCH_RESULTS}:${query}`,
	];
}

/** The sound-only download of one upload. */
export function audioArgs(id: string, workDir: string): string[] {
	return [
		"--ignore-config",
		"--no-playlist",
		"--no-warnings",
		"--no-colors",
		"--no-mtime",
		"--newline",
		"--max-filesize",
		MAX_FILESIZE,
		"-f",
		"bestaudio/best",
		"-x",
		"--audio-format",
		"mp3",
		"--audio-quality",
		"0",
		// the pinned ffmpeg, not one yt-dlp finds on PATH (#1114)
		"--ffmpeg-location",
		FFMPEG,
		"--write-info-json",
		"-o",
		join(workDir, "original.%(ext)s"),
		"--",
		`https://www.youtube.com/watch?v=${id}`,
	];
}

export function searchQuery(
	song: Pick<OriginalSong, "title" | "artist">,
): string {
	return `${song.artist} ${song.title} official audio`
		.replace(/\p{Cc}/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 200);
}

export function parseSearch(out: string): SearchEntry[] {
	const entries: SearchEntry[] = [];
	for (const line of out.split("\n")) {
		if (!line.trim().startsWith("{")) continue;
		let d: { [key: string]: unknown };
		try {
			d = JSON.parse(line) as { [key: string]: unknown };
		} catch {
			continue;
		}
		const id = d.id;
		const title = cleanText(d.title, 200);
		if (typeof id !== "string" || !/^[\w-]{11}$/.test(id) || !title) continue;
		const channel = cleanText(d.channel ?? d.uploader, 120) ?? null;
		entries.push({
			id,
			title,
			channel,
			duration_s:
				typeof d.duration === "number" && d.duration > 0 ? d.duration : null,
		});
	}
	return entries;
}

export interface UploadPick {
	readonly entry: SearchEntry;
	readonly score: number;
	readonly reasons: readonly string[];
}

/**
 * Rank the uploads for a song: the title and artist must show in the upload's title or channel, the length must be near
 * the recording's (when MusicBrainz gave it), and a version of the song (cover, sped up, live ...) never counts unless
 * the song's own title says so. Best first; an empty list means nothing fit.
 */
export function rankUploads(
	song: PickSong,
	entries: readonly SearchEntry[],
): { picks: UploadPick[]; rejected: string[] } {
	const title = normalizeTitle(song.title);
	const artist = compact(song.artist);
	const own = VARIANT.test(song.title);
	const picks: UploadPick[] = [];
	const rejected: string[] = [];
	for (const e of entries) {
		const reasons: string[] = [];
		const text = compact(`${e.title} ${e.channel ?? ""}`);
		if (!own && VARIANT.test(e.title)) {
			rejected.push(`${e.id} "${e.title}": a version of the song`);
			continue;
		}
		if (title === "" || !compact(e.title).includes(title)) {
			rejected.push(`${e.id} "${e.title}": the title is not the song's`);
			continue;
		}
		let score = 1;
		if (artist !== "" && text.includes(artist)) {
			score += 2;
			reasons.push("artist in the upload's title or channel");
		}
		if (song.length_ms && e.duration_s !== null) {
			const off =
				Math.abs(e.duration_s * 1000 - song.length_ms) / song.length_ms;
			if (off > 0.12) {
				rejected.push(
					`${e.id} "${e.title}": ${Math.round(e.duration_s)} s against the recording's ${Math.round(song.length_ms / 1000)} s`,
				);
				continue;
			}
			score += off < 0.03 ? 2 : 1;
			reasons.push(
				`length ${Math.round(e.duration_s)} s within ${Math.round(off * 100)}% of the recording's`,
			);
		} else if (
			e.duration_s !== null &&
			(e.duration_s < 60 || e.duration_s > 600)
		) {
			rejected.push(
				`${e.id} "${e.title}": ${Math.round(e.duration_s)} s is not a song's length`,
			);
			continue;
		}
		if (/official audio|topic/i.test(`${e.title} ${e.channel ?? ""}`)) {
			score += 1;
			reasons.push("official audio or topic channel");
		} else if (OFFICIAL.test(e.channel ?? "")) {
			score += 0.5;
			reasons.push("official-looking channel");
		}
		picks.push({ entry: e, score, reasons });
	}
	picks.sort((a, b) => b.score - a.score);
	return { picks, rejected };
}

type PickSong = Pick<OriginalSong, "title" | "artist"> & {
	readonly length_ms?: number;
};

export class YtDlpSongProvider extends Provider implements OriginalSongAudio {
	readonly id = "yt-dlp-song";
	readonly label = "원곡 소리 내려받기";
	readonly description = "곡을 검색하고 소리만 이 기기에 내려받습니다.";
	readonly capabilities = [CAPABILITIES.originalSongAudio];
	readonly runs = "local" as const;

	/** `program` is the command to run (a test points it at a stand-in script). */
	constructor(private readonly program: string = YT_DLP) {
		super();
	}

	override async available(): Promise<{ ok: boolean; reason?: string }> {
		return onPath(this.program)
			? { ok: true }
			: { ok: false, reason: INSTALL_HINT };
	}

	async #run(
		args: string[],
		ctx: RunContext,
	): Promise<{ code: number; out: string; err: string }> {
		let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
		try {
			proc = Bun.spawn([this.program, ...args], {
				stdin: "ignore",
				stdout: "pipe",
				stderr: "pipe",
			});
		} catch (error) {
			throw startFailure(error, YT_DLP, INSTALL_HINT);
		}
		const abort = () => proc.kill("SIGTERM");
		ctx.signal?.addEventListener("abort", abort, { once: true });
		const [out, err, code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		ctx.signal?.removeEventListener("abort", abort);
		if (ctx.signal?.aborted)
			throw new ProviderError("cancelled", `${this.id}: cancelled`, true);
		return { code, out, err };
	}

	async fetch(req: SongAudioRequest, ctx: RunContext): Promise<SongAudio> {
		const song = req.song;
		const version =
			(await this.#run(["--version"], ctx)).out.trim().split("\n")[0] ?? "";
		const found = await this.#run(searchArgs(searchQuery(song)), ctx);
		if (found.code !== 0)
			throw new ProviderError(
				"provider_failed",
				`${this.id}: search exited ${found.code}: ${safeExternalTail(found.err, 3, 300)}`,
			);
		const { picks, rejected } = rankUploads(song, parseSearch(found.out));
		if (picks.length === 0)
			throw new ProviderError(
				"no_result",
				`${this.id}: no upload of "${song.title}" by ${song.artist} fit${rejected.length ? ` (${rejected.slice(0, 3).join("; ")})` : ""}`,
			);
		const skipped = [...rejected];
		for (const pick of picks.slice(0, DOWNLOAD_TRIES)) {
			// a transient 403 passes on a second try, so each upload gets two
			for (let attempt = 1; attempt <= 2; attempt++) {
				const got = await this.#run(audioArgs(pick.entry.id, ctx.workDir), ctx);
				if (got.code === 0) {
					const file = readdirSync(ctx.workDir).find(
						(f) =>
							f.startsWith("original.") &&
							/\.(mp3|m4a|wav|opus|ogg|flac)$/.test(f),
					);
					if (!file) {
						skipped.push(`${pick.entry.id}: no audio file after the download`);
						break;
					}
					let channel = pick.entry.channel;
					let seconds = pick.entry.duration_s;
					try {
						const info = JSON.parse(
							readFileSync(join(ctx.workDir, "original.info.json"), "utf8"),
						) as { [k: string]: unknown };
						channel = cleanText(info.channel ?? info.uploader, 120) ?? channel;
						if (typeof info.duration === "number") seconds = info.duration;
					} catch {}
					return {
						file: join(ctx.workDir, file),
						source_url: `https://www.youtube.com/watch?v=${pick.entry.id}`,
						source_title: pick.entry.title,
						source_channel: channel,
						duration_s: seconds,
						picked_by: pick.reasons.length ? pick.reasons : ["title matches"],
						skipped,
						tool: { name: YT_DLP, version },
					};
				}
				if (attempt === 2)
					skipped.push(
						`${pick.entry.id} "${pick.entry.title}": ${got.err.trim().split("\n").pop()?.slice(0, 160) ?? "download failed"}`,
					);
			}
		}
		throw new ProviderError(
			"provider_failed",
			`${this.id}: every upload failed (${skipped.slice(-3).join("; ")})`,
		);
	}
}
