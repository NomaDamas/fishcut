// The first words of 영상 분석 (#2542): they start an analysis, whose conversation takes them, or they are an ordinary
// prompt to a conversation of the view's own. What comes of them is written into the app's inputs, so it goes on when the
// page has moved to that conversation.
import { errorMessage } from "@/shared/lib";
import { type PromptRequest, sendPrompt } from "./send-prompt.ts";
import { EMPTY_INPUT, inputKeyOf, withSentBack } from "./workspace-input.ts";

/** What the first words started, and whether they are sent there, kept in its prompt or dropped; nothing: a prompt. */
export type StartWords = (
	text: string,
) => Promise<
	{ projectId: string; words: "send" | "keep" | "drop" } | undefined
>;

interface FirstWords
	extends Pick<
		PromptRequest,
		| "conversation"
		| "slot"
		| "model"
		| "thinkingLevel"
		| "updateInput"
		| "activity"
	> {
	start: StartWords;
	/** The prompt as it was typed. */
	draft: string;
	/** The conversation that is shown of a project. */
	conversationOf(projectId: string): string | undefined;
	/** The page goes on in this project. */
	onProject?: ((id: string) => void) | undefined;
}

/** False as in `sendPrompt`: this conversation has a request in flight. */
export function sendFirstWords({
	start,
	draft,
	conversation,
	slot,
	model,
	thinkingLevel,
	updateInput,
	activity,
	conversationOf,
	onProject,
}: FirstWords): boolean {
	const text = draft.trim();
	if (!activity.begin(slot, slot)) return false;
	updateInput(slot, (current) => ({
		...current,
		draft: "",
		sent: draft,
		error: undefined,
	}));
	const words = {
		text,
		model,
		thinkingLevel,
		keepDraft: true,
		updateInput,
		activity,
	};
	const run = async () => {
		let started: Awaited<ReturnType<StartWords>>;
		try {
			started = await start(text);
		} catch (error) {
			updateInput(slot, (current) => ({
				...current,
				draft: withSentBack(current),
				sent: undefined,
				error: errorMessage(error),
			}));
			return;
		} finally {
			activity.end(slot);
		}
		if (!started) {
			// 영상 분석 shows no 권한 모드 and no permission request
			sendPrompt({
				...words,
				projectId: undefined,
				conversation,
				inputKey: slot,
				slot,
				unattended: true,
			});
			return;
		}
		// the words go on in the project, under its own prompt and claim; this conversation is a new one again
		const { projectId: id, words: then } = started;
		const shown = conversationOf(id);
		const key = inputKeyOf(id, shown);
		updateInput(slot, () => EMPTY_INPUT);
		if (then === "send")
			sendPrompt({
				...words,
				projectId: id,
				conversation: shown,
				inputKey: key,
			});
		else if (then === "keep")
			updateInput(key, (current) => ({
				...current,
				draft: current.draft || text,
			}));
		onProject?.(id);
	};
	void run();
	return true;
}
