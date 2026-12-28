// The prompt of a phone's home (#2520): the words are for a new video, or for one that is there. They and the files beside
// them (#2718) have a place of their own in the app's inputs, so choosing another video keeps them; what comes of a sent
// prompt is written into the input of the conversation it went to, whose page the person goes to at once.
import type { PiProjectActivity } from "@fishcut/core/agent";
import { useEffect, useRef } from "react";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { sendPrompt } from "./send-prompt.ts";
import {
	useConversation,
	useReadAgain,
	useUpdateInput,
} from "./use-conversation.ts";
import type { PhoneAi } from "./use-phone-ai.ts";
import { rememberStarted } from "./use-started-videos.ts";
import { useTalkOf } from "./use-talks.ts";
import {
	type AgentWorkspaceInput,
	filesGoTo,
	inputKeyOf,
	startedKeyOf,
} from "./workspace-input.ts";

const HOME_KEY = "phone-home";

export interface HomePromptOptions {
	/** The video the words are for; undefined is a new one. */
	target: string | undefined;
	/** The page is on a paired phone's port. */
	phonePort: boolean;
	/** The words went to a video: its page shows what comes of them. */
	onVideo(projectId: string): void;
	/** The words begin a new video in this conversation; absent where none can start. */
	onNew: ((conversationId: string) => void) | undefined;
}

export function useHomePrompt(
	ai: PhoneAi,
	{ target, phonePort, onVideo, onNew }: HomePromptOptions,
) {
	const { allowed, activity, overview, talks } = ai;
	const talk = useConversation({
		projectId: undefined,
		conversationId: undefined,
		inputKey: HOME_KEY,
		// the list of models alone is read here
		startsVideo: allowed,
		workspacePhone: phonePort,
		inputs: ai.inputs,
		setInputs: ai.setInputs,
		activity,
	});
	useReadAgain(talk);
	const updateInput = useUpdateInput(ai.setInputs);
	const here = useRef(true);
	useEffect(() => {
		here.current = true;
		return () => {
			here.current = false;
		};
	}, []);
	const listed = target === undefined ? undefined : ai.talkOf(target);
	useTalkOf(talks, target ?? "", allowed && target !== undefined && !listed);
	const { draft, files, model, thinkingLevel } = talk.input;
	const working: PiProjectActivity | undefined =
		target === undefined ? undefined : overview.activity.get(target);
	const free =
		!activity.busy(target) && !working && (target === undefined || !!listed);

	/** The prompt without what was sent; words and files that came while that was on its way stay. */
	const emptied = (current: AgentWorkspaceInput): AgentWorkspaceInput => ({
		draft: current.draft === draft ? "" : current.draft,
		files: current.files?.filter((one) => !files?.includes(one)),
	});
	/**
	 * A new video: its conversation first, so that the words stay in this prompt until there is one to keep them. From then
	 * on they are that conversation's, and the phone knows the video, also when the person has gone to another page.
	 */
	const begin = async () => {
		if (!activity.begin(undefined, HOME_KEY)) return;
		updateInput(HOME_KEY, (current) => ({ ...current, error: undefined }));
		let conversation: string | undefined;
		try {
			const { agent } = await daemon.newAgentConversation(undefined);
			conversation = agent.conversation_id;
			if (!conversation) throw new Error("새 대화를 열 수 없습니다.");
		} catch (failure) {
			const error = errorMessage(failure);
			updateInput(HOME_KEY, (current) => ({ ...current, error }));
			return;
		} finally {
			activity.end(HOME_KEY);
		}
		rememberStarted(conversation);
		sendPrompt({
			projectId: undefined,
			conversation,
			inputKey: startedKeyOf(conversation),
			updateInput,
			text: draft,
			files,
			model,
			thinkingLevel,
			activity,
		});
		updateInput(HOME_KEY, emptied);
		if (here.current) onNew?.(conversation);
	};
	/** The words are for a video that is there: they go into the conversation its page opens on. */
	const ask = (projectId: string) => {
		const conversation = listed?.id;
		talks.open(projectId, conversation ?? "default");
		const sent = sendPrompt({
			projectId,
			conversation,
			inputKey: inputKeyOf(projectId, conversation),
			updateInput,
			text: draft,
			files,
			phonePort,
			model,
			thinkingLevel,
			keepDraft: true,
			activity,
		});
		if (!sent) return;
		updateInput(HOME_KEY, emptied);
		// the next words begin as the home does, not in that video
		ai.aim(undefined);
		onVideo(projectId);
	};
	return {
		talk,
		/** Pi's turn in the chosen video, which takes no other prompt until it ends. */
		working,
		/** Files of a request that went before are on their way to the chosen video, or to another new one. */
		filesAhead: filesGoTo(ai.inputs, target),
		ready:
			allowed && free && !!talk.modelId && !talk.tooLong && draft.trim() !== "",
		send(): void {
			if (target !== undefined) ask(target);
			else if (onNew) void begin();
		},
	};
}
