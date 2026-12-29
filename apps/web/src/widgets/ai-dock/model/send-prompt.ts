// One prompt on its way to Pi. What comes of it is written into the inputs the app keeps, never into the screen that
// sent it: a person closes the dock, or a phone moves from its home to the video's page, while the request goes on.
import { type PiAgentState, withRequestFiles } from "@fishcut/core/agent";
import { daemon, type PromptAbout } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import type { AgentActivity } from "./agent-activity.ts";
import { importFile } from "./attach-media.ts";
import { type PromptFile, sendFiles } from "./prompt-files.ts";
import {
	type AgentWorkspaceInput,
	afterSent,
	draftAfterTurn,
	type UpdateInput,
	withSentBack,
} from "./workspace-input.ts";

export interface PromptRequest {
	/** The video the prompt is about; undefined is a conversation that makes its project. */
	projectId: string | undefined;
	/** The conversation it goes on in; undefined is the project's first one, or a new one without a project (the dock). */
	conversation: string | undefined;
	/** The input of that conversation: what comes of the prompt is written there. */
	inputKey: string | undefined;
	/** The name a conversation without a project is claimed under (`AiDockProps.slot`). */
	slot?: string | undefined;
	updateInput: UpdateInput;
	text: string;
	/** They go before the words, which name them. */
	files?: readonly PromptFile[] | undefined;
	/** A paired phone's port: its upload registers the asset by itself. */
	phonePort?: boolean;
	/** The model and the 추론 강도 of this prompt; undefined keeps the conversation's. */
	model: AgentWorkspaceInput["model"];
	thinkingLevel: AgentWorkspaceInput["thinkingLevel"];
	/** What a start window's conversation is about (#2658, #2660); a project's conversation takes none. */
	about?: PromptAbout | undefined;
	/** The words were typed somewhere else (a phone's home): what the conversation's own prompt holds stays. */
	keepDraft?: boolean;
	/**
	 * The screen shows neither the 권한 모드 nor a permission request (#2572): the daemon declines at once what would ask,
	 * and a conversation that starts here is in the default mode, since a YOLO that is on is always shown.
	 */
	unattended?: boolean | undefined;
	activity: AgentActivity;
	/** The daemon took the prompt into this conversation: heard also when the screen that sent it is gone. */
	onTurn?(conversationId: string): void;
}

/**
 * Sends the text and answers at once whether it went. False is a second press: the conversation, or another one of its
 * project, has a request in flight, also one that a screen that is gone sent (`activity` is app-wide).
 */
export function sendPrompt({
	projectId,
	conversation,
	inputKey,
	slot,
	updateInput,
	text,
	files = [],
	phonePort = false,
	model,
	thinkingLevel,
	about,
	keepDraft = false,
	unattended,
	activity,
	onTurn,
}: PromptRequest): boolean {
	if (!activity.begin(projectId ?? slot, inputKey)) return false;
	updateInput(inputKey, (current) => ({
		...current,
		...(keepDraft ? {} : { draft: "", files: undefined }),
		sent: text,
		sentFiles: files.length > 0 ? files : undefined,
		// words that come back are sent again to the model they were for
		model: model === undefined ? current.model : model,
		thinkingLevel:
			thinkingLevel === undefined ? current.thinkingLevel : thinkingLevel,
		error: undefined,
	}));
	const run = async () => {
		let accepted: PiAgentState | undefined;
		let error: string | undefined;
		try {
			let target = conversation;
			if (!projectId && !target) {
				const { agent: made } = await daemon.newAgentConversation(undefined);
				target = made.conversation_id;
				if (!target) throw new Error("새 대화를 열 수 없습니다.");
				// kept only once its mode is set: words that come back start another one. No mode told, none to set
				if (unattended && made.permission_mode !== undefined)
					await daemon.setPermissionMode(undefined, "default", target);
				const workspaceConversation = target;
				updateInput(inputKey, (current) => ({
					...current,
					workspaceConversation,
				}));
			}
			const thread = target ?? "default";
			const named = await sendFiles(
				inputKey,
				files,
				(file, signal) =>
					projectId
						? importFile({ projectId, file, phonePort, signal })
						: daemon.sendRequestFile(thread, file, signal),
				(sentFiles) =>
					updateInput(inputKey, (current) => ({ ...current, sentFiles })),
			);
			if (!named) return;
			const answer = await daemon.promptAgent(
				projectId,
				withRequestFiles(text.trim(), named),
				model,
				target,
				thinkingLevel,
				unattended,
				about,
			);
			accepted = answer.agent;
			if (accepted.conversation_id) onTurn?.(accepted.conversation_id);
		} catch (failure) {
			error = errorMessage(failure);
		} finally {
			updateInput(inputKey, (current) => {
				const draft = accepted
					? draftAfterTurn(current, accepted)
					: withSentBack(current);
				return {
					...(accepted?.running
						? { ...current, draft }
						: afterSent(current, draft)),
					model:
						accepted && current.model === model ? undefined : current.model,
					thinkingLevel:
						accepted && current.thinkingLevel === thinkingLevel
							? undefined
							: current.thinkingLevel,
					error,
				};
			});
			activity.end(inputKey, accepted);
		}
	};
	void run();
	return true;
}
