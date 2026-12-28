// ReferenceDownload: fetch the video behind a link (glossary 내려받기) and say where it came from. The request is a
// link; the result is one file in the provider's work folder plus the source facts the site gave. A provider never
// sees the video document: the daemon (apps/server/src/reference-jobs.ts) moves the file into the project and writes
// the facts onto the reference asset. Tests use a fake provider through the same seam (test/fake-download.ts).
import { POST_TEXT_MAX, truthy } from "../../kernel/index.ts";
import type { RunContext } from "../provider.ts";

export interface DownloadRequest {
	/** http(s) link of one video page. Playlists are not followed. */
	readonly url: string;
}

/** What the site said about the video. Every field but `source_url` is optional: a site may leave any out. */
export interface SourceFacts {
	/** The page the video came from (the site's own canonical link when it gives one, else the request's). */
	readonly source_url: string;
	readonly title?: string;
	/** What the uploader wrote with the video (an Instagram or TikTok caption, a YouTube description), line breaks kept. */
	readonly description?: string;
	/** Length the site states, in seconds (the probe's length on the asset is the one that counts). */
	readonly duration_s?: number;
	readonly uploader?: string;
	readonly channel?: string;
	/** YYYY-MM-DD. */
	readonly upload_date?: string;
	readonly view_count?: number;
	/** The music the platform tags the video with (a TikTok sound, a Shorts audio), only when it names a song. */
	readonly music_track?: string;
	readonly music_artist?: string;
	/** License name when the site states one (e.g. "Creative Commons Attribution license (reuse allowed)"). */
	readonly license?: string;
}

/** The tool that did the work and its version, kept on the asset ("yt-dlp 2026.10.26"). */
export interface DownloadTool {
	readonly name: string;
	readonly version: string;
}

export interface DownloadResult {
	/** Absolute path of the downloaded file, inside `ctx.workDir`. */
	readonly file: string;
	readonly facts: SourceFacts;
	readonly tool: DownloadTool;
}

export interface ReferenceDownload {
	download(req: DownloadRequest, ctx: RunContext): Promise<DownloadResult>;
}

/** A link a provider may be asked for: http or https, one line, no spaces, at most 2000 characters. */
export function checkDownloadUrl(url: unknown): string {
	if (typeof url !== "string" || url === "")
		throw new Error("the link is required");
	if (url.length > 2000)
		throw new Error("the link is longer than 2000 characters");
	if (/\s/.test(url)) throw new Error("the link has a space or a line break");
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new Error(`"${url}" is not a link`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
		throw new Error("only http and https links can be downloaded");
	return url;
}

/** yt-dlp's `YYYYMMDD` as `YYYY-MM-DD`, or undefined. */
export function isoDate(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const m = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
	return m ? `${m[1]}-${m[2]}-${m[3]}` : undefined;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** Every control character (terminal escapes, line breaks, line separators) of a remote text as a space. The one copy. */
export const replaceControlChars = (v: string): string =>
	v.replace(CONTROL, " ");

/** Text from a remote site, safe to print and show: control characters (terminal escapes, line breaks) out, trimmed, capped. */
export function cleanText(v: unknown, max = 500): string | undefined {
	if (typeof v !== "string") return undefined;
	const t = replaceControlChars(v).replace(/ {2,}/g, " ").trim().slice(0, max);
	return t === "" ? undefined : t;
}

/**
 * The uploader's post text, safe to keep: line breaks stay (first line, blank line, hashtags is a shape worth
 * reading), other control characters go, runs of blank lines fold to one, and it stops at `POST_TEXT_MAX`.
 */
export function cleanPostText(v: unknown): string | undefined {
	if (typeof v !== "string") return undefined;
	const t = v
		.split(/\r\n|[\n\r\u2028\u2029]/)
		.map((line) => cleanText(line, Number.POSITIVE_INFINITY) ?? "")
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
		.slice(0, POST_TEXT_MAX)
		.replace(/[\ud800-\udbff]$/, "")
		.trim();
	return t === "" ? undefined : t;
}

/** The facts with every text cleaned; a source link that is not a valid download link falls back to `fallbackUrl`. */
export function cleanFacts(f: SourceFacts, fallbackUrl: string): SourceFacts {
	let source = fallbackUrl;
	try {
		source = checkDownloadUrl(f.source_url);
	} catch {}
	const title = cleanText(f.title);
	const description = cleanPostText(f.description);
	const uploader = cleanText(f.uploader);
	const channel = cleanText(f.channel);
	const license = cleanText(f.license);
	const track = cleanText(f.music_track);
	const trackArtist = cleanText(f.music_artist);
	const date =
		f.upload_date && isoDate(f.upload_date.replace(/-/g, ""))
			? f.upload_date
			: undefined;
	return {
		source_url: source,
		...truthy({ title, description }),
		...(typeof f.duration_s === "number" ? { duration_s: f.duration_s } : {}),
		...truthy({ uploader, channel, upload_date: date }),
		...(typeof f.view_count === "number" ? { view_count: f.view_count } : {}),
		...(license ? { license } : {}),
		...(track ? { music_track: track } : {}),
		...(trackArtist ? { music_artist: trackArtist } : {}),
	};
}
