import { useEffect, useState } from "react";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { tr as label } from "@/shared/lib/page-language.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button, Skeleton, SkeletonRows } from "@/shared/ui";
import { Select } from "@/shared/ui/Select.tsx";
import s from "./ManagePost.module.css";
import type { EditorProps, PostParams } from "./manage-post-model.ts";

interface Comment {
	id: string;
	text: string | null;
	author?: string | null;
	hidden?: boolean;
	reply_count?: number;
	status?: string;
}
interface List {
	comments: Comment[];
	next_page_token?: string | null;
}

type Props = EditorProps & { youtube: boolean };

export function ManageComments({ channelId, videoId, youtube, review }: Props) {
	const [held, setHeld] = useState(false);
	const [parent, setParent] = useState<Comment>();
	const [page, setPage] = useState("");
	const [list, setList] = useState<List>();
	const [error, setError] = useState("");
	const [selected, setSelected] = useState("");
	const current = list?.comments.find((c) => c.id === selected);
	useEffect(() => {
		const params: Record<string, string> = youtube
			? { video_id: videoId }
			: { media_id: videoId };
		if (parent) params.parent_id = parent.id;
		else if (held) params.status = "heldForReview";
		if (page) params.page_token = page;
		return whileLive(
			daemon.publishManageRead<List>(channelId, "comments_list", params),
			setList,
			(e) => setError(errorMessage(e)),
		);
	}, [channelId, videoId, youtube, parent, page, held]);

	const load = (next: string, thread?: Comment) => {
		setList(undefined);
		setPage(next);
		setSelected("");
		setParent(thread);
		setError("");
	};

	return (
		<div className={s.form}>
			{youtube && (
				<div className={s.row}>
					{parent ? (
						<Button onClick={() => load("")}>
							{label("댓글로 돌아가기", "Back to comments")}
						</Button>
					) : (
						<Select
							label={label("댓글 목록", "Comments")}
							value={held ? "held" : "public"}
							onPick={(which) => {
								load("");
								setHeld(which === "held");
							}}
							options={[
								["public", label("공개", "Published")],
								["held", label("검토 대기", "Held for review")],
							]}
						/>
					)}
					{(page || list?.next_page_token) && (
						<>
							{page && (
								<Button onClick={() => load("", parent)}>
									{label("처음", "First page")}
								</Button>
							)}
							{list?.next_page_token && (
								<Button
									onClick={() => load(list.next_page_token ?? "", parent)}
								>
									{label("다음", "Next page")}
								</Button>
							)}
						</>
					)}
				</div>
			)}
			{parent && <blockquote>{parent.text}</blockquote>}
			{error ? (
				<div role="alert" className={s.error}>
					{error}
				</div>
			) : !list ? (
				<Skeleton label={label("댓글을 읽는 중", "Loading comments…")}>
					<SkeletonRows />
				</Skeleton>
			) : list.comments.length === 0 ? (
				<span className={s.hint}>
					{label("표시할 댓글이 없습니다.", "No comments to show.")}
				</span>
			) : (
				<Select
					label={
						parent
							? label("답글 선택", "Select reply")
							: label("댓글 선택", "Select comment")
					}
					value={selected}
					onPick={setSelected}
					options={[
						[
							"",
							youtube && !parent
								? label("새 댓글", "New comment")
								: label("선택하세요", "Choose"),
						],
						...list.comments.map(
							(c) =>
								[
									c.id,
									`${c.author ? `${c.author} / ` : ""}${c.text?.slice(0, 90) || c.id}`,
								] as const,
						),
					]}
				/>
			)}
			{current && (
				<>
					<blockquote>{current.text}</blockquote>
					{youtube && !parent && !!current.reply_count && (
						<div className={s.row}>
							<Button onClick={() => load("", current)}>
								{label("답글 보기", "View replies")} ({current.reply_count})
							</Button>
						</div>
					)}
				</>
			)}
			{list && (current || (youtube && !parent)) && (
				<CommentEditor
					key={selected}
					{...{ current, videoId, youtube, held, review }}
					parentId={parent?.id}
				/>
			)}
		</div>
	);
}

function CommentEditor({
	videoId,
	current,
	youtube,
	held,
	review,
	parentId,
}: Pick<Props, "videoId" | "youtube" | "review"> & {
	current?: Comment;
	held: boolean;
	parentId?: string;
}) {
	const [mode, setMode] = useState("write");
	const [text, setText] = useState("");
	const writing = mode === "write";
	const valid =
		!writing ||
		(text.trim().length > 0 && [...text].length <= (youtube ? 10000 : 2200));
	const params = (): PostParams => {
		if (!youtube)
			return {
				action: writing ? "reply" : mode,
				media_id: videoId,
				comment_id: current?.id ?? "",
				...(writing ? { message: text } : {}),
			};
		const replyTo = parentId ?? current?.id;
		return writing
			? {
					action: "comment_add",
					video_id: videoId,
					text,
					...(replyTo ? { parent_id: replyTo } : {}),
				}
			: {
					action: "comment_moderate",
					video_id: videoId,
					comment_id: current?.id ?? "",
					status: mode,
				};
	};
	const actions: [string, string][] = [["write", label("답글 달기", "Reply")]];
	if (youtube)
		actions.push(
			held || current?.status === "heldForReview"
				? ["published", label("댓글 공개", "Publish comment")]
				: ["heldForReview", label("검토 대기로 이동", "Hold for review")],
			["rejected", label("댓글과 답글 거부", "Reject thread")],
		);
	else
		actions.push(
			current?.hidden
				? ["unhide", label("댓글 다시 표시", "Unhide comment")]
				: ["hide", label("댓글 숨기기", "Hide comment")],
			["delete", label("댓글 삭제", "Delete comment")],
		);
	return (
		<>
			{current && (
				<Select
					label={label("할 일", "Action")}
					value={mode}
					onPick={setMode}
					options={actions}
				/>
			)}
			{writing && (
				<>
					{parentId && (
						<span className={s.hint}>
							{label(
								"이 대화의 원래 댓글에 답글을 답니다.",
								"This reply goes to the original comment in this thread.",
							)}
						</span>
					)}
					<label>
						{current
							? label("답글 내용", "Reply text")
							: label("댓글 내용", "Comment text")}
						<textarea
							rows={4}
							value={text}
							onChange={(e) => setText(e.target.value)}
						/>
					</label>
				</>
			)}
			<div className={s.row}>
				<Button
					variant="primary"
					disabled={!valid}
					onClick={() => review(params())}
				>
					{label("댓글 변경 검토", "Review comment")}
				</Button>
			</div>
		</>
	);
}
