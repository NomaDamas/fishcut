// What a person put together or took apart on the 지표 page (glossary 게시물 잇기와 떼기, #2686). The page groups posts
// into videos by their project and their title (metrics-report.ts); these hand-made links are added to that, and a post
// taken apart keeps only them. The cell holds post ids, never a folder. Pure: the web imports it through the report.

export type VideoGroups = {
	/** Posts a person said are one video: each list is one video's, and no post is in two. */
	readonly joined: readonly (readonly string[])[];
	/** Posts that no project and no title joins any more. */
	readonly apart: readonly string[];
};

export const NO_VIDEO_GROUPS: VideoGroups = { joined: [], apart: [] };

const texts = (value: unknown): boolean =>
	Array.isArray(value) && value.every((item) => typeof item === "string");

/** A saved cell is these two lists, or absent. Anything else is a broken file: writing over it would lose the links. */
export function validVideoGroups(value: unknown): boolean {
	if (value === undefined) return true;
	if (typeof value !== "object" || value === null) return false;
	const cell = value as Partial<VideoGroups>;
	return (
		Array.isArray(cell.joined) && cell.joined.every(texts) && texts(cell.apart)
	);
}

/** The groups without `id`. A group of one joins nothing, so it goes. */
const without = (groups: VideoGroups, id: string): string[][] =>
	groups.joined.flatMap((group) => {
		const rest = group.filter((post) => post !== id);
		return rest.length > 1 ? [rest] : [];
	});

/** `a` and `b` are one video: the groups they were in become one. A post that was taken apart stays apart. */
export function joinPosts(
	groups: VideoGroups,
	a: string,
	b: string,
): VideoGroups {
	const theirs = groups.joined.filter((g) => g.includes(a) || g.includes(b));
	return {
		joined: [
			...groups.joined.filter((g) => !theirs.includes(g)),
			[...new Set([...theirs.flat(), a, b])],
		],
		apart: groups.apart,
	};
}

/** `id` leaves its hand-made group (the others stay together) and takes no project or title link from now on. */
export function detachPost(groups: VideoGroups, id: string): VideoGroups {
	return {
		joined: without(groups, id),
		apart: [...groups.apart.filter((post) => post !== id), id],
	};
}

/** Everything done to `id` by hand is taken back: it groups by its project and title again. */
export function regroupPost(groups: VideoGroups, id: string): VideoGroups {
	return {
		joined: without(groups, id),
		apart: groups.apart.filter((post) => post !== id),
	};
}

/**
 * The cell as an answer carries it: only posts in `shown` (a withheld channel's posts are not named, #336), and only
 * what still changes the grouping. Undefined when nothing does, so such an answer has no cell.
 */
export function shownVideoGroups(
	groups: VideoGroups,
	shown: ReadonlySet<string>,
): VideoGroups | undefined {
	const joined = groups.joined.flatMap((group) => {
		const rest = group.filter((id) => shown.has(id));
		return rest.length > 1 ? [rest] : [];
	});
	const apart = groups.apart.filter((id) => shown.has(id));
	return joined.length || apart.length ? { joined, apart } : undefined;
}
