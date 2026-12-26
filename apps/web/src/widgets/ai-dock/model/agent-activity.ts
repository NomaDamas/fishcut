// Which conversations of the AI dock have a prompt or a stop in flight (#1956). The dock's panel is unmounted when the
// person closes it (and when the person goes to the editor), but a request it sent goes on. This record lives in the
// app, above the panel, so a panel that opens again knows the send is still going: it keeps 전송 off, and it neither
// sends the same prompt twice nor makes a second project for it. A phone's request may take minutes, with a long video before
// its words (#2718): only the conversation it is of waits for it, and the others of its project take no prompt meanwhile.
import type { PiAgentState } from "@fishcut/core/agent";
import { useCallback, useMemo, useRef, useState } from "react";

/**
 * What a conversation is about: its project, or while it has none its slot (`AiDockProps.slot`); undefined is the home's and
 * the dock's new one, which makes its project on its first prompt, and one a phone began.
 */
type Subject = string | undefined;
/** The conversation itself, by the key of its input (`inputKeyOf`). */
type InputKey = string | undefined;
type Claims = ReadonlyMap<InputKey, Subject>;
type Listener = (inputKey: InputKey, agent: PiAgentState) => void;

export interface AgentActivity {
	/**
	 * A request of any conversation of this project is in flight; for undefined, of any that has none yet. Pi takes one at a
	 * time there. Read it while rendering.
	 */
	busy(subject: Subject): boolean;
	/** A request of this very conversation is. Read it while rendering. */
	sending(inputKey: InputKey): boolean;
	/** The same as it is at this moment, for what comes later than the render. */
	holds(inputKey: InputKey): boolean;
	/**
	 * Claims the conversation for one request, at once (not at the next render). False when it is claimed already. Another
	 * one of its project that is claimed keeps a prompt back, and no stop.
	 */
	begin(
		subject: Subject,
		inputKey: InputKey,
		request?: "prompt" | "stop",
	): boolean;
	/** The request ended, whether it worked or not. `answer` is the conversation as the daemon had it with the request in it. */
	end(inputKey: InputKey, answer?: PiAgentState): void;
	/** Hears each answer: a screen may have come to the conversation after another one sent the request. */
	onAnswer(listener: Listener): () => void;
}

const isBusy = (claims: Claims, subject: Subject): boolean =>
	Array.from(claims.values()).includes(subject);

export function useAgentActivity(): AgentActivity {
	// the ref answers `begin` in the same tick (a double press); the state makes the panels render again
	const claimed = useRef<Claims>(new Map());
	const [claims, setClaims] = useState<Claims>(() => new Map());
	const change = useCallback((next: Claims) => {
		claimed.current = next;
		setClaims(next);
	}, []);
	const begin = useCallback<AgentActivity["begin"]>(
		(subject, inputKey, request = "prompt") => {
			const now = claimed.current;
			if (now.has(inputKey)) return false;
			if (request === "prompt" && isBusy(now, subject)) return false;
			change(new Map(now).set(inputKey, subject));
			return true;
		},
		[change],
	);
	const listeners = useRef(new Set<Listener>());
	const onAnswer = useCallback((listener: Listener) => {
		listeners.current.add(listener);
		return () => void listeners.current.delete(listener);
	}, []);
	const end = useCallback<AgentActivity["end"]>(
		(inputKey, answer) => {
			const next = new Map(claimed.current);
			if (next.delete(inputKey)) change(next);
			if (answer) for (const hear of listeners.current) hear(inputKey, answer);
		},
		[change],
	);
	return useMemo(
		() => ({
			busy: (subject) => isBusy(claims, subject),
			sending: (inputKey) => claims.has(inputKey),
			holds: (inputKey) => claimed.current.has(inputKey),
			begin,
			end,
			onAnswer,
		}),
		[claims, begin, end, onAnswer],
	);
}
