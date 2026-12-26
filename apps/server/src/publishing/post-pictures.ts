// The pictures of the person's own posts on the 지표 page (glossary 게시물 그림, #2197). A title alone does not tell one
// short video from another, so each row shows the post's picture.
//   - YouTube: the picture's address is built from the video id (`i.ytimg.com`, which the page's image policy allows);
//     nothing is stored. A private video has none (YouTube answers a grey placeholder).
//   - Instagram and TikTok: the address a sync stores is signed, expires, and is outside the image policy, so the daemon
//     fetches the picture once after the sync (the queue of card pictures, thumbnail-fetcher.ts: one at a time, with a
//     gap) and keeps the file in `<data>/publishing/pictures/`. When that address is too old, the queue asks yt-dlp for
//     the post's link, as it does for a reference card. The link is the stored analysis's (a sync or a restored backup
//     wrote it), so it goes to yt-dlp only as `normalizeDiscoveryUrl` rewrites it for the post's own platform (#2287).
// The answers of the metrics read carry only the same-origin address of the file. A picture whose post is in no channel
// of the analysis any more is deleted after the next sync.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { normalizeDiscoveryUrl } from "@fishcut/core/discovery";
import {
	checkedThumbnailAddress,
	isThumbnailPlatform,
} from "@fishcut/core/discovery/thumbnail-fetch";
import { truthy } from "@fishcut/core/kernel";
import type {
	ChannelAnalysisState,
	PublishingMetricsRead,
} from "@fishcut/core/publishing";
import { notFound } from "../errors.ts";
import { fileResponse } from "../files.ts";
import { atomicWriteFile } from "../storage.ts";
import type { ThumbnailFetcher } from "../thumbnail-fetcher.ts";

const FILE = /^([0-9a-f]{32})\.(?:png|jpg|webp)$/;
const ROUTE = "/api/publishing/pictures/";

/**
 * The post's page as yt-dlp may get it: the link rewritten by `normalizeDiscoveryUrl`, only when it is a page of the
 * post's own platform. Anything else (a host on the network, another service, no link) is undefined (#2287).
 */
function pageLink(platform: string, url: unknown): string | undefined {
	try {
		const page = normalizeDiscoveryUrl(url);
		return page.platform === platform ? page.url : undefined;
	} catch {
		return undefined;
	}
}

type Post = { platform: string; videoId: string };
const nameOf = (post: Post): string =>
	createHash("sha256")
		.update(`${post.platform}:${post.videoId}`)
		.digest("hex")
		.slice(0, 32);

export class PostPictures {
	/** `<data>/publishing/pictures`. */
	readonly dir: string;

	constructor(
		dataDir: string,
		readonly fetcher: Pick<ThumbnailFetcher, "request">,
	) {
		this.dir = join(dataDir, "publishing", "pictures");
	}

	/** The stored files by their post's name. */
	#stored(): Map<string, string> {
		let files: string[];
		try {
			files = readdirSync(this.dir);
		} catch {
			return new Map();
		}
		return new Map(
			files.flatMap((file) => {
				const name = FILE.exec(file)?.[1];
				return name ? [[name, file] as const] : [];
			}),
		);
	}

	/** Asks for the pictures a channel's posts do not have yet. Returns at once: the queue fetches them one by one. */
	fill(analysis: ChannelAnalysisState | null, channelId: string): void {
		const stored = this.#stored();
		const row = analysis?.channels.find((c) => c.channelId === channelId);
		// the newest first: they are what a person looks for
		const videos = [...(row?.videos ?? [])].sort((a, b) =>
			b.publishedAt.localeCompare(a.publishedAt),
		);
		for (const video of videos) {
			if (!isThumbnailPlatform(video.platform)) continue;
			const name = nameOf(video);
			if (stored.has(name)) continue;
			const address = checkedThumbnailAddress(
				video.platform,
				video.thumbnailUrl,
			);
			const link = pageLink(video.platform, video.url);
			if (!address && !link) continue;
			this.fetcher.request({
				key: `post:${name}`,
				platform: video.platform,
				...truthy({ address, link }),
				store: (bytes, extension) => {
					const path = join(this.dir, `${name}.${extension}`);
					if (!existsSync(path)) atomicWriteFile(path, bytes, 0o600);
					return true;
				},
			});
		}
	}

	/** Deletes the pictures of posts that no channel of the analysis lists. */
	sweep(analysis: ChannelAnalysisState | null): void {
		// no analysis is an unread file as much as an empty one: delete nothing
		if (!analysis) return;
		const keep = new Set(
			analysis.channels.flatMap((channel) => channel.videos.map(nameOf)),
		);
		for (const [name, file] of this.#stored())
			if (!keep.has(name)) rmSync(join(this.dir, file), { force: true });
	}

	/** The metrics read with each video's `picture`. */
	withPictures(model: PublishingMetricsRead): PublishingMetricsRead {
		const analysis = model.channel_analysis;
		if (!analysis) return model;
		const stored = this.#stored();
		return {
			...model,
			channel_analysis: {
				...analysis,
				channels: analysis.channels.map((channel) => ({
					...channel,
					videos: channel.videos.map((video) => {
						const file = stored.get(nameOf(video));
						const picture =
							video.platform === "youtube"
								? video.visibility !== "private" &&
									/^[\w-]{11}$/.test(video.videoId)
									? `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`
									: undefined
								: file && `${ROUTE}${file}`;
						return picture ? { ...video, picture } : video;
					}),
				})),
			},
		};
	}

	/** `GET /api/publishing/pictures/<file>`; undefined when the path is not one of them. */
	route(req: Request, parts: readonly string[]): Response | undefined {
		if (
			req.method !== "GET" ||
			parts.length !== 4 ||
			parts[0] !== "api" ||
			parts[1] !== "publishing" ||
			parts[2] !== "pictures"
		)
			return undefined;
		const file = parts[3] ?? "";
		const path = join(this.dir, file);
		if (!FILE.test(file) || !existsSync(path))
			throw notFound("This post has no picture file");
		return fileResponse(req, path, { cache: "private, max-age=86400" });
	}
}
