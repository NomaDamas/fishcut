import type { PiAgentState, PiThinkingLevel } from "@fishcut/core/agent";
import { filesOnTheirWay, type PromptFile } from "./prompt-files.ts";
import { insertSkill } from "./skill-mention.ts";

export interface AgentWorkspaceInput {
	workspaceConversation?: string;
	draft: string;
	/** The photos and videos that go with the draft (a phone's prompt; the dock's name theirs in the draft itself). */
	files?: readonly PromptFile[];
	importing?: boolean;
	model?: string | null | undefined;
	thinkingLevel?: PiThinkingLevel | null | undefined;
	error?: string;
	/** Restorable only until the composer is edited after submission. */
	sent?: string;
	/** The files that went, or are going, with `sent`. */
	sentFiles?: readonly PromptFile[];
}

export type Inputs = Map<string | undefined, AgentWorkspaceInput>;

export const EMPTY_INPUT: AgentWorkspaceInput = { draft: "" };

/** Changes one conversation's input from what it is at that moment. */
export type UpdateInput = (
	key: string | undefined,
	update: (current: AgentWorkspaceInput) => AgentWorkspaceInput,
) => void;

/** The key of a conversation's input: a project's first conversation is under the project's own id. */
export const inputKeyOf = (
	projectId: string | undefined,
	conversationId: string | undefined,
): string | undefined =>
	projectId && conversationId
		? JSON.stringify([projectId, conversationId])
		: projectId;

/** The key of a video a phone began that is still a conversation (#2520): each keeps its own words. */
export const startedKeyOf = (conversationId: string): string =>
	JSON.stringify([null, conversationId]);

/** The key of the conversation about a video picked on 지표 (#2658): each video, named by one of its posts, has its own. */
export const pickedKeyOf = (postId: string): string =>
	JSON.stringify(["post", postId]);
export const isPickedKey = (key: string): boolean => key.startsWith('["post",');

/** The key of the conversation about a post attached on 레퍼런스 찾기 (#2660): each post has its own. */
export const attachedKeyOf = (rowId: string): string =>
	JSON.stringify(["reference", rowId]);
export const isAttachedKey = (key: string): boolean =>
	key.startsWith('["reference",');

/** Without what was typed for these projects: they have left the list, and nothing sends it any more. */
export function withoutProjects(
	inputs: Inputs,
	ids: readonly string[],
): Inputs {
	const next = new Map(inputs);
	for (const key of inputs.keys()) {
		const project = projectOfKey(key);
		if (project !== undefined && ids.includes(project)) next.delete(key);
	}
	return next.size === inputs.size ? inputs : next;
}

/** The project of `inputKeyOf`; undefined is a conversation that has none yet (`startedKeyOf`, the dock's new one). */
function projectOfKey(key: string | undefined): string | undefined {
	return key?.startsWith("[") ? (JSON.parse(key)[0] ?? undefined) : key;
}

/**
 * Whether files of a request to any conversation of this project are still on their way; for undefined, to any that has no
 * project yet. The project takes no other prompt until they are there, and a screen says why.
 */
export const filesGoTo = (
	inputs: Inputs,
	projectId: string | undefined,
): boolean =>
	Array.from(inputs).some(
		([key, input]) =>
			projectOfKey(key) === projectId && filesOnTheirWay(input) !== undefined,
	);

/**
 * Whether any conversation, or this one, has text the person typed and did not send, or files it does not have yet (a page
 * reload would lose them, #2509).
 */
export const hasDraft = (inputs: Inputs, only?: string): boolean =>
	Array.from(inputs).some(
		([key, { draft, files, sentFiles }]) =>
			(only === undefined || key === only) &&
			(draft.trim() !== "" ||
				!!files?.length ||
				!!sentFiles?.some((one) => !one.assetId)),
	);

/**
 * The sent text back in the composer, before a draft that was there: a phone's home sends to a video whose own page may
 * hold another one (#2520).
 */
export const withSentBack = ({
	draft,
	sent,
}: Pick<AgentWorkspaceInput, "draft" | "sent">): string =>
	[sent, draft].filter(Boolean).join("\n");

/**
 * The composer's draft once a turn has ended. A turn that ended with an error gives the sent text back so it can be
 * sent again, except when it had already created a project: the daemon carries that request on in the project
 * (#2241), and a refilled draft that `handoffInput` moves there would send the same request a second time.
 */
export function draftAfterTurn(
	input: Pick<AgentWorkspaceInput, "draft" | "sent">,
	agent: Pick<PiAgentState, "error" | "created_project_id">,
): string {
	return agent.error && !agent.created_project_id
		? withSentBack(input)
		: input.draft;
}

/** The composer's draft once the person has stopped Pi: what was sent comes back, unless they have typed on since. */
export const draftAfterStop = ({
	draft,
	sent = "",
}: Pick<AgentWorkspaceInput, "draft" | "sent">): string => draft || sent;

/** The input once its prompt is over, with this draft: where the sent words are back in it, their files are back too. */
export function afterSent(
	input: AgentWorkspaceInput,
	draft: string,
): AgentWorkspaceInput {
	const { sentFiles = [], files = [] } = input;
	return {
		...input,
		draft,
		files: draft === input.draft ? input.files : [...sentFiles, ...files],
		sent: undefined,
		sentFiles: undefined,
	};
}

/** What was typed, added and chosen under `from` goes on under `to`, after what is there; its conversation stays behind. */
export function moveInput(current: Inputs, from: string, to: string): Inputs {
	const held = current.get(from);
	if (!held) return current;
	const next = new Map(current);
	const { workspaceConversation: _thread, ...input } = held;
	next.delete(from);
	const there = next.get(to);
	const files = [...(there?.files ?? []), ...(input.files ?? [])];
	next.set(
		to,
		there
			? {
					...there,
					draft: [there.draft, input.draft].filter(Boolean).join("\n"),
					...(files.length > 0 ? { files } : {}),
				}
			: input,
	);
	return next;
}

/** A begun video has its project: what was typed and added for it and not sent goes on in the video's own prompt. */
export const handoffStarted = (
	current: Inputs,
	conversationId: string,
	projectId: string,
): Inputs => moveInput(current, startedKeyOf(conversationId), projectId);

// Polling resumes after navigation. The target may already have a new draft.
// Treat both inputs as owned by their conversation; completion is idempotent.
// The conversation that made the project is the start window's own, 영상 분석's (#2542) or a picked video's (#2658): it is
// found by its thread, and what is typed there next starts a new one.
export function handoffInput(
	current: Inputs,
	thread: string,
	createdId: string,
): Inputs {
	const from = [...current].find(
		([, input]) => input.workspaceConversation === thread,
	);
	if (!from) return current;
	const [key, held] = from;
	const next = new Map(current);
	const { workspaceConversation: _thread, ...input } = held;
	if (!next.has(createdId)) {
		next.set(createdId, input);
		next.delete(key);
	} else if (input.draft || input.importing || input.sent || input.error) {
		next.set(key, input);
	} else next.delete(key);
	return next;
}

/** The home's start prompt with a skill chosen in front of what is already written there ("이 템플릿으로 새 영상", #2542). */
export function withStartSkill(current: Inputs, skill: string): Inputs {
	const home = current.get(undefined) ?? { draft: "" };
	if (home.draft.startsWith(`@${skill} `)) return current;
	const { draft } = insertSkill(home.draft, { start: 0, end: 0 }, skill);
	return new Map(current).set(undefined, { ...home, draft, sent: undefined });
}

/** Without the conversation (and its last error) a slot was in, and with the words not sent yet: 영상 분석's 새 분석 (#2542). */
export function withoutConversation(current: Inputs, slot: string): Inputs {
	const input = current.get(slot);
	if (!input) return current;
	const next = new Map(current);
	const { draft, model, thinkingLevel } = input;
	if (draft) next.set(slot, { draft, model, thinkingLevel });
	else next.delete(slot);
	return next;
}
