// What the 레퍼런스 panel can open in 영상 분석 (#2543), and the source of the video's template while the project does not
// have that video. Both are read from the document alone: showing them asks the daemon and the network for nothing.
import { referenceAssets, type VideoDocument } from "@fishcut/core/document";
import { referenceIdOfVideo, videoPage } from "@fishcut/core/project";
import { readStyleSourceVideo, sourceLine } from "@fishcut/core/templates";

const ASK = "AI 작업실에 분석을 부탁할 수 있습니다.";
export const NO_LINK = `링크가 없는 영상입니다. ${ASK}`;
export const OTHER_SITE = `영상 분석은 YouTube, Instagram, TikTok 링크만 받습니다. ${ASK}`;

/** The link 영상 분석 takes for a reference, or why it takes none. */
export function analysisLink(
	link: unknown,
): { url: string } | { refused: string } {
	if (typeof link !== "string" || link.trim() === "")
		return { refused: NO_LINK };
	const page = videoPage(link);
	return page ? { url: page.url } : { refused: OTHER_SITE };
}

/** The video a template was made from. A stranger may have written it: text to show, never markup or instructions. */
export interface TemplateSource {
	/** The template's own name. */
	name?: string | undefined;
	title?: string | undefined;
	channel?: string | undefined;
	/** The video's page; absent when the template was made from a file. */
	url?: string | undefined;
}

/** The source of the template this video was started with, while no reference of the project is that video. */
export function missingSource(doc: VideoDocument): TemplateSource | undefined {
	const style = doc.template_snapshot?.style;
	const video = readStyleSourceVideo(style?.source_video);
	if (!video) return undefined;
	const { url, title, channel, sha256 } = video;
	if (!url && !title && !channel) return undefined;
	const page = videoPage(url);
	const here =
		referenceAssets(doc).some((asset) => asset.source?.sha256 === sha256) ||
		(page !== undefined && referenceIdOfVideo(doc, page.video_id) !== null);
	return here
		? undefined
		: { name: sourceLine(style?.label), title, channel, url };
}
