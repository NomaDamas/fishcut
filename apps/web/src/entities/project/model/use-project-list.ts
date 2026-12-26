// The projects the daemon has open, read once for the whole start window: its sidebar (the 모든 영상 count), the 찾기 창,
// the pages and the AI 작업실 all read this one list, so it is the same on every view, and it does not start over when
// the window goes from one of them to another.
import { useCallback, useEffect, useRef, useState } from "react";
import { daemon, onPresence, type ProjectSummary } from "@/shared/api";
import { errorMessage } from "@/shared/lib";

/** Coalesce a burst of presence events from one edit or gesture into one list read. */
const PROJECT_LIST_REFRESH_DEBOUNCE_MS = 100;

export interface ProjectList {
	/** The projects in the order of their first open; null until the first read answers. */
	rows: ProjectSummary[] | null;
	/** Why the last read failed, or null. */
	error: string | null;
	/** Reads the list again; resolves when the answer is in. */
	read(): Promise<void>;
}

/**
 * The daemon's open projects, read when `enabled` turns on, when the window gets the focus back, when the daemon says
 * the list changed (`projects_changed` on the presence stream: a project opened, closed, renamed, edited, moved
 * between 진행 중 and 완료 by the CLI, an agent, a phone or another window, #2186) and when `read` is called. Presence
 * bursts are coalesced for a short interval. The
 * presence stream's `hello` also reads: it comes at every connect, and a change sent while the stream was down is
 * lost. Reads can overlap (a new project asks for one while another is on its way): only the last one counts.
 * `enabled` is false in an editor window, which has no start window to fill.
 */
export function useProjectList(enabled: boolean): ProjectList {
	const [rows, setRows] = useState<ProjectSummary[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const latest = useRef(0);
	const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
		undefined,
	);
	const read = useCallback(() => {
		const mine = ++latest.current;
		setError(null);
		return daemon.listProjects().then(
			(answer) => {
				if (mine === latest.current) setRows(answer);
			},
			(e) => {
				if (mine === latest.current) setError(errorMessage(e));
			},
		);
	}, []);
	const scheduleRead = useCallback(() => {
		if (refreshTimer.current !== undefined) clearTimeout(refreshTimer.current);
		refreshTimer.current = setTimeout(() => {
			refreshTimer.current = undefined;
			void read();
		}, PROJECT_LIST_REFRESH_DEBOUNCE_MS);
	}, [read]);
	useEffect(() => {
		if (!enabled) return;
		void read();
		const again = scheduleRead;
		window.addEventListener("focus", again);
		const stopListening = onPresence(again);
		return () => {
			window.removeEventListener("focus", again);
			stopListening();
			if (refreshTimer.current !== undefined) {
				clearTimeout(refreshTimer.current);
				refreshTimer.current = undefined;
			}
		};
	}, [enabled, read, scheduleRead]);
	return { rows, error, read };
}
