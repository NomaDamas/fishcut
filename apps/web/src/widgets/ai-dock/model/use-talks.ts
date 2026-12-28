// Which conversation of each video a phone shows (#2520). A video can have several, and the Mac may have gone on in one the
// phone has never opened: a page opens the one Pi works in, or the one used last, and stays in it until the person picks
// another. The daemon calls a video's first conversation "default"; the requests leave that name out.
import { useCallback, useEffect, useMemo, useState } from "react";
import { daemon } from "@/shared/api";

const FIRST = "default";

export interface Talks {
	/** The conversation a video's page shows: undefined while nobody knows which. */
	of(projectId: string): { id: string | undefined } | undefined;
	open(projectId: string, conversationId: string): void;
}

export function useTalks(): Talks {
	const [open, setOpen] = useState<ReadonlyMap<string, string>>(new Map());
	const choose = useCallback((projectId: string, conversationId: string) => {
		setOpen((current) =>
			current.get(projectId) === conversationId
				? current
				: new Map(current).set(projectId, conversationId),
		);
	}, []);
	return useMemo(
		() => ({
			of: (projectId) => {
				const id = open.get(projectId);
				return id === undefined
					? undefined
					: { id: id === FIRST ? undefined : id };
			},
			open: choose,
		}),
		[open, choose],
	);
}

/** The conversation of a page that was opened without one: the video's last used, asked once. */
export function useTalkOf(
	talks: Talks,
	projectId: string,
	enabled: boolean,
): { id: string | undefined } | undefined {
	const known = talks.of(projectId);
	const missing = enabled && known === undefined;
	const { open } = talks;
	useEffect(() => {
		if (!missing) return;
		let live = true;
		daemon.agentConversations(projectId).then(
			({ conversations }) => {
				if (live) open(projectId, conversations[0]?.id ?? FIRST);
			},
			// the first conversation is always there, and its own read says what is wrong
			() => {
				if (live) open(projectId, FIRST);
			},
		);
		return () => {
			live = false;
		};
	}, [missing, projectId, open]);
	return known;
}
