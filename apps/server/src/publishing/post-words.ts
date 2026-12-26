// GET /api/publishing/words?post=<post>... (#2876): for each post, the words on the picture of the project it was
// published from, which `publish report --video` adds to its answer. The document is read as it is now, the daemon's own
// when the project is open; no project is opened and nothing is written. The answer never holds a folder. The socket
// only: the CLI and the chat through it ask, no screen does.
import type { Json } from "@fishcut/core/kernel";
import { type PostPictureWords, pictureWords } from "@fishcut/core/project";
import type { Publisher } from "@fishcut/core/publishing";
import { ApiError, apiError, badParams } from "../errors.ts";
import type { ProjectRegistry } from "../projects.ts";
import { readProjectDocument } from "../style-references.ts";
import { postProjectFolder } from "./publishing.ts";

/** The folder a Fishcut project published `post` from, as a 새 판 by post finds it; undefined when none did. */
function folderOf(
	publisher: Publisher,
	projects: ProjectRegistry,
	post: string,
): string | undefined {
	try {
		return postProjectFolder(publisher, projects.list(), post);
	} catch (error) {
		if (
			error instanceof ApiError &&
			error.body.code === "edition_post_without_project"
		)
			return undefined;
		throw error;
	}
}

function wordsOf(
	publisher: Publisher,
	projects: ProjectRegistry,
	post: string,
): PostPictureWords {
	const folder = folderOf(publisher, projects, post);
	if (folder === undefined)
		return { none: "not_published_from_a_fishcut_project" };
	const read = readProjectDocument(projects, folder);
	if (!read.ok) return { none: "project_unreadable" };
	const { lines, left_out } = pictureWords(read.doc);
	if (!lines.length) return { none: "no_text_segments" };
	return { lines, ...(left_out ? { left_out } : {}) };
}

export function postWordsRoute(
	method: string,
	parts: readonly string[],
	query: URLSearchParams,
	publisher: Publisher,
	projects: ProjectRegistry,
	local: boolean,
): Json | undefined {
	if (method !== "GET" || parts.join("/") !== "api/publishing/words")
		return undefined;
	if (!local)
		throw apiError(
			403,
			"socket_only",
			"a post's words are only given on the Unix socket",
		);
	const posts = query.getAll("post");
	if (!posts.length || !posts.every(Boolean))
		throw badParams(
			"post is required, once for each post: its id (platform:videoId) or its address",
		);
	// the posts of one video mostly share their words, which are then given once
	const given = new Map<string, string>();
	return {
		ok: true,
		posts: posts.map((id) => {
			let words = wordsOf(publisher, projects, id);
			if ("lines" in words) {
				const key = JSON.stringify(words);
				const first = given.get(key);
				if (first === undefined) given.set(key, id);
				else words = { same_as: first };
			}
			return { id, picture_words: words };
		}),
	};
}
