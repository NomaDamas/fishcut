// The two buttons in the head of a video's page on a phone (#2520): the video's conversations, and what else there is to do
// with it. Both open a sheet.
import { type ReactNode, useState } from "react";
import { agoText } from "@/shared/lib";
import {
	HistoryIcon,
	InfoIcon,
	MoreIcon,
	NewChatIcon,
	PhoneButton,
	PhoneIconButton,
	PhoneNote,
	PhoneRow,
	PhoneSheet,
	RefreshIcon,
	Skeleton,
	SkeletonRows,
} from "@/shared/ui";
import type { Conversation } from "../model/use-conversation.ts";
import { useConversationHistory } from "../model/use-conversation-history.ts";
import { PhoneModelRows } from "./PhoneAddSheet.tsx";
import s from "./PhoneTalkTools.module.css";

export interface PhoneTalkToolsProps {
	talk: Conversation;
	projectId: string;
	conversationId: string | undefined;
	/** The video's name: the title of the menu. */
	title: string;
	/** Another conversation of the video is on the page now. */
	onTalk(conversationId: string): void;
	/** Lines of the page's own in the menu; `close` shuts it. */
	extra?: ((close: () => void) => ReactNode) | undefined;
	/** 프로젝트 정보: names and values. */
	facts: readonly (readonly [name: string, value: string])[];
}

export function PhoneTalkTools(props: PhoneTalkToolsProps) {
	const { talk, projectId, conversationId, onTalk } = props;
	const [sheet, setSheet] = useState<"history" | "menu" | "facts">();
	const close = () => setSheet(undefined);
	const busy =
		talk.running ||
		talk.pending ||
		talk.otherRunning ||
		!!talk.agent?.pending_approval;
	const history = useConversationHistory({
		open: sheet === "history",
		scope: projectId,
		projectId,
		onCreated: (_, conversation) => {
			close();
			onTalk(conversation);
		},
	});
	const newTalk = (
		<PhoneRow
			icon={<NewChatIcon />}
			disabled={busy || history.creating}
			onClick={() => void history.create()}
		>
			새 대화
		</PhoneRow>
	);
	const failed = history.error && (
		<PhoneNote role="alert">
			<p>{history.error}</p>
			{sheet === "history" && (
				<PhoneButton onClick={history.retry}>다시 읽기</PhoneButton>
			)}
		</PhoneNote>
	);
	return (
		<div
			className={s.tools}
			data-testid="agent-conversation-nav"
			data-conversation-project={projectId}
			data-conversation-id={conversationId ?? "default"}
		>
			<PhoneIconButton
				label="대화 기록"
				aria-haspopup="dialog"
				onClick={() => setSheet("history")}
			>
				<HistoryIcon />
			</PhoneIconButton>
			<PhoneIconButton
				label="AI 작업실 메뉴"
				aria-haspopup="dialog"
				onClick={() => setSheet("menu")}
			>
				<MoreIcon size={20} />
			</PhoneIconButton>
			{sheet === "history" && (
				<PhoneSheet
					title="대화 기록"
					onClose={close}
					data-testid="agent-conversation-history"
				>
					{newTalk}
					{failed}
					{!history.rows && !history.error && (
						<Skeleton label="대화 기록 불러오는 중…" className={s.waiting}>
							<SkeletonRows />
						</Skeleton>
					)}
					{history.rows?.map((row) => {
						const here = row.id === (conversationId ?? "default");
						return (
							<PhoneRow
								key={row.id}
								aria-current={here || undefined}
								data-conversation-id={row.id}
								end={agoText(row.updated_at)}
								onClick={() => {
									close();
									if (here) talk.refresh();
									else onTalk(row.id);
								}}
							>
								<span className={s.title}>{row.title || "새 대화"}</span>
							</PhoneRow>
						);
					})}
				</PhoneSheet>
			)}
			{sheet === "menu" && (
				<PhoneSheet title={props.title} onClose={close}>
					{newTalk}
					{failed}
					{props.extra?.(close)}
					<PhoneModelRows talk={talk} />
					<PhoneRow icon={<InfoIcon />} onClick={() => setSheet("facts")}>
						프로젝트 정보
					</PhoneRow>
					<PhoneRow
						icon={<RefreshIcon />}
						disabled={talk.sending || talk.running}
						onClick={() => {
							close();
							talk.refresh();
						}}
					>
						AI 상태 새로 고침
					</PhoneRow>
				</PhoneSheet>
			)}
			{sheet === "facts" && (
				<PhoneSheet title="프로젝트 정보" onClose={close}>
					<dl className={s.facts} data-testid="ai-dock-info">
						{props.facts.map(([name, value]) => (
							<div key={name}>
								<dt>{name}</dt>
								<dd>{value}</dd>
							</div>
						))}
					</dl>
				</PhoneSheet>
			)}
		</div>
	);
}
