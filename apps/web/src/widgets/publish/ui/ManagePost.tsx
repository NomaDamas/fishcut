import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DaemonError, daemon } from "@/shared/api";
import { errorMessage, publishFailureLines } from "@/shared/lib";
import { tr as label } from "@/shared/lib/page-language.ts";
import { Button, Dialog, LoaderIcon, Tabs } from "@/shared/ui";
import { Check } from "@/shared/ui/Check.tsx";
import { ManageComments } from "./ManageComments.tsx";
import s from "./ManagePost.module.css";
import { ManageVideo, type VideoTab } from "./ManageVideo.tsx";
import {
	changeNotice,
	destructive,
	type PostParams,
	reviewSummary,
} from "./manage-post-model.ts";

interface Props {
	channelId: string;
	channelName?: string;
	platform: string;
	videoId: string;
	onChanged: () => Promise<void>;
}

type Tab = VideoTab | "comments";
type Review = { params: PostParams; hash: string; lines: string[] };

export function ManagePost(props: Props) {
	const [open, setOpen] = useState(false);
	if (!props.videoId || !["youtube", "instagram"].includes(props.platform))
		return null;
	return (
		<>
			<Button data-testid="manage-post" onClick={() => setOpen(true)}>
				{label("게시물 관리", "Manage post")}
			</Button>
			{open &&
				createPortal(
					<PostDialog
						key={JSON.stringify([
							props.channelId,
							props.platform,
							props.videoId,
						])}
						{...props}
						close={() => setOpen(false)}
					/>,
					document.body,
				)}
		</>
	);
}

function PostDialog({
	channelId,
	channelName,
	platform,
	videoId,
	onChanged,
	close,
}: Props & { close: () => void }) {
	const heading = useId();
	const youtube = platform === "youtube";
	const [tab, setTab] = useState<Tab>(youtube ? "metadata" : "comments");
	const [revision, setRevision] = useState(0);
	const [pending, setPending] = useState<"review" | "apply" | null>(null);
	const [draft, setDraft] = useState<Review | null>(null);
	const [confirmed, setConfirmed] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const [uncertain, setUncertain] = useState(false);
	/** What the daemon kept about the answer that did not confirm the change. */
	const [cause, setCause] = useState<readonly string[]>([]);
	const preview = useRef<HTMLDivElement>(null);
	const submitting = useRef(false);
	useEffect(() => {
		if (draft) preview.current?.scrollIntoView({ block: "nearest" });
	}, [draft]);

	const review = async (params: PostParams) => {
		if (pending || draft || uncertain) return;
		setPending("review");
		setConfirmed(false);
		setNotice("");
		setError("");
		try {
			const { review } = await daemon.publishManageReview(channelId, params);
			setDraft({ params, hash: review.hash, lines: review.lines });
		} catch (e) {
			setError(errorMessage(e));
		} finally {
			setPending(null);
		}
	};

	const irreversible = !!draft && destructive(draft.params);
	const apply = async () => {
		if (
			!draft ||
			pending ||
			submitting.current ||
			uncertain ||
			(irreversible && !confirmed)
		)
			return;
		submitting.current = true;
		setPending("apply");
		setError("");
		try {
			// Freeze and reuse both halves of the reviewed request. Never rebuild
			// params from live form fields or retry an ambiguous write.
			const { result } = await daemon.publishManageApply(
				channelId,
				draft.params,
				draft.hash,
			);
			if (
				!result ||
				result.status === "unknown" ||
				result.status === "uncertain" ||
				result.verified === false
			) {
				setUncertain(true);
				return;
			}
			setNotice(changeNotice(draft.params, result));
			setRevision((n) => n + 1);
			try {
				await onChanged();
			} catch (e) {
				setError(
					label(
						"게시 기록을 다시 읽지 못했습니다. ",
						"Could not reload publish records. ",
					) + errorMessage(e),
				);
			}
		} catch (e) {
			if (
				!(e instanceof DaemonError) ||
				e.status === 0 ||
				e.status >= 500 ||
				["action_uncertain", "upload_uncertain", "bad_response"].includes(
					e.code,
				)
			) {
				setUncertain(true);
				setCause(publishFailureLines(e));
			} else setError(errorMessage(e));
		} finally {
			setDraft(null);
			setPending(null);
			submitting.current = false;
		}
	};

	const tabs: { id: Tab; label: string }[] = [
		{ id: "metadata", label: label("게시 글", "Details") },
		{ id: "schedule", label: label("예약 공개", "Schedule") },
		{ id: "thumbnail", label: label("썸네일", "Thumbnail") },
		{ id: "caption", label: label("자막", "Captions") },
		{ id: "comments", label: label("댓글", "Comments") },
	];
	const locked = !!pending || !!draft || uncertain;
	return (
		<Dialog
			labelledBy={heading}
			onClose={() => {
				if (!submitting.current) close();
			}}
			className="settings-dialog"
			data-testid="manage-dialog"
		>
			<div className={s.panel}>
				<header className={s.head}>
					<div>
						<h2 id={heading}>
							{youtube ? "YouTube" : "Instagram"}{" "}
							{label("게시물 관리", "post management")}
						</h2>
						<span className={s.hint}>
							{channelName || channelId} / {videoId}
						</span>
					</div>
					<Button
						variant="ghost"
						data-autofocus
						disabled={pending === "apply"}
						onClick={close}
					>
						{label("닫기", "Close")}
					</Button>
				</header>
				<div className={s.body}>
					<fieldset
						className={s.form}
						disabled={locked}
						aria-label={label("게시물 변경", "Edit post")}
					>
						{youtube && (
							<Tabs<Tab>
								items={tabs.map((t) => ({
									...t,
									testId: `manage-tab-${t.id}`,
								}))}
								ariaLabel={label("관리 항목", "Manage")}
								value={tab}
								onValueChange={(next) => {
									if (!locked) {
										setTab(next);
										setError("");
										setNotice("");
									}
								}}
								look="underline"
							/>
						)}
						{tab === "comments" ? (
							<ManageComments
								key={revision}
								{...{ channelId, videoId, youtube, review }}
							/>
						) : (
							<ManageVideo
								key={revision}
								{...{ channelId, videoId, tab, review }}
							/>
						)}
					</fieldset>
					{draft && (
						<div
							className={s.preview}
							ref={preview}
							data-testid="manage-preview"
						>
							<strong>{reviewSummary(draft.params)}</strong>
							<details>
								<summary>
									{label("서비스에 보낼 내용 확인", "Inspect the request")}
								</summary>
								<pre>{draft.lines.join("\n")}</pre>
							</details>
							{irreversible && (
								<Check
									className={s.warning}
									checked={confirmed}
									disabled={!!pending}
									onCheck={setConfirmed}
								>
									{youtube
										? label(
												"댓글과 답글을 영구적으로 숨깁니다. 되돌릴 수 없음을 확인했습니다.",
												"I understand that this permanently hides the comment and its replies.",
											)
										: label(
												"댓글을 영구적으로 삭제합니다. 되돌릴 수 없음을 확인했습니다.",
												"I understand that this permanently deletes the comment.",
											)}
								</Check>
							)}
						</div>
					)}
				</div>
				{(pending || notice || error || uncertain || draft) && (
					<footer className={s.foot}>
						<div role="status" data-testid="manage-status">
							{pending && (
								<>
									<LoaderIcon spinning inline size={12} />{" "}
								</>
							)}
							{pending === "review" && label("검토 중", "Reviewing…")}
							{pending === "apply" && label("적용 중", "Applying…")}
							{notice && <div>{notice}</div>}
							{error && <div className={s.error}>{error}</div>}
							{uncertain && (
								<div className={s.error}>
									{label(
										"처리 결과를 확인할 수 없습니다. 다시 보내지 말고 서비스에서 확인하세요.",
										"The result is unknown. Check the service before sending again.",
									)}
									{cause.map((line) => (
										<div key={line}>{line}</div>
									))}
								</div>
							)}
						</div>
						{draft && (
							<div className={s.row}>
								<Button disabled={!!pending} onClick={() => setDraft(null)}>
									{label("다시 편집", "Edit")}
								</Button>
								<Button
									variant="primary"
									data-testid="manage-apply"
									disabled={!!pending || (irreversible && !confirmed)}
									onClick={() => void apply()}
								>
									{irreversible
										? youtube
											? label("댓글과 답글 거부", "Reject thread")
											: label("댓글 삭제", "Delete comment")
										: label("검토한 변경 적용", "Apply reviewed changes")}
								</Button>
							</div>
						)}
					</footer>
				)}
			</div>
		</Dialog>
	);
}
