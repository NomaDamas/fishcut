// What the AI 작업실 shows on the remote address while the daemon has not allowed this device (#2155): the page and its
// preview work, and the dock says why it has no conversation and what to do on the Mac. It reads nothing but the status.
import type { ReactNode } from "react";
import { Button, Dialog, LoaderIcon, SparklesIcon } from "@/shared/ui";
import { accessNotice } from "../lib/access-notice.ts";
import type { AiDockController } from "../model/use-ai-dock.ts";
import type { RemoteAiAccess } from "../model/use-remote-ai-access.ts";
import s from "./AiDock.module.css";

export function AiDockLocked({
	access,
	dock,
	editor,
	page = false,
	id,
	titleId,
	lead,
}: {
	access: RemoteAiAccess;
	dock: AiDockController;
	/** The editor's dock names itself; the start window's has the video list, which a locked dock does not read. */
	editor: boolean;
	/** It stands in the middle of 영상 분석, which has no column or drawer (#2542). */
	page?: boolean;
	/** The dock's element id and title id (the toolbar button's `aria-controls`; the dialog's label). */
	id: string;
	titleId: string;
	/** What the page picked (#2658): it shows although there is no conversation. */
	lead?: ReactNode;
}) {
	const checking = access.state === "checking";
	const { heading, text } = accessNotice(access);
	const content = (
		<>
			<header className={s.head}>
				<h2 id={titleId} className={s.title}>
					<SparklesIcon /> AI 작업실
				</h2>
			</header>
			{lead ? <div className={s.lockedLead}>{lead}</div> : null}
			{checking ? (
				<p className={s.empty} role="status">
					<LoaderIcon spinning /> 확인하는 중…
				</p>
			) : (
				<div className={s.intro} role="status" data-testid="ai-dock-locked">
					<h3>{heading}</h3>
					<p>{text}</p>
					{access.state !== "device_off" && (
						<Button type="button" onClick={access.recheck}>
							다시 확인
						</Button>
					)}
				</div>
			)}
		</>
	);
	if (dock.drawer && !page)
		return (
			<Dialog
				labelledBy={titleId}
				onClose={() => dock.setOpen(false)}
				className={s.drawerDialog}
			>
				<section
					id={id}
					className={`${s.dock} ${s.drawer}`}
					data-context={editor ? "editor" : "dashboard"}
					data-state={access.state}
				>
					{content}
				</section>
			</Dialog>
		);
	return (
		<aside
			id={id}
			className={page ? `${s.dock} ${s.page}` : s.dock}
			aria-labelledby={titleId}
			data-context={editor ? "editor" : "dashboard"}
			data-state={access.state}
		>
			{content}
		</aside>
	);
}
