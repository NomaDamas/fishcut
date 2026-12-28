// The turns a page waits for although no panel may be reading them (#2658): on 지표 a person goes from one video to
// another while Pi answers about the first, and the numbers are read again when that answer ends.
import type { PiAgentState } from "@fishcut/core/agent";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DaemonError, daemon } from "@/shared/api";

const POLL_MS = 800;

export interface WatchedTurn {
	/** Undefined is a conversation of the start window. */
	projectId: string | undefined;
	conversationId: string;
}

/**
 * `watch` takes a turn that was started or seen running; `onEnd` is called once when it no longer runs, with the
 * conversation as it ended (undefined: the daemon has it no more).
 */
export function useTurnWatch(
	onEnd: (turn: WatchedTurn, agent: PiAgentState | undefined) => void,
) {
	const [turns, setTurns] = useState<readonly WatchedTurn[]>([]);
	const ended = useRef(onEnd);
	ended.current = onEnd;
	const watch = useCallback(
		(projectId: string | undefined, conversationId: string) =>
			setTurns((current) =>
				current.some(
					(turn) =>
						turn.projectId === projectId &&
						turn.conversationId === conversationId,
				)
					? current
					: [...current, { projectId, conversationId }],
			),
		[],
	);
	useEffect(() => {
		if (turns.length === 0) return;
		let live = true;
		let timer: ReturnType<typeof setTimeout>;
		const read = async () => {
			const looks = await Promise.all(
				turns.map(async (turn) => {
					try {
						const { agent } = await daemon.getAgent(
							turn.projectId,
							turn.conversationId,
						);
						return agent.running ? undefined : { turn, agent };
					} catch (error) {
						// a conversation or a project that is gone has no turn; any other failure says nothing about it
						return error instanceof DaemonError &&
							[400, 404].includes(error.status)
							? { turn, agent: undefined }
							: undefined;
					}
				}),
			);
			if (!live) return;
			const over = looks.filter((look) => look !== undefined);
			if (over.length === 0) {
				timer = setTimeout(read, POLL_MS);
				return;
			}
			setTurns((current) =>
				current.filter((turn) => !over.some((look) => look.turn === turn)),
			);
			for (const look of over) ended.current(look.turn, look.agent);
		};
		timer = setTimeout(read, POLL_MS);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [turns]);
	const busyThreads = useMemo(
		() =>
			turns.flatMap((turn) => (turn.projectId ? [] : [turn.conversationId])),
		[turns],
	);
	return { watch, busyThreads };
}
