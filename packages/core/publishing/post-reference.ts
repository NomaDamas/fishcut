// Which post a person or a chat means (#2686): its id (`platform:videoId`) or its address. Not part of the report the
// web imports: it reads links with discovery's rules.
import { discoveryIdOfUrl, instagramPostOfPath } from "../discovery/index.ts";
import type { ChannelMetricVideo } from "./metrics-read.ts";

/** One address in one spelling: no scheme, no `www.`, no trailing slash, no tracking, and one path an Instagram post. */
function addressKey(address: string): string | undefined {
	let url: URL;
	try {
		url = new URL(address);
	} catch {
		return undefined;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
	const host = url.hostname.toLowerCase().replace(/^(www|m)\./, "");
	const path = url.pathname.replace(/\/+$/, "");
	if (host === "instagram.com") {
		const code = instagramPostOfPath(path)?.code;
		if (code) return `instagram.com/p/${code}`;
	}
	const video = path === "/watch" ? url.searchParams.get("v") : null;
	return video ? `${host}${path}?v=${video}` : `${host}${path}`;
}

/** The post `reference` names among `posts`, or undefined. */
export function findPost(
	posts: readonly ChannelMetricVideo[],
	reference: string,
): ChannelMetricVideo | undefined {
	const named = posts.find(
		(post) =>
			post.id === reference || `${post.platform}:${post.videoId}` === reference,
	);
	if (named) return named;
	const key = addressKey(reference);
	if (key === undefined) return undefined;
	// a public video page names the video itself, whatever address the service listed
	const video = discoveryIdOfUrl(reference);
	return (
		posts.find((post) => `${post.platform}:${post.videoId}` === video) ??
		posts.find(
			(post) =>
				post.url !== undefined &&
				(addressKey(post.url) === key ||
					(video !== undefined && discoveryIdOfUrl(post.url) === video)),
		)
	);
}
