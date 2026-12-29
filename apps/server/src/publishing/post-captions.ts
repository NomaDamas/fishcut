// GET /api/publishing/captions?post=<post> (#2865): the captions of the project a post was published from, with the
// seconds each one stands, for a screen that shows what was on the picture at a second of the posted video. As the open
// by post (#2793) it is for this computer alone (its window and the socket). The document is read as it is now, the
// daemon's own when the project is open; nothing is opened, listed or written, and the answer never holds a folder.
import type { Json } from "@fishcut/core/kernel";
import { type PostCaptions, videoCaptions } from "@fishcut/core/project";
import type { Publisher } from "@fishcut/core/publishing";
import { badParams } from "../errors.ts";
import type { ProjectRegistry } from "../projects.ts";
import { remoteForbidden } from "../remote-access.ts";
import { readProjectDocument } from "../style-references.ts";
import { folderOfPost, postNamed } from "./publishing.ts";

function captionsOf(
	publisher: Publisher,
	projects: ProjectRegistry,
	post: ReturnType<typeof postNamed>,
): PostCaptions {
	const folder = folderOfPost(publisher, post);
	if (folder === undefined)
		return { none: "not_published_from_a_fishcut_project" };
	const read = readProjectDocument(projects, folder);
	if (!read.ok) return { none: "project_unreadable" };
	return videoCaptions(read.doc, post.durationSeconds);
}

export function postCaptionsRoute(
	method: string,
	parts: readonly string[],
	query: URLSearchParams,
	publisher: Publisher,
	projects: ProjectRegistry,
	thisComputer: boolean,
): Json | undefined {
	if (method !== "GET" || parts.join("/") !== "api/publishing/captions")
		return undefined;
	if (!thisComputer) throw remoteForbidden("a post's captions");
	const [post, ...more] = query.getAll("post");
	if (!post || more.length)
		throw badParams(
			"post is required, once: its id (platform:videoId) or its address",
		);
	const found = postNamed(publisher, projects.list(), post);
	return {
		ok: true,
		post: `${found.platform}:${found.videoId}`,
		...captionsOf(publisher, projects, found),
	};
}
