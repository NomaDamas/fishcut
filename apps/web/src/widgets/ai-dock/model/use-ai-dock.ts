// Tracks the open state of the dashboard or editor dock. Editor windows pin the conversation to their project.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readViewSetting, useMediaQuery, writeViewSetting } from "@/shared/lib";

/**
 * Whether the dock is open in a column the first time, before the person has opened or closed it. An agent-made
 * default (#1956): the user asked for the panel to sit at the right "by default"; the person's own choice replaces it
 * and stays on this device.
 */
export const AI_DOCK_DEFAULT_OPEN = true;

/** The view setting the person's choice is kept under (`open` or `closed`). Only a column's choice is kept. */
export const AI_DOCK_KEY = "fishcut.ai-dock";

/** 지표 keeps its own choice (#2658): the numbers take the whole window until the person opens the dock there. */
export const METRICS_AI_DOCK_KEY = "fishcut.metrics-ai-dock";

/**
 * Windows this wide or narrower get the dock as a drawer over the page, closed at first. The start window's sidebar is
 * 248px and the dock about 320-400px: below this width the page beside the dock is under 456px wide. The desktop
 * window's own minimum is 960px, so a window at its smallest also gets the drawer. Agent-made (#1956); the phone
 * layout of the start window itself changes at 760px.
 */
export const AI_DOCK_DRAWER_QUERY = "(max-width: 1024px)";

export interface AiDockController {
	/** The window is too narrow for a column: the dock is a drawer over the page. */
	drawer: boolean;
	/** The dock shows, as a column or as a drawer. */
	open: boolean;
	/**
	 * The person opens or closes it (the toolbar button, the key, the dock's close button). A column's choice is kept on
	 * this device; a drawer starts closed every time and keeps nothing.
	 */
	setOpen(open: boolean): void;
	/** The project the dock talks about; undefined is a conversation that makes a new project on its first prompt. */
	projectId: string | undefined;
	conversationId: string | undefined;
	/** The conversation chosen in any project, undefined for its first one: a page about another project reads it here. */
	conversationOf(projectId: string): string | undefined;
	setConversation(projectId: string, conversationId: string): void;
	setProjectId(id: string | undefined): void;
	/**
	 * A new conversation made its project: the dock shows it, unless the person went to another project meanwhile. It works
	 * while the panel is closed, because the request that made the project outlives the panel.
	 */
	adopt(id: string): void;
	/** True once after a person opened the dock: the panel puts the cursor in its prompt then. */
	takeFocusRequest(): boolean;
}

// At 1200px the editor can fit both side panels, a 300px preview and a 300px AI column.
export const EDITOR_AI_DOCK_DRAWER_QUERY = "(max-width: 1199px)";
export const EDITOR_AI_DOCK_KEY = "fishcut.editor-ai-dock";

/** The kept choice of a column, or the default when none is kept (or the kept value is not one of ours). */
export function storedDockOpen(
	key = AI_DOCK_KEY,
	byDefault = AI_DOCK_DEFAULT_OPEN,
): boolean {
	const kept = readViewSetting(key);
	if (kept === "open") return true;
	if (kept === "closed") return false;
	return byDefault;
}

/**
 * `requested` is the project the address names (`#/assistant/<id>`), if any. When it changes to a project, the dock
 * shows that project and opens, even a drawer and even when the person had closed the column: the address asks for
 * the AI. That open is for as long as the address asks: when the address changes to another page, a column goes back to
 * the person's kept choice. Only the person's own toggle is kept.
 */
export function useAiDock(
	requested?: string,
	/** The start window is on screen. A drawer is for one visit: it is closed again when the person leaves the window. */
	here = true,
	editorProjectId?: string,
): AiDockController {
	const editor = editorProjectId !== undefined;
	const key = editor ? EDITOR_AI_DOCK_KEY : AI_DOCK_KEY;
	const drawer = useMediaQuery(
		editor ? EDITOR_AI_DOCK_DRAWER_QUERY : AI_DOCK_DRAWER_QUERY,
	);
	// the column as the person left it (kept), and the column the address asks for (not kept, gone with the address)
	const [column, setColumn] = useState(() => storedDockOpen(key));
	const [asked, setAsked] = useState(() => requested !== undefined && !drawer);
	const [drawerOpen, setDrawerOpen] = useState(
		() => requested !== undefined && drawer,
	);
	const [selectedProjectId, setProjectId] = useState(requested);
	const projectId = editorProjectId ?? selectedProjectId;
	const [seen, setSeen] = useState(requested);
	const focusRequest = useRef(false);
	// the person left the start window (the editor, the 지표 page): its drawer does not wait there to open again
	if (!here && drawerOpen) setDrawerOpen(false);
	// the address changed: adjust during the render, so the dock never shows the old project for a frame
	if (requested !== seen) {
		setSeen(requested);
		if (requested !== undefined) {
			setProjectId(requested);
			// the mode the window is in now; the other one keeps what it had
			if (drawer) setDrawerOpen(true);
			else setAsked(true);
		} else {
			// the address does not ask any more: the column is what the person kept
			setAsked(false);
		}
	}

	const setOpen = useCallback(
		(open: boolean) => {
			if (open) focusRequest.current = true;
			if (drawer) {
				setDrawerOpen(open);
				return;
			}
			// the person's own choice replaces what the address asked for
			setAsked(false);
			setColumn(open);
			writeViewSetting(key, open ? "open" : "closed");
		},
		[drawer, key],
	);
	const adopt = useCallback((id: string) => {
		setProjectId((current) => (current === undefined ? id : current));
	}, []);
	const [threads, setThreads] = useState(() => new Map<string, string>());
	const conversationOf = useCallback(
		(project: string) => threads.get(project),
		[threads],
	);
	const conversationId = projectId ? conversationOf(projectId) : undefined;
	const setConversation = useCallback((project: string, thread: string) => {
		setThreads((current) => {
			const next = new Map(current);
			if (thread === "default") next.delete(project);
			else next.set(project, thread);
			return next;
		});
	}, []);
	const takeFocusRequest = useCallback(() => {
		const asked = focusRequest.current;
		focusRequest.current = false;
		return asked;
	}, []);

	return useMemo(
		() => ({
			drawer,
			open: drawer ? drawerOpen : column || asked,
			setOpen,
			projectId,
			setProjectId,
			conversationId,
			conversationOf,
			setConversation,
			adopt,
			takeFocusRequest,
		}),
		[
			drawer,
			drawerOpen,
			column,
			asked,
			setOpen,
			projectId,
			conversationId,
			conversationOf,
			setConversation,
			adopt,
			takeFocusRequest,
		],
	);
}

/**
 * The dock beside a page that opens it on its own terms (#2658, 지표). The conversation is the start window's; whether
 * the dock shows is this page's: a column's choice is kept under `key`, closed until the person opens it, and a drawer
 * starts closed each visit. `held` is the page's reason to show it (a picked video): open while it holds, without the
 * prompt taking the focus and without changing what was kept.
 */
export function usePageDock(
	start: AiDockController,
	{ key, here, held }: { key: string; here: boolean; held: boolean },
): AiDockController {
	const { drawer } = start;
	const [column, setColumn] = useState(() => storedDockOpen(key, false));
	const [drawerOpen, setDrawerOpen] = useState(false);
	const focusRequest = useRef(false);
	if (!here && drawerOpen) setDrawerOpen(false);
	const setOpen = useCallback(
		(open: boolean) => {
			if (open) focusRequest.current = true;
			if (drawer) {
				setDrawerOpen(open);
				return;
			}
			setColumn(open);
			writeViewSetting(key, open ? "open" : "closed");
		},
		[drawer, key],
	);
	const takeFocusRequest = useCallback(() => {
		const asked = focusRequest.current;
		focusRequest.current = false;
		return asked;
	}, []);
	const open = held || (drawer ? drawerOpen : column);
	return useMemo(
		() => ({ ...start, open, setOpen, takeFocusRequest }),
		[start, open, setOpen, takeFocusRequest],
	);
}

/**
 * The dock talks about a project the start window's list has taken out (목록에서 빼기): it goes back to a new
 * conversation, so it does not keep asking the daemon about a project the daemon closed. It looks at lists, not at
 * the panel, so it works while the panel is closed. A project that is not in the first list yet (just made) is not
 * "taken out": only one that the list before had and the list now does not.
 */
export function useForgetRemovedProject(
	dock: AiDockController,
	rows: readonly { id: string }[] | null,
) {
	const { projectId, setProjectId } = dock;
	const listed = useRef<ReadonlySet<string> | undefined>(undefined);
	useEffect(() => {
		if (!rows) return;
		const ids = new Set(rows.map((row) => row.id));
		if (projectId && listed.current?.has(projectId) && !ids.has(projectId))
			setProjectId(undefined);
		listed.current = ids;
	}, [rows, projectId, setProjectId]);
}
