// The mark of a post that is gone from its channel (단어장 「지움」, #2792): its word and what it means. It says nothing
// about the numbers, which count the post as any other.

export const REMOVED_HINT =
	"채널 목록에 없는 게시물입니다. 지웠거나, 보관했거나, 비공개로 바꿨습니다.";

export const REMOVED_WORD = "지움";

/** 지움 when every one of `posts` is gone, 지움 N개 when some are, nothing when none is. */
export function removedWords(
	posts: readonly { removed?: true }[],
): string | undefined {
	const gone = posts.filter((post) => post.removed).length;
	if (!gone) return undefined;
	return gone === posts.length ? REMOVED_WORD : `${REMOVED_WORD} ${gone}개`;
}
