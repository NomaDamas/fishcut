// A conversation of the start window that made a project of its own (#2725) while no panel may have been on it: what is
// typed for it goes with the project. 지표's picked videos (#2658) and 레퍼런스 찾기's attached posts (#2660) each keep
// their conversations under keys of their own.
import type { PiAgentState } from "@fishcut/core/agent";
import type { Inputs, WatchedTurn } from "@/widgets/ai-dock";

export function madeProject(
	turn: WatchedTurn,
	agent: PiAgentState | undefined,
	inputs: Inputs,
	/** Whose keys these are. */
	mine: (key: string) => boolean,
): { key: string; project: string } | undefined {
	const project = agent?.created_project_id;
	if (turn.projectId || !project) return undefined;
	const key = [...inputs].find(
		([, input]) => input.workspaceConversation === turn.conversationId,
	)?.[0];
	return key !== undefined && mine(key) ? { key, project } : undefined;
}
