// What a phone's pages share of the AI 작업실 (#2520). The app keeps it above the pages: words being typed, requests on their
// way, which conversation of a video is open and what Pi does over all videos go on while a person moves between them.
import {
	type Dispatch,
	type SetStateAction,
	useCallback,
	useMemo,
	useState,
} from "react";
import { useUnsentInput } from "@/shared/lib";
import { type AgentActivity, useAgentActivity } from "./agent-activity.ts";
import { type PiOverview, usePiOverview } from "./use-pi-overview.ts";
import { type Talks, useTalks } from "./use-talks.ts";
import {
	hasDraft,
	type Inputs,
	inputKeyOf,
	withoutProjects,
} from "./workspace-input.ts";

export interface PhoneAi {
	/** This device may use the AI 작업실 now. Nothing is asked of Pi while it may not. */
	allowed: boolean;
	inputs: Inputs;
	setInputs: Dispatch<SetStateAction<Inputs>>;
	activity: AgentActivity;
	talks: Talks;
	overview: PiOverview;
	/** The video the home's prompt is for, kept with the words: they must not go to another one after a visit. */
	target: string | undefined;
	aim(projectId: string | undefined): void;
	/** These videos have left the list: nothing is typed for them any more. */
	forget(projectIds: readonly string[]): void;
	/**
	 * The conversation a video opens on, as far as the lists know: the one Pi works or has answered in, the one with words
	 * the person has not sent, or the one used last.
	 */
	talkOf(projectId: string): { id: string | undefined } | undefined;
}

export function usePhoneAi({
	allowed,
	lists,
}: {
	allowed: boolean;
	/** A list of videos is on the screen, and this address may ask what Pi does over all of them. */
	lists: boolean;
}): PhoneAi {
	const [inputs, setInputs] = useState<Inputs>(new Map());
	useUnsentInput(hasDraft(inputs));
	const activity = useAgentActivity();
	const talks = useTalks();
	const overview = usePiOverview(allowed && lists);
	const [target, aim] = useState<string>();
	const forget = useCallback((ids: readonly string[]) => {
		aim((now) => (now !== undefined && ids.includes(now) ? undefined : now));
		setInputs((now) => withoutProjects(now, ids));
	}, []);
	const talkOf = useCallback(
		(projectId: string) => {
			const here = talks.of(projectId);
			const works = overview.activity.get(projectId)?.conversation_id;
			// words that wait in the conversation the person had open must not go out of sight, but for what the list tells of
			if (
				here &&
				!works &&
				!overview.answered.has(projectId) &&
				hasDraft(inputs, inputKeyOf(projectId, here.id))
			)
				return here;
			const id =
				works ??
				overview.conversations?.find((c) => c.project_id === projectId)?.id;
			return id === undefined
				? here
				: { id: id === "default" ? undefined : id };
		},
		[overview, talks, inputs],
	);
	return useMemo(
		() => ({
			allowed,
			inputs,
			setInputs,
			activity,
			talks,
			overview,
			target,
			aim,
			forget,
			talkOf,
		}),
		[allowed, inputs, activity, talks, overview, target, forget, talkOf],
	);
}
