// What Pi does over all videos, for a phone's lists of them (#2520): which it works on and which wait for an approval,
// what was last said about each, and which answers the person has not opened yet.
// The activity is a read from the daemon's memory, so it is asked every few seconds while a list is on the screen. The
// conversations are files on the Mac: they are read when the list appears, when the page comes back to the front and when
// a video leaves the activity (Pi finished there), never on the timer.
import type {
	PiConversationSummary,
	PiProjectActivity,
} from "@fishcut/core/agent";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { daemon } from "@/shared/api";
import { readViewSetting, writeViewSetting } from "@/shared/lib";

const POLL_MS = 2500;

/**
 * The videos Pi was seen working on while the person was not on their page, kept on this device: one of them that is not
 * worked on any more has an answer the person has not read. Work this phone never saw going (done on the Mac) is not
 * news here.
 */
const WAITING_KEY = "fishcut.phone-waiting";

function savedWaiting(): ReadonlySet<string> {
	try {
		const ids: unknown = JSON.parse(readViewSetting(WAITING_KEY) ?? "[]");
		return new Set(
			Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [],
		);
	} catch {
		return new Set();
	}
}

export interface PiOverview {
	/** Pi's turns now, by project. */
	activity: ReadonlyMap<string, PiProjectActivity>;
	/** Every conversation, the last used first; null until they were read. */
	conversations: readonly PiConversationSummary[] | null;
	/** The videos with an answer the person waited for and has not opened. */
	answered: ReadonlySet<string>;
	/** The person is on the video's page: its answers are read there. */
	opened(projectId: string): void;
}

interface Read {
	activity: ReadonlyMap<string, PiProjectActivity>;
	conversations: readonly PiConversationSummary[] | null;
}

/** `enabled`: a list is on the screen and this device may use the AI 작업실. Nothing is asked otherwise. */
export function usePiOverview(enabled: boolean): PiOverview {
	const [read, setRead] = useState<Read>({
		activity: new Map(),
		conversations: null,
	});
	const [waiting, setWaiting] = useState(savedWaiting);
	const kept = useRef(waiting);
	const keep = useCallback((next: ReadonlySet<string>) => {
		if (
			next.size === kept.current.size &&
			[...next].every((id) => kept.current.has(id))
		)
			return;
		kept.current = next;
		setWaiting(next);
		writeViewSetting(WAITING_KEY, next.size ? JSON.stringify([...next]) : null);
	}, []);
	const opened = useCallback(
		(projectId: string) => {
			const next = new Set(kept.current);
			next.delete(projectId);
			keep(next);
		},
		[keep],
	);

	useEffect(() => {
		if (!enabled) return;
		let turn = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		// the videos Pi worked on at the last answer; undefined asks for the conversations as well
		let before: ReadonlySet<string> | undefined;
		const ask = async () => {
			clearTimeout(timer);
			const mine = ++turn;
			if (document.hidden) return;
			try {
				const { activity } = await daemon.agentActivity();
				const now = new Map(activity.map((a) => [a.project_id, a]));
				const ended = !before || [...before].some((id) => !now.has(id));
				// both in one step: a row never says "새 답" over the words of the answer before it
				const conversations = ended
					? (await daemon.agentConversations()).conversations
					: undefined;
				if (mine !== turn) return;
				before = new Set(now.keys());
				setRead((last) => ({
					activity: now,
					conversations: conversations ?? last.conversations,
				}));
				keep(new Set([...kept.current, ...now.keys()]));
			} catch {
				// the list keeps what it shows; whether the Mac answers at all is the page's own line
				if (mine !== turn) return;
			}
			timer = setTimeout(ask, POLL_MS);
		};
		void ask();
		const shown = () => {
			if (document.hidden) return;
			before = undefined;
			void ask();
		};
		document.addEventListener("visibilitychange", shown);
		return () => {
			turn = -1;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", shown);
		};
	}, [enabled, keep]);

	return useMemo(
		() => ({
			...read,
			// before the first answer nobody knows whether Pi still works there
			answered: new Set(
				read.conversations
					? [...waiting].filter((id) => !read.activity.has(id))
					: [],
			),
			opened,
		}),
		[read, waiting, opened],
	);
}
