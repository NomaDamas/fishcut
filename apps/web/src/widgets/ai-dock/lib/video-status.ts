// What a phone's list says under a video (#2520): one line, the most urgent thing first. The words carry the meaning; the
// colour the row gives them (`kind`) only repeats it.
import {
	agentName,
	type PiConversationSummary,
	type PiProjectActivity,
	piAgentActionLabel,
	splitRequest,
} from "@fishcut/core/agent";
import { agoText } from "@/shared/lib";
import { approvalCost, approvalWork } from "./approval-text.ts";

export type VideoStatusKind = "ask" | "work" | "answer" | "quiet";

export interface VideoStatus {
	kind: VideoStatusKind;
	text: string;
}

/** What the list knows of one video; every part may be missing. */
export interface VideoFacts {
	/** The turn there now. */
	activity?:
		| Pick<PiProjectActivity, "by" | "action" | "pending_approval">
		| undefined;
	/** The conversation that was used last. */
	talk?:
		| Partial<Pick<PiConversationSummary, "updated_at" | "last_message">>
		| undefined;
	/** Pi finished something this phone waited for, and the person has not opened the video since. */
	answered?: boolean;
	openedAt?: string | undefined;
}

/** The words of a request or of a Markdown answer, for a row that has room for one line of them. */
export const plainWords = (text: string): string =>
	splitRequest(text)
		.text.replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, "$1")
		.replace(/\*+|~~|`+/g, "")
		.replace(/(^|\s)(?:#{1,6}|[-+>])\s+/g, "$1")
		.replace(/\s+/g, " ")
		.trim();

export function videoStatus(
	{ activity, talk, answered = false, openedAt }: VideoFacts,
	now = new Date(),
): VideoStatus {
	const asks = activity?.pending_approval;
	if (asks)
		return {
			kind: "ask",
			text: `승인 기다림, ${approvalCost(asks) ?? approvalWork(asks)}`,
		};
	if (activity) {
		const works = `${agentName(activity.by)} 작업 중`;
		return {
			kind: "work",
			text:
				activity.action?.status === "running"
					? `${works}, ${piAgentActionLabel(activity.action)}`
					: works,
		};
	}
	const said = talk?.last_message;
	const words = said && plainWords(said.text);
	if (answered && said?.role === "assistant" && words)
		return { kind: "answer", text: `새 답, ${words}` };
	const when = agoText(talk?.updated_at ?? openedAt, now);
	return { kind: "quiet", text: [when, words].filter(Boolean).join(", ") };
}

const URGENCY: { readonly [kind in VideoStatusKind]: number } = {
	ask: 0,
	work: 1,
	answer: 2,
	quiet: 3,
};

/** `videos` with the ones that need the person first; each kind keeps the order it came in. */
export function urgentFirst<T extends { status: VideoStatus }>(
	videos: readonly T[],
): T[] {
	return videos
		.map((video, place) => ({ video, place }))
		.sort(
			(a, b) =>
				URGENCY[a.video.status.kind] - URGENCY[b.video.status.kind] ||
				a.place - b.place,
		)
		.map(({ video }) => video);
}
