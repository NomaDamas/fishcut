// The start window's frame (#634 #770 #804, #2116): the sidebar on the window's ground, the toggle that opens and shuts
// it, the 찾기 창, and the card over it (the page hands the card in as `children`). The app draws this frame once for
// every view (`model/views.ts`) and swaps only the card, so the sidebar is the same element with the same contents
// on each, and nothing in it starts over when the view changes. Open or shut is kept on this device.
// The sidebar shuts by the card sliding over it (the column's width goes to 0) while its content slides toward the
// window's edge and fades; a shut sidebar is `inert`, so nothing in it takes the focus or is read. The toggle stays in the
// same spot beside the window buttons, over the sidebar's head, and the card's toolbar makes room for it. The head's
// other end holds the magnifier that opens the 찾기 창 (⌘K), as Aside's sidebar head holds its tools.
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ProjectSummary } from "@/shared/api";
import { isMac, MODAL_LAYER, useSettingsSection } from "@/shared/lib";
import { PanelToggle, SearchIcon } from "@/shared/ui";
import {
	FIND_FIELD,
	isFindShortcut,
	isPageFindShortcut,
} from "../model/find.ts";
import {
	isSidebarShortcut,
	SIDEBAR_ID,
	useSidebar,
} from "../model/use-sidebar.ts";
import type { WorkspaceView } from "../model/views.ts";
import { type FindActions, FindWindow } from "./FindWindow.tsx";
import { WorkspaceNav } from "./WorkspaceNav.tsx";

export function WorkspaceWindow({
	testId,
	view,
	onView,
	projects,
	onOpenProject,
	find,
	children,
}: {
	testId: string;
	view: WorkspaceView;
	onView(view: WorkspaceView): void;
	/** The projects the daemon has open; null until the list is read. */
	projects: readonly ProjectSummary[] | null;
	onOpenProject(project: ProjectSummary): void;
	/** What the 찾기 창's rows that change the page do. */
	find: FindActions;
	/** The card. */
	children: ReactNode;
}) {
	const { open, setOpen, collapsible } = useSidebar();
	const shown = open || !collapsible;
	const [finding, setFinding] = useState(false);
	const frame = useRef<HTMLDivElement>(null);
	const aside = useRef<HTMLElement>(null);
	const toggle = useRef<HTMLButtonElement>(null);
	// the settings screen (#2110) covers this window, which stays mounted under it: its keys are the screen's, as with the AI 작업실's
	const hasSettings = useSettingsSection() !== null;

	const change = (next: boolean) => {
		// a sidebar that shuts takes the focus it held with it: the focus goes to the toggle, not to the page's top
		if (
			!next &&
			aside.current &&
			aside.current.contains(document.activeElement)
		)
			toggle.current?.focus({ preventScroll: true });
		setOpen(next);
	};
	// the latest values, so the keys' listener is added once
	const latest = useRef({ change, shown, finding });
	latest.current = { change, shown, finding };
	useEffect(() => {
		if (hasSettings) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing) return;
			if (isFindShortcut(event)) {
				// the 찾기 창's own key shuts it again; another dialog or menu that is open keeps the key
				if (latest.current.finding) {
					event.preventDefault();
					setFinding(false);
					return;
				}
				if (document.querySelector(MODAL_LAYER)) return;
				event.preventDefault();
				setFinding(true);
				return;
			}
			if (isPageFindShortcut(event, isMac())) {
				// an open 찾기 창 has the focus in its field already; another dialog or menu keeps the key
				if (latest.current.finding) event.preventDefault();
				if (document.querySelector(MODAL_LAYER)) return;
				event.preventDefault();
				const field =
					frame.current?.querySelector<HTMLInputElement>(FIND_FIELD);
				if (field) {
					field.focus();
					field.select();
				} else setFinding(true);
				return;
			}
			if (
				!collapsible ||
				!isSidebarShortcut(event) ||
				document.fullscreenElement ||
				document.querySelector(MODAL_LAYER)
			)
				return;
			event.preventDefault();
			latest.current.change(!latest.current.shown);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [collapsible, hasSettings]);
	// the settings screen covers the window: a 찾기 창 left open would be under it
	useEffect(() => {
		if (hasSettings) setFinding(false);
	}, [hasSettings]);

	const findKey = isMac() ? "⌘K" : "Ctrl+K";
	return (
		<div
			ref={frame}
			className="mac-window"
			data-testid={testId}
			data-sidebar={shown ? "open" : "closed"}
		>
			<aside
				ref={aside}
				id={SIDEBAR_ID}
				className="mac-sidebar"
				aria-label="사이드바"
				inert={!shown}
			>
				<div className="mac-sidebar-head">
					<button
						type="button"
						className="chrome-button mac-find-button"
						aria-label="찾기"
						title={`찾기 (${findKey})`}
						aria-haspopup="dialog"
						aria-keyshortcuts="Meta+K Control+K"
						data-testid="find-button"
						onClick={() => setFinding(true)}
					>
						<SearchIcon size={18} />
					</button>
				</div>
				<WorkspaceNav view={view} onView={onView} projects={projects} />
			</aside>
			{collapsible && (
				<PanelToggle
					ref={toggle}
					className="mac-sidebar-toggle"
					side="left"
					open={shown}
					label="사이드바"
					shortcut="⌥⌘S / Ctrl+Alt+S"
					keys="Meta+Alt+S Control+Alt+S"
					controls={SIDEBAR_ID}
					testId="sidebar-toggle"
					onToggle={() => change(!shown)}
				/>
			)}
			{children}
			{/* the head's buttons' own places in the window's drag map: Electron lays the page's drag and no-drag areas in
			    document order, so the card's toolbar (a drag area, after the toggle) took the toggle's clicks for window
			    moves while the sidebar was shut and the toolbar ran under it (#2166). These last no-drag areas win over it.
			    The magnifier's is there only while the sidebar is open: shut, the card's toolbar is draggable there. */}
			{collapsible && <span className="mac-sidebar-toggle-hole" aria-hidden />}
			{collapsible && shown && <span className="mac-find-hole" aria-hidden />}
			<FindWindow
				open={finding}
				onOpenChange={setFinding}
				projects={projects}
				onView={onView}
				onOpenProject={onOpenProject}
				actions={find}
				container={frame}
			/>
		</div>
	);
}
