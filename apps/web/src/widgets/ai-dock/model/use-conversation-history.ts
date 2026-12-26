// The conversations a person can go back to, read when the list is opened, and 새 대화. The dock draws them in a popup
// (ui/ConversationNavigation.tsx), a phone's page in a sheet (ui/PhoneTalkTools.tsx).
import type { PiConversationSummary } from "@fishcut/core/agent";
import { useCallback, useEffect, useRef, useState } from "react";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { whileLive } from "@/shared/lib/while-live.ts";

export interface ConversationHistoryOptions {
	/** The list is on the screen: it is read each time it opens. */
	open: boolean;
	/** The project whose conversations they are; undefined lists every project's. */
	scope: string | undefined;
	/** The project a new conversation is for; without one none can be started. */
	projectId: string | undefined;
	/** A new conversation is there. */
	onCreated(projectId: string, conversationId: string): void;
}

export function useConversationHistory({
	open,
	scope,
	projectId,
	onCreated,
}: ConversationHistoryOptions) {
	const [rows, setRows] = useState<PiConversationSummary[] | null>(null);
	const [error, setError] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [creating, setCreating] = useState(false);
	const active = useRef(false);
	const creatingRef = useRef(false);
	useEffect(() => {
		active.current = true;
		return () => {
			active.current = false;
		};
	}, []);
	// The history is read only when requested. A change of scope discards an older response.
	// biome-ignore lint/correctness/useExhaustiveDependencies: attempt explicitly retries a failed request.
	useEffect(() => {
		if (!open) return;
		setRows(null);
		setError("");
		return whileLive(
			daemon.agentConversations(scope),
			({ conversations }) => setRows(conversations),
			(err) => setError(errorMessage(err)),
		);
	}, [open, scope, attempt]);
	const retry = useCallback(() => setAttempt((a) => a + 1), []);
	async function create() {
		if (!projectId || creatingRef.current) return;
		creatingRef.current = true;
		setCreating(true);
		setError("");
		try {
			const { agent } = await daemon.newAgentConversation(projectId);
			if (!agent.conversation_id) throw new Error("새 대화를 열 수 없습니다.");
			if (active.current) onCreated(projectId, agent.conversation_id);
		} catch (err) {
			if (active.current) setError(errorMessage(err));
		} finally {
			creatingRef.current = false;
			if (active.current) setCreating(false);
		}
	}
	return { rows, error, retry, creating, create };
}
