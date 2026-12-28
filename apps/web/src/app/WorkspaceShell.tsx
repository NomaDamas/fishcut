import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import {
	closeSettings,
	closeSettingsOrDialog,
	isSettingsShortcut,
	OPEN_DIALOG,
	onDesktopCloseSettings,
	onDesktopOpenSettings,
	openSettings,
	reportDesktopSettingsOpen,
	settingsOf,
	useWorkspaceHash,
	WorkspacePaneVisible,
} from "@/shared/lib";

/**
 * The window holds the work page, and the settings screen (#2110) covers the whole window over it. The work page stays
 * mounted but hidden under the screen, so its place, playback and inputs are as they were when the screen closes. There
 * are no tabs: the screen's 돌아가기, Esc and, in the desktop app, Cmd+W close it and give the focus back to what opened it.
 * Esc and Cmd+W both leave an open dialog to close first (`closeSettingsOrDialog`).
 */
export function WorkspaceShell({
	children,
	settings,
}: {
	children: ReactNode;
	settings: ReactNode;
}) {
	const hash = useWorkspaceHash();
	const open = settingsOf(hash) !== null;
	const work = useRef<HTMLDivElement>(null);
	const opener = useRef<HTMLElement | null>(null);
	const wasOpen = useRef(false);
	useLayoutEffect(() => {
		if (!open && wasOpen.current) {
			const saved = opener.current;
			const target =
				saved?.isConnected && saved.getClientRects().length
					? saved
					: work.current?.querySelector<HTMLElement>(
							'[data-testid="app-settings"]',
						);
			target?.focus({ preventScroll: true });
		}
		wasOpen.current = open;
	}, [open]);
	// the desktop app's menu takes Cmd+W before the page sees it, so main is told whether the screen is open
	useEffect(() => {
		reportDesktopSettingsOpen(open);
	}, [open]);
	useEffect(() => {
		const key = (event: KeyboardEvent) => {
			if (isSettingsShortcut(event)) {
				event.preventDefault();
				openSettings();
			} else if (
				open &&
				event.key === "Escape" &&
				!event.defaultPrevented &&
				!event.isComposing &&
				!(
					event.target instanceof Element &&
					event.target.closest(
						`input,textarea,select,[contenteditable="true"],${OPEN_DIALOG}`,
					)
				)
			) {
				event.preventDefault();
				closeSettings();
			}
		};
		window.addEventListener("keydown", key);
		const offMenu = onDesktopOpenSettings(() => openSettings());
		const offClose = onDesktopCloseSettings(closeSettingsOrDialog);
		return () => {
			window.removeEventListener("keydown", key);
			offMenu();
			offClose();
		};
	}, [open]);
	return (
		<div className="workspace-shell" data-settings-open={open}>
			<div
				ref={work}
				className="workspace-work-pane"
				hidden={open}
				onFocusCapture={(e) => {
					if (!open) opener.current = e.target;
				}}
			>
				<WorkspacePaneVisible value={!open}>{children}</WorkspacePaneVisible>
			</div>
			{open && <div className="workspace-settings-pane">{settings}</div>}
		</div>
	);
}
