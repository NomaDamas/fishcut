import { useId, useRef, useState } from "react";
import type { ProjectSummary } from "@/shared/api";
import {
	HistoryIcon,
	NewChatIcon,
	Skeleton,
	SkeletonRows,
	thickGlass,
} from "@/shared/ui";
import { useConversationHistory } from "../model/use-conversation-history.ts";
import styles from "./ConversationNavigation.module.css";

interface Props {
	projectId: string | undefined;
	conversationId: string | undefined;
	editor: boolean;
	projects: ProjectSummary[] | null | undefined;
	busy: boolean;
	/** The history alone, without 새 대화 (the home's start, which is itself a new conversation). */
	historyOnly?: boolean;
	onSelect(projectId: string, conversationId: string): void;
}

const formatTime = new Intl.DateTimeFormat("ko-KR", {
	year: "numeric",
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

export function ConversationNavigation({
	projectId,
	conversationId,
	editor,
	projects,
	busy,
	historyOnly = false,
	onSelect,
}: Props) {
	const panelId = useId();
	const [open, setOpen] = useState(false);
	const history = useRef<HTMLButtonElement>(null);
	const { rows, error, retry, creating, create } = useConversationHistory({
		open: open && (!editor || projectId !== undefined),
		scope: editor ? projectId : undefined,
		projectId,
		onCreated: (project, conversation) => {
			setOpen(false);
			onSelect(project, conversation);
		},
	});

	function closeOnEscape(event: React.KeyboardEvent<HTMLButtonElement>) {
		if (!open || event.key !== "Escape") return;
		event.preventDefault();
		event.stopPropagation();
		setOpen(false);
		history.current?.focus();
	}

	return (
		<div
			className={styles.navigation}
			data-alone={historyOnly || undefined}
			data-testid="agent-conversation-nav"
			data-conversation-project={projectId}
			data-conversation-id={conversationId ?? "default"}
		>
			<button
				type="button"
				ref={history}
				onKeyDown={closeOnEscape}
				className="chrome-button"
				aria-label="대화 기록"
				title="대화 기록"
				aria-expanded={open}
				aria-controls={open ? panelId : undefined}
				onClick={() => setOpen(!open)}
			>
				<HistoryIcon />
			</button>
			{!historyOnly && (
				<button
					type="button"
					className="chrome-button"
					aria-label="새 대화"
					title="새 대화"
					disabled={!projectId || busy || creating}
					onClick={() => void create()}
				>
					<NewChatIcon />
				</button>
			)}
			{open && (
				<section
					id={panelId}
					className={`${styles.history} ${thickGlass}`}
					aria-label="대화 기록"
					data-testid="agent-conversation-history"
				>
					{!rows && !error && (
						<Skeleton label="기록을 불러오는 중">
							<SkeletonRows />
						</Skeleton>
					)}
					{rows?.length === 0 && <p>아직 대화 기록이 없습니다.</p>}
					{rows && rows.length > 0 && (
						<ul>
							{rows.map((row) => {
								const current =
									row.project_id === projectId &&
									row.id === (conversationId ?? "default");
								const name =
									!editor &&
									projects?.find((p) => p.id === row.project_id)?.name;
								return (
									<li key={JSON.stringify([row.project_id, row.id])}>
										<button
											type="button"
											data-conversation-id={row.id}
											onKeyDown={closeOnEscape}
											aria-current={current || undefined}
											className={styles.row}
											disabled={creating}
											onClick={() => {
												setOpen(false);
												onSelect(row.project_id, row.id);
											}}
										>
											<span className={styles.title} title={row.title}>
												{row.title || "새 대화"}
											</span>
											<span className={styles.meta}>
												{name && <span>{name}</span>}
												<time dateTime={row.updated_at}>
													{formatTime.format(new Date(row.updated_at))}
												</time>
											</span>
										</button>
									</li>
								);
							})}
						</ul>
					)}
					{error && (
						<div role="alert" className={styles.inlineError}>
							{error}
							<button type="button" className={styles.action} onClick={retry}>
								다시 읽기
							</button>
						</div>
					)}
				</section>
			)}
			{error && !open && (
				<div role="alert" className={`${styles.error} ${thickGlass}`}>
					{error}
				</div>
			)}
		</div>
	);
}
