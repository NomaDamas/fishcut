// `publish join | apart | regroup` (#2686): which posts the 지표 page counts as one video. The daemon changes what it
// stores; no service is asked or told.
import { type DaemonClient, failure } from "./client.ts";
import type { PublishOptions } from "./publish.ts";
import type { Output } from "./review.ts";

const ACTIONS = {
	join: { posts: 2, usage: "publish join <post> <post>" },
	apart: { posts: 1, usage: "publish apart <post>" },
	regroup: { posts: 1, usage: "publish regroup <post>" },
} as const;

export type VideoAction = keyof typeof ACTIONS;

export const isVideoAction = (sub: string | undefined): sub is VideoAction =>
	sub !== undefined && Object.hasOwn(ACTIONS, sub);

/** A title is the service's text: it can hold terminal escapes. */
const printable = (text: string): string =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: this is the point, control characters are removed
	text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");

type VideoAnswer = {
	posts: { id: string; channel: string; title: string }[];
	already?: boolean;
	not_counted?: string[];
};

function heading(action: VideoAction, answer: VideoAnswer): string {
	if (!answer.posts.length)
		return "what was stored about this post is taken back; it is not in the metrics now";
	if (action === "apart") return "on its own now:";
	if (action === "regroup") return "grouped by project and title again:";
	return answer.already
		? "these were one video already; the link is kept, so a changed title does not part them:"
		: "one video now:";
}

export async function runVideoAction(
	action: VideoAction,
	posts: readonly string[],
	options: PublishOptions,
	client: Pick<DaemonClient, "requestOk">,
): Promise<Output> {
	const { usage, posts: count } = ACTIONS[action];
	if (
		posts.length !== count ||
		options.params ||
		options.file ||
		options.approve ||
		options.redirect ||
		options.name ||
		options.from ||
		options.dryRun ||
		options.wait
	)
		throw failure(
			"usage",
			`${usage}: a post is its address or its id (platform:videoId), and there are no options`,
			{ next: ["publish", "status"] },
		);
	const value = await client.requestOk("POST", "/api/publishing/videos", {
		action,
		posts,
	});
	const answer = value as unknown as VideoAnswer;
	return {
		value,
		human: [
			heading(action, answer),
			...answer.posts.map(
				(post) =>
					`  ${printable(post.id)}  ${printable(post.channel)}  ${printable(post.title)}`,
			),
			...(answer.not_counted?.length
				? [
						`not counted while private or unlisted: ${answer.not_counted.map(printable).join(", ")}`,
					]
				: []),
		].join("\n"),
	};
}
