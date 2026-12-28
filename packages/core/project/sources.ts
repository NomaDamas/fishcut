// Which videos a project came from (영상 출처, #2541), read from the document alone, so it lasts as long as the
// document does: through a daemon restart, a rename, a 프로젝트 묶음, a 언어판 and the removal of the template skill.
//   template   `template_snapshot.style.source_video`: the video the applied template skill was made from. Applying
//              another template replaces it with that template's, and a bundled template has none.
//   reference  every reference asset with a `source_url` (downloaded from a link, or added with its yt-dlp facts).
// A video page `normalizeDiscoveryUrl` knows (YouTube, Instagram, TikTok) goes by its video id. Any other link is listed
// as the 레퍼런스 보관함 lists it (`shelfLink`): https without tracking values; a short share link is not listed. Everything here is text from outside, so it is cleaned before a client shows it.
import { normalizeDiscoveryUrl } from "../discovery/index.ts";
import { shelfLink } from "../discovery/shelf.ts";
import { referenceAssets, type VideoDocument } from "../document/index.ts";
import type {
	ProjectSource,
	ProjectSourceRole,
} from "../protocol/project-source.ts";
import { readStyleSourceVideo, sourceLine } from "../templates/source-video.ts";

/** The canonical link and video id of a video page, or undefined for anything else. Never throws. */
export function videoPage(
	link: unknown,
): { url: string; video_id: string } | undefined {
	try {
		const page = normalizeDiscoveryUrl(link);
		return { url: page.url, video_id: `${page.platform}:${page.source_id}` };
	} catch {
		return undefined;
	}
}

/** A link a document says its video came from, as it holds it: of any service, not checked and not cleaned. */
export interface SourceLink {
	readonly role: ProjectSourceRole;
	readonly url: unknown;
	readonly title: unknown;
	readonly channel: unknown;
	/** A reference asset keeps no time of its own. */
	readonly recorded_at: string | null;
	/** The reference asset that holds the video; absent for the template's source. */
	readonly asset_id?: string;
}

/** The template's source first, then the references in the order they were added. */
export function sourceLinks(doc: VideoDocument): SourceLink[] {
	const video = readStyleSourceVideo(
		doc.template_snapshot?.style?.source_video,
	);
	return [
		...(video
			? [
					{
						role: "template" as const,
						url: video.url,
						title: video.title,
						channel: video.channel,
						recorded_at: video.recorded_at ?? null,
					},
				]
			: []),
		...referenceAssets(doc).map((asset) => ({
			role: "reference" as const,
			url: asset.props.source_url,
			title: asset.props.title,
			channel: asset.props.channel ?? asset.props.uploader,
			recorded_at: null,
			asset_id: asset.id,
		})),
	];
}

/** `sourceLinks` that can be shown, cleaned; one entry per video and role. `hash` is SHA-256 of a text, in hex. */
export function projectSources(
	doc: VideoDocument,
	hash: (text: string) => string,
): ProjectSource[] {
	const out: ProjectSource[] = [];
	const seen = new Set<string>();
	for (const from of sourceLinks(doc)) {
		const link = shelfLink(from.url, hash);
		if (!link || seen.has(`${from.role} ${link.id}`)) continue;
		seen.add(`${from.role} ${link.id}`);
		out.push({
			video_id: link.id,
			url: link.url,
			title: sourceLine(from.title) ?? null,
			channel: sourceLine(from.channel) ?? null,
			role: from.role,
			recorded_at: from.recorded_at,
		});
	}
	return out;
}

/** The first reference of the document that is this video, or null when it is not downloaded. */
export function referenceIdOfVideo(
	doc: VideoDocument,
	videoId: string,
): string | null {
	return (
		referenceAssets(doc).find(
			(asset) => videoPage(asset.props.source_url)?.video_id === videoId,
		)?.id ?? null
	);
}
