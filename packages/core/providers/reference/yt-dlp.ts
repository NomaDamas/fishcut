// The yt-dlp reference downloader (glossary 내려받기): the program is found on PATH like uv (never
// installed silently; `available()` says how to install it), run once per link with the user's own yt-dlp
// configuration ignored, no cookies and no login, one video only (no playlist), at most 1080p and 500 MB. It writes
// `download.<ext>` and `download.info.json` into the run's work folder; this class reads the info file for the
// source facts and `yt-dlp --version` for the tool record kept on the asset.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG } from "../../ffmpeg/index.ts";
import { truthy } from "../../kernel/index.ts";
import { CAPABILITIES } from "../capabilities.ts";
import { safeExternalTail, safeExternalText } from "../error-text.ts";
import { eachLine, startFailure } from "../external.ts";
import { onPath } from "../local.ts";
import { Provider, ProviderError, type RunContext } from "../provider.ts";
import {
	checkDownloadUrl,
	cleanPostText,
	cleanText,
	type DownloadRequest,
	type DownloadResult,
	isoDate,
	type ReferenceDownload,
	type SourceFacts,
} from "./download.ts";

export const YT_DLP = "yt-dlp";
export const INSTALL_HINT =
	"yt-dlp is not on PATH; install it with `uv tool install yt-dlp` or `brew install yt-dlp`, then run again";
const MAX_FILESIZE = "500M";
const STREAM_PICK = "bv*[height<=1080]+ba/b[height<=1080]/b";

/** Arguments of one run. The link comes last, after `--`, so a link can never be read as an option. */
export function downloadArgs(url: string, workDir: string): string[] {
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
		STREAM_PICK,
		"--merge-output-format",
		"mp4",
		// merges with the pinned ffmpeg, not one yt-dlp finds on PATH (#1114)
		"--ffmpeg-location",
		FFMPEG,
		"--write-info-json",
		"--progress-template",
		"download:%(progress._percent_str)s",
		"-o",
		join(workDir, "download.%(ext)s"),
		"--",
		url,
	];
}

const text = (v: unknown): string | undefined => cleanText(v);

/** The source facts out of yt-dlp's info JSON; fields the site left out stay out. */
export function factsFromInfo(info: unknown, url: string): SourceFacts {
	if (typeof info !== "object" || info === null)
		throw new ProviderError("bad_result", "the info file is not an object");
	const i = info as { [key: string]: unknown };
	let page = url;
	try {
		page = checkDownloadUrl(i.webpage_url);
	} catch {}
	const duration = i.duration;
	const views = i.view_count;
	const title = text(i.title);
	const description = cleanPostText(i.description);
	const uploader = text(i.uploader);
	const channel = text(i.channel);
	const date = isoDate(i.upload_date);
	const license = text(i.license);
	// the platform's own music tag; "original sound" is the creator's own audio, not a song
	const track = text(i.track);
	const trackArtist = text(i.artist);
	const song = track && !/^original sound\b/i.test(track) ? track : undefined;
	return {
		source_url: page.slice(0, 2000),
		...truthy({ title, description }),
		...(typeof duration === "number" && duration > 0
			? { duration_s: duration }
			: {}),
		...truthy({ uploader, channel, upload_date: date }),
		...(typeof views === "number" && Number.isSafeInteger(views) && views >= 0
			? { view_count: views }
			: {}),
		...truthy({ license, music_track: song }),
		...(song && trackArtist ? { music_artist: trackArtist } : {}),
	};
}

export class YtDlpProvider extends Provider implements ReferenceDownload {
	readonly id = YT_DLP;
	readonly label = "영상 다운로드";
	readonly description = "yt-dlp로 링크의 영상을 이 기기에 내려받습니다.";
	readonly capabilities = [CAPABILITIES.referenceDownload];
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
		ctx: RunContext | undefined,
		onLine?: (line: string) => void,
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
		ctx?.signal?.addEventListener("abort", abort, { once: true });
		const err = new Response(proc.stderr).text();
		let out = "";
		const reading = eachLine(proc.stdout, (raw) => {
			const line = raw.trim();
			out += `${line}\n`;
			if (line) onLine?.(line);
		});
		const code = await proc.exited;
		// A stopped run does not wait for the output pipe: a child of yt-dlp (ffmpeg) may still hold it open.
		if (!ctx?.signal?.aborted) await reading;
		ctx?.signal?.removeEventListener("abort", abort);
		if (ctx?.signal?.aborted)
			throw new ProviderError("cancelled", `${this.id}: cancelled`, true);
		return { code, out, err: await err };
	}

	/** The version yt-dlp reports (a date such as 2026.10.26). */
	async version(ctx?: RunContext): Promise<string> {
		const r = await this.#run(["--version"], ctx);
		const v = r.out.trim().split("\n")[0] ?? "";
		if (r.code !== 0 || v === "")
			throw new ProviderError(
				"provider_failed",
				`${this.id}: --version failed${r.err ? `: ${safeExternalTail(r.err, 2, 200)}` : ""}`,
			);
		return v;
	}

	async download(
		req: DownloadRequest,
		ctx: RunContext,
	): Promise<DownloadResult> {
		let url: string;
		try {
			url = checkDownloadUrl(req.url);
		} catch (error) {
			throw new ProviderError("bad_request", (error as Error).message);
		}
		const version = await this.version(ctx);
		ctx.progress?.(0, `yt-dlp ${version}`);
		const r = await this.#run(downloadArgs(url, ctx.workDir), ctx, (line) => {
			const m = /^download:\s*([\d.]+)%/.exec(line);
			if (m) ctx.progress?.(Math.min(0.99, Number(m[1]) / 100), "내려받는 중");
		});
		if (r.code !== 0) {
			const tail = safeExternalTail(r.err, 3, 500);
			throw new ProviderError(
				"provider_failed",
				`${this.id}: exited ${r.code}${tail ? `: ${tail}` : ""}`,
			);
		}
		const files = readdirSync(ctx.workDir);
		const media = files.filter(
			(f) =>
				f.startsWith("download.") &&
				!f.endsWith(".info.json") &&
				!f.endsWith(".part") &&
				!f.endsWith(".ytdl"),
		);
		if (media.length !== 1 || !media[0])
			throw new ProviderError(
				"no_result",
				`${this.id}: expected one downloaded file, found ${media.length}`,
			);
		let info: unknown;
		try {
			info = JSON.parse(
				readFileSync(join(ctx.workDir, "download.info.json"), "utf8"),
			);
		} catch (error) {
			throw new ProviderError(
				"bad_result",
				`${this.id}: download metadata is not readable (${safeExternalText(error)})`,
			);
		}
		return {
			file: join(ctx.workDir, media[0]),
			facts: factsFromInfo(info, url),
			tool: { name: this.id, version },
		};
	}
}
