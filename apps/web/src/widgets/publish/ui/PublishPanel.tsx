// The 게시 panel of the left rail (glossary 게시, #947): pick a channel, write the words (게시 글), review exactly what would be
// sent, approve that review and upload, then read the history and the numbers (게시 지표). Everything here goes through the
// daemon: connecting is a person's sign-in on the service's page (ConnectChannel), the review is the job publish.review whose
// hash the upload job requires (a changed word, setting or file needs a new review: the button to upload is off until the
// current review is shown), and the numbers are the job publish.metrics. The words are saved as the person leaves a field:
// the daemon makes ONE history step per change (and none for a save that changes nothing); restoring a step is a step too.
// The document is not touched. No token or secret is on this page: the daemon keeps them in the keychain.

import type { Json } from "@fishcut/core/kernel";
import type { Privacy } from "@fishcut/core/publishing";
import { copyLabelText } from "@fishcut/core/publishing/copy-labels";
import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { ChannelPicker, useVideoChannel } from "@/features/channel-voice";
import { daemon, jobProgressText, runJob, useCli } from "@/shared/api";
import {
	errorMessage,
	GAP_LABEL,
	type MetricName,
	metricLabel,
	publishJobError,
	serviceName,
} from "@/shared/lib";
import { tr } from "@/shared/lib/page-language.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button, LoaderIcon } from "@/shared/ui";
import {
	ConnectChannel,
	ConnectionStatus,
	useConnection,
} from "./ConnectChannel.tsx";
import { Field, Pick } from "./fields.tsx";
import {
	type InstagramDraft,
	InstagramOptions,
	instagramParams,
} from "./InstagramOptions.tsx";
import { ManagePost } from "./ManagePost.tsx";
import { futureTime } from "./manage-post-model.ts";
import { NarrationLine, type PublishNarration } from "./NarrationLine.tsx";
import { PreserveNote } from "./PreserveNote.tsx";
import { PublishFailureText, publishStatus } from "./PublishFailure.tsx";
import {
	localTime,
	PublishSchedules,
	PublishTiming,
} from "./PublishSchedule.tsx";
import {
	directProblem,
	type TikTokDraft,
	TikTokOptions,
	tiktokParams,
} from "./TikTokOptions.tsx";
import { usePublishCopy } from "./use-publish-copy.ts";
import {
	type YouTubeDraft,
	YouTubeOptions,
	YouTubeUploadNotice,
} from "./YouTubeOptions.tsx";

type State = Awaited<ReturnType<typeof daemon.publishing>>;
type PreviewState = "idle" | "loading" | "ready" | "buffering" | "error";

const PRIVACY_LABEL: Record<Privacy, string> = {
	private: "비공개",
	unlisted: "일부 공개",
	public: "공개",
};

interface Review {
	lines: string[];
	problems: string[];
	approval: string;
	file?: { durationSeconds?: number; sha256?: string };
	/** Instagram: how the reel would be sent; null for the other services (the daemon says it, the page never guesses). */
	delivery?: "drive" | "direct" | null;
	/** The direct upload's limit in seconds (core's one constant, sent with the review). */
	direct_limit_seconds?: number;
}

export function PublishPanel({
	projectId,
	exportId,
	channelRevision = "",
	narration,
}: {
	projectId: string;
	exportId?: string | null;
	/** Another value when the 올릴 채널 of this video is to be read again. */
	channelRevision?: string;
	/** Undefined for a video without a narration track. */
	narration?: PublishNarration | undefined;
}) {
	const cli = useCli();
	const [state, setState] = useState<State | null>(null);
	const copy = usePublishCopy(projectId);
	const { title, description, tags, pinned, refresh } = copy;
	const videoChannel = useVideoChannel(projectId, channelRevision);
	const [privacy, setPrivacy] = useState<Privacy | "">("");
	const [when, setWhen] = useState<string | null>(null);
	const [scheduleVersion, setScheduleVersion] = useState(0);
	const [instagram, setInstagram] = useState<InstagramDraft>({});
	const [youtubeDraft, setYoutubeDraft] = useState<YouTubeDraft>({});
	const noticeId = useId();
	const [tiktok, setTikTok] = useState<TikTokDraft>({});
	const [previewReady, setPreviewReady] = useState(false);
	const [previewState, setPreviewState] = useState<PreviewState>("idle");
	const [otherId, setOtherId] = useState("");
	const editVersion = useRef(0);
	const [review, setReview] = useState<Review | null>(null);
	// the buttons are pinned below the scrolling body: a new review comes into view there
	const reviewBox = useRef<HTMLDivElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new review is the signal; the box is read from the ref
	useEffect(() => {
		reviewBox.current?.scrollIntoView({ block: "nearest" });
	}, [review]);
	const [busy, setBusy] = useState<string | null>(null);
	const [message, setMessage] = useState("");
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		const [s] = await Promise.all([daemon.publishing(), refresh()]);
		setState(s);
	}, [refresh]);

	useEffect(
		() =>
			whileLive(
				load(),
				() => {},
				(e) => setError(errorMessage(e)),
			),
		[load],
	);

	/** Whether `work` went through; a failure is said in the status line. */
	const went = async (work: () => Promise<void>): Promise<boolean> => {
		try {
			await work();
			return true;
		} catch (e) {
			setError(errorMessage(e));
			return false;
		}
	};
	const reload = async () => {
		await went(load);
	};
	const driveFlow = useConnection(reload);
	const drive = state?.drive;

	const channels = state?.channels ?? [];
	// the channel this video goes to (#2290), else one to begin with: publishing needs one. None before the daemon has said
	// which, so that the panel does not open on a channel it leaves at once
	const channel =
		videoChannel.channels || videoChannel.error
			? (channels.find((c) => c.id === videoChannel.shown?.id) ??
				channels.find((c) => c.connected) ??
				channels[0])
			: undefined;

	const youtube = channel?.platform === "youtube";
	const direct = channel?.platform === "tiktok" && !!tiktok.direct;
	const draft = channel?.platform === "tiktok" && !tiktok.direct;
	const at = when === null ? undefined : futureTime(when);
	const timingError = when !== null && !at;
	const incomplete = timingError || (direct && !!directProblem(tiktok));
	const destination: Record<string, Json> = { channel: channel?.id ?? "" };
	if (youtube) {
		Object.assign(destination, youtubeDraft);
		if (at) {
			destination.privacy = "private";
			destination.publish_at = at;
		} else if (privacy) destination.privacy = privacy;
	} else if (channel?.platform === "instagram")
		Object.assign(destination, instagramParams(instagram));
	else if (channel?.platform === "tiktok")
		Object.assign(destination, tiktokParams(tiktok));
	const defaultPrivacy = channel?.defaults?.privacyStatus ?? "private";
	const uploadLabel =
		when !== null
			? youtube
				? tr("올리고 예약 공개", "Schedule release")
				: draft
					? tr("초안 전송 예약", "Schedule draft")
					: tr("게시 예약", "Schedule upload")
			: draft
				? tr("초안 보내기", "Send draft")
				: tr("검토한 그대로 올리기", "Upload as reviewed");

	const save = () => {
		setError(null);
		return went(copy.save);
	};

	const invalidateReview = useCallback(() => {
		editVersion.current++;
		setPreviewReady(false);
		setPreviewState("idle");
		setReview(null);
	}, []);
	const edited = useCallback(() => {
		invalidateReview();
		setMessage("");
		setTikTok((d) => (d.consent ? { ...d, consent: false } : d));
	}, [invalidateReview]);
	useEffect(() => {
		if (exportId) edited();
	}, [edited, exportId]);
	// what is set for one channel is nothing to another, wherever the other was picked
	const channelId = channel?.id;
	const before = useRef(channelId);
	useLayoutEffect(() => {
		const left = before.current;
		before.current = channelId;
		if (left === undefined || left === channelId) return;
		setWhen(null);
		setTikTok({});
		setInstagram({});
		setYoutubeDraft({});
		setOtherId("");
		setPrivacy("");
		edited();
	}, [channelId, edited]);

	// Each approval and the TikTok account choices belong to exactly one attempted send.
	const sent = () => {
		invalidateReview();
		if (direct) setTikTok({});
	};

	const restore = (index: number) => {
		edited();
		setError(null);
		return went(() => copy.restore(index));
	};
	const write: typeof copy.edit = (field, value) => {
		copy.edit(field, value);
		edited();
	};

	const job = async (
		what: string,
		type: string,
		params: Record<string, Json>,
	) => {
		setBusy(what);
		setError(null);
		/** The job's own text, which names the publish record the sentence for its code does not. */
		let text = "";
		try {
			return await runJob(projectId, type, params, (j) => {
				if (typeof j.error === "string") text = j.error;
				setMessage(jobProgressText(j));
			});
		} catch (e) {
			setError(publishJobError(errorMessage(e), text));
			return null;
		} finally {
			setBusy(null);
		}
	};

	const doReview = async () => {
		if (!channel || incomplete) return;
		invalidateReview();
		const version = editVersion.current;
		if (!(await save()) || version !== editVersion.current) return;
		const done = await job("review", "publish.review", destination);
		if (done && version === editVersion.current) {
			const next = done.result as unknown as Review;
			if (
				direct &&
				review?.file?.sha256 &&
				review.file.sha256 !== next.file?.sha256
			) {
				edited();
				setError(
					tr(
						"검토한 영상이 바뀌었습니다. 새 영상을 확인하고 다시 동의하세요.",
						"This video changed. Confirm the new video and give your consent again.",
					),
				);
				return;
			}
			setReview(next);
			setMessage(
				tr(
					"검토한 내용과 시각을 확인하세요.",
					"Check the reviewed content and time.",
				),
			);
		}
	};

	const doUpload = async () => {
		if (!channel || !review || incomplete || (direct && !previewReady)) return;
		if (at && Date.parse(at) <= Date.now()) {
			edited();
			setError(
				tr(
					"예약 시각이 지났습니다. 새 시각으로 다시 검토하세요.",
					"That time has passed. Choose a new time and review it again.",
				),
			);
			return;
		}
		if (!youtube && at) {
			setBusy("upload");
			setError(null);
			setMessage(tr("예약 중", "Scheduling"));
			try {
				const scheduled = await daemon.createPublishSchedule(
					projectId,
					{ ...destination, approval: review.approval },
					at,
				);
				setMessage(
					tr(
						`${localTime(scheduled.at)}에 ${draft ? "초안 전송을" : "게시를"} 예약했습니다.`,
						`${draft ? "Draft" : "Upload"} scheduled for ${localTime(scheduled.at)}.`,
					),
				);
			} catch (e) {
				setError(errorMessage(e));
			} finally {
				setScheduleVersion((n) => n + 1);
				sent();
				setBusy(null);
			}
			return;
		}
		const done = await job("upload", "publish.upload", {
			...destination,
			approval: review.approval,
		});
		sent();
		if (done) {
			const record = (
				done.result as { record?: { id?: string; status?: string } }
			)?.record;
			// the job is done but the publish is not known to be: never in the words of a success
			if (record?.status !== "complete")
				setError(
					tr(
						`게시됐는지 확인하지 못했습니다. 서비스에서 확인하기 전에는 다시 보내지 마세요. 이유는 게시 기록 ${record?.id ?? ""}에 있습니다.`,
						`Could not confirm whether this was published. Check the service before sending again. See publishing record ${record?.id ?? ""} for the reason.`,
					),
				);
			setMessage(
				record?.status === "complete"
					? at
						? tr(
								`비공개로 올렸습니다. YouTube 공개 예정 시각은 ${localTime(at)}입니다.`,
								`Uploaded privately. YouTube will publish at ${localTime(at)}.`,
							)
						: tr("올렸습니다", "Uploaded")
					: "",
			);
		}
		// a failed upload left a record too: the list below shows its step, reason and numbers
		try {
			await load();
		} catch (e) {
			setError((now) => now ?? errorMessage(e));
		}
	};

	const fetchMetrics = async (recordId: string) => {
		const done = await job(`metrics-${recordId}`, "publish.metrics", {
			record: recordId,
		});
		if (done) {
			setMessage("지표를 읽었습니다");
			await reload();
		}
	};

	const reloadState = async () => setState(await daemon.publishing());
	const openRecord = async (id: string) => {
		await reloadState();
		window.requestAnimationFrame(() => {
			const target = document.getElementById(`publish-record-${id}`);
			if (target) {
				target.focus();
				target.scrollIntoView({ block: "nearest" });
			} else
				setError(
					tr(
						"해당 게시 기록을 찾지 못했습니다.",
						"This publishing record is unavailable.",
					),
				);
		});
	};

	const records = (state?.records ?? []).filter((r) => r.platform);

	return (
		<section
			className="publish-panel reference-panel"
			aria-label="게시"
			data-testid="publish"
		>
			<div className="publish-scroll">
				<header className="studio-layers-head">
					<b>게시</b>
				</header>

				<div className="reference-analysis">
					<h4>채널</h4>
					<ConnectChannel onConnected={() => void reload()} />
					{channels.length === 0 ? (
						<small className="dim" data-testid="publish-no-channel">
							연결한 채널이 없습니다
						</small>
					) : (
						<div className="publish-field">
							<span aria-hidden="true">올릴 채널</span>
							<ChannelPicker
								testId="publish-channel"
								channels={channels}
								value={channel?.id}
								noteOf={({ platform, connected }) =>
									connected
										? serviceName(platform)
										: `${serviceName(platform)}, 다시 연결 필요`
								}
								onPick={(id) => void went(() => videoChannel.pick(id))}
							/>
						</div>
					)}
					{narration ? (
						<NarrationLine
							narration={narration}
							channelVoice={
								videoChannel.channels?.find((c) => c.id === channel?.id)
									?.voice_preset
							}
						/>
					) : null}
					{channel ? (
						<small className="dim" data-testid="publish-disconnect-command">
							연결 해제는 터미널에서 합니다(이 화면의 세션만으로는 토큰을 지우지
							않습니다):{" "}
							<code>{cli.command(`publish disconnect ${channel.id}`)}</code>
							{cli.menuNote ? ` ${cli.menuNote}` : ""}
						</small>
					) : null}
					{channel ? (
						<PreserveNote
							platform={channel.platform}
							hasAccount={Boolean(channel.account?.id)}
							testId="publish-preserve-note"
						/>
					) : null}
				</div>

				<div className="reference-analysis" data-testid="publish-drive">
					<h4>Google Drive</h4>
					{drive?.connected ? (
						<>
							<small data-testid="publish-drive-state">
								연결됨{drive.account?.email ? `: ${drive.account.email}` : ""}.
								Instagram 릴스는 Drive의 "{drive.folder}" 폴더에 올린 뒤 링크로
								보내고, 그 사본이 게시 백업으로 남습니다. 파일은 "링크가 있는
								모든 사용자"가 볼 수 있습니다.
							</small>
							<small className="dim" data-testid="publish-drive-disconnect">
								연결 해제는 터미널에서 합니다:{" "}
								<code>{cli.command("publish drive disconnect")}</code>
								{cli.menuNote ? ` ${cli.menuNote}` : ""}
							</small>
						</>
					) : (
						<>
							<small className="dim" data-testid="publish-drive-state">
								연결하지 않았습니다. Instagram은 파일을 직접 보내며, 길이가
								한계를 넘는 릴스는 이 방법으로 올릴 수 없습니다(한계는 검토에
								나옵니다). Drive를 연결하면 링크로 보내 더 긴 릴스도 올립니다.
							</small>
							<div className="publish-row">
								<button
									type="button"
									data-testid="publish-connect-drive"
									disabled={drive?.configured === false}
									onClick={() => void driveFlow.start("drive")}
								>
									Google Drive 연결
								</button>
							</div>
						</>
					)}
					<ConnectionStatus flow={driveFlow} />
					{channel?.platform === "instagram" ? (
						<small data-testid="publish-path">
							올리는 길:{" "}
							{drive?.connected
								? "Google Drive 링크"
								: "Instagram으로 직접 전송"}
						</small>
					) : null}
				</div>

				<div className="reference-analysis" data-testid="publish-copy">
					<h4>게시 글</h4>
					<Field
						label="제목"
						data-testid="publish-title"
						value={title}
						onText={(text) => write("title", text)}
						onBlur={() => void save()}
					/>
					<label className="publish-field">
						<span>설명</span>
						<textarea
							className="insp-textarea"
							data-testid="publish-description"
							rows={3}
							value={description}
							onChange={(e) => write("description", e.currentTarget.value)}
							onBlur={() => void save()}
						/>
					</label>
					<div className="publish-field">
						<span>태그</span>
						<div data-testid="publish-tags">
							{[...tags, ""].map((tag, index) => (
								// biome-ignore lint/suspicious/noArrayIndexKey: the editable slot keeps focus while its text changes; duplicate tags are valid.
								<div key={index} className="publish-row">
									<input
										className="insp-input"
										aria-label={
											index === tags.length ? "새 태그" : `태그 ${index + 1}`
										}
										placeholder={index === tags.length ? "새 태그" : undefined}
										value={tag}
										onChange={(e) => {
											const next = tags.slice();
											next[index] = e.currentTarget.value;
											write("tags", next);
										}}
										onBlur={() => void save()}
									/>
									{index < tags.length && (
										<button
											type="button"
											aria-label={`태그 ${index + 1} 삭제`}
											onClick={() => {
												write(
													"tags",
													tags.filter((_, i) => i !== index),
												);
												void save();
											}}
										>
											삭제
										</button>
									)}
								</div>
							))}
						</div>
					</div>
					<Field
						label="고정 댓글"
						data-testid="publish-pinned"
						value={pinned}
						onText={(text) => write("pinned_comment", text)}
						onBlur={() => void save()}
					/>
					{youtube ? (
						<Pick<Privacy | "">
							label="공개 범위"
							data-testid="publish-privacy"
							disabled={when !== null}
							value={when !== null ? "private" : privacy}
							onPick={(next) => {
								setPrivacy(next);
								edited();
							}}
							options={[
								["", `채널 기본값 (${PRIVACY_LABEL[defaultPrivacy]})`],
								...(Object.entries(PRIVACY_LABEL) as [Privacy, string][]),
							]}
						/>
					) : channel?.platform === "instagram" ? (
						<div className="publish-field">
							<span>공개 범위</span>
							<span>
								{instagram.trial
									? tr("비팔로워 우선", "Non-followers first")
									: "공개"}
							</span>
						</div>
					) : null}
				</div>

				{youtube && (
					<YouTubeOptions
						value={youtubeDraft}
						change={(next) => {
							edited();
							setYoutubeDraft(next);
						}}
					/>
				)}
				{channel?.platform === "instagram" && (
					<InstagramOptions
						key={channel.id}
						channelId={channel.id}
						value={instagram}
						change={(patch) => {
							edited();
							setInstagram((d) => ({ ...d, ...patch }));
						}}
					/>
				)}
				{channel?.platform === "tiktok" && (
					<TikTokOptions
						key={channel.id}
						channelId={channel.id}
						value={tiktok}
						change={(next) => {
							edited();
							setTikTok(next);
						}}
					/>
				)}
				{channel && (
					<PublishTiming
						value={when}
						youtube={youtube}
						draft={draft}
						onChange={(time) => {
							edited();
							setWhen(time);
						}}
					/>
				)}
				{timingError && (
					<small className="reference-error" data-testid="publish-time-error">
						{tr(
							"앞으로의 날짜와 시각을 선택하세요.",
							"Choose a future date and time.",
						)}
					</small>
				)}
				{review ? (
					<div
						className="reference-analysis"
						data-testid="publish-upload-box"
						ref={reviewBox}
					>
						<h4>
							{at
								? youtube
									? tr("YouTube 예약 공개", "Schedule on YouTube")
									: tr("게시 예약", "Schedule upload")
								: tr("올리기", "Upload")}
						</h4>
						{at && (
							<time dateTime={at} data-testid="publish-reviewed-time">
								{localTime(at)}{" "}
								{Intl.DateTimeFormat().resolvedOptions().timeZone}
							</time>
						)}
						{direct && review.file?.sha256 && (
							<>
								<small
									className="publish-status dim"
									data-testid="publish-preview-status"
									role="status"
								>
									{previewState === "buffering" ? (
										<>
											<LoaderIcon spinning inline size={12} />{" "}
											{tr("재생을 기다리는 중", "Waiting for playback")}
										</>
									) : previewState !== "ready" ? (
										<>
											<LoaderIcon spinning inline size={12} />{" "}
											{tr("미리보기를 불러오는 중", "Loading preview")}
										</>
									) : null}
								</small>
								{/* biome-ignore lint/a11y/useMediaCaption: This is a preview of the user's rendered MP4 including any burned-in captions. */}
								<video
									controls
									preload="auto"
									aria-label={tr("게시할 영상", "Reviewed video")}
									aria-busy={
										previewState === "loading" || previewState === "buffering"
									}
									data-preview-state={previewState}
									data-testid="publish-preview"
									src={daemon.publishPreviewUrl(projectId, review.file.sha256)}
									onLoadStart={() => {
										setPreviewReady(false);
										setPreviewState("loading");
									}}
									onLoadedData={() => {
										setPreviewReady(true);
										setPreviewState("ready");
									}}
									onCanPlay={() => {
										setPreviewReady(true);
										setPreviewState("ready");
									}}
									onPlaying={() => {
										setPreviewReady(true);
										setPreviewState("ready");
									}}
									onWaiting={() => {
										setPreviewReady(false);
										setPreviewState("buffering");
									}}
									onStalled={() => {
										setPreviewReady(false);
										setPreviewState("buffering");
									}}
									onError={() => {
										setPreviewReady(false);
										setPreviewState("error");
										edited();
										setError(
											tr(
												"검토한 영상을 열지 못했습니다. 파일을 확인하고 다시 검토하세요.",
												"Cannot preview this video. Check the file and review it again.",
											),
										);
									}}
								/>
							</>
						)}
						{review.delivery ? (
							<small data-testid="publish-length">
								영상 길이{" "}
								{review.file?.durationSeconds === undefined
									? "알 수 없음"
									: `${Math.round(review.file.durationSeconds * 10) / 10}초`}
								, 직접 전송 한계 {review.direct_limit_seconds}초, 올리는 길{" "}
								{review.delivery === "drive"
									? "Google Drive 링크"
									: "Instagram 직접 전송"}
							</small>
						) : null}
						{review.delivery === "direct" &&
						review.file?.durationSeconds !== undefined &&
						review.direct_limit_seconds !== undefined &&
						review.file.durationSeconds > review.direct_limit_seconds ? (
							<small
								className="reference-error"
								data-testid="publish-drive-hint"
							>
								올릴 수 없습니다: 이 길이는 직접 전송으로 올릴 수 없습니다. 위의
								Google Drive를 연결하면 링크로 보내 올릴 수 있습니다.
							</small>
						) : null}
						<ul className="publish-lines" data-testid="publish-review-lines">
							{review.lines
								.filter((l) => !l.startsWith("approval:"))
								.map((l, i) => (
									<li
										// biome-ignore lint/suspicious/noArrayIndexKey: a line's place is its identity; the lines of a caption repeat (blank lines) and never move
										key={i}
										// the lines of a title, description or caption come indented, one per line of the words (core review.ts `field`): keep their spaces
										className={
											l.startsWith(" ") ? "publish-line-block" : undefined
										}
									>
										{l}
									</li>
								))}
							{review.problems.map((p) => (
								<li key={p} className="reference-error">
									{p}
								</li>
							))}
						</ul>
					</div>
				) : null}

				<PublishSchedules
					channels={channels}
					version={scheduleVersion}
					onRecord={openRecord}
				/>
				{channel && (youtube || channel.platform === "instagram") && (
					<details className="reference-analysis">
						<summary>{tr("다른 게시물 관리", "Manage another post")}</summary>
						<Field
							label={tr("영상 ID", "Video ID")}
							data-testid="publish-video-id"
							value={otherId}
							onText={setOtherId}
						/>
						{otherId.trim() && (
							<ManagePost
								key={`${channel.id}:${otherId.trim()}`}
								channelId={channel.id}
								channelName={channel.name}
								platform={channel.platform}
								videoId={otherId.trim()}
								onChanged={reloadState}
							/>
						)}
					</details>
				)}
				<div className="reference-analysis" data-testid="publish-history">
					<h4>글의 변경 기록</h4>
					{copy.history.length ? (
						<ol className="publish-lines" data-testid="publish-copy-history">
							{copy.history.map((s, i) => (
								<li key={s.at + String(i)} data-testid={`publish-step-${i}`}>
									<span>
										{i + 1}. {copyLabelText(s.label)}
									</span>{" "}
									<button
										type="button"
										data-testid={`publish-restore-${i}`}
										onClick={() => void restore(i)}
									>
										이 글로 되돌리기
									</button>
								</li>
							))}
						</ol>
					) : (
						<small className="dim">저장한 글이 없습니다</small>
					)}
					<h4>게시 기록과 지표</h4>
					{records.length === 0 ? (
						<small className="dim">게시 기록이 없습니다</small>
					) : (
						<ul className="publish-lines" data-testid="publish-records">
							{records.map((r) => {
								const snap = state?.metrics[r.id]?.at(-1);
								return (
									<li
										key={r.id}
										id={`publish-record-${r.id}`}
										tabIndex={-1}
										data-testid={`publish-record-${r.id}`}
										data-status={r.status}
									>
										<div>
											{r.title || r.id} - {serviceName(r.platform)}:{" "}
											{publishStatus(r.status)}
											{r.publishAt && (
												<div>
													{tr("예약 공개", "Scheduled for")}{" "}
													<time dateTime={r.publishAt}>
														{localTime(r.publishAt)}
													</time>
												</div>
											)}
											{r.error && <PublishFailureText error={r.error} />}
											{r.warning && <PublishFailureText error={r.warning} />}
											{r.url ? (
												<>
													{" "}
													<a href={r.url} target="_blank" rel="noreferrer">
														열기
													</a>
												</>
											) : null}
										</div>
										{r.status === "complete" ? (
											<>
												{r.postId &&
													(r.platform === "youtube" ||
														r.platform === "instagram") && (
														<ManagePost
															channelId={r.channelId}
															channelName={
																channels.find((c) => c.id === r.channelId)
																	?.name ?? r.channelId
															}
															platform={r.platform}
															videoId={r.postId}
															onChanged={reloadState}
														/>
													)}
												<button
													type="button"
													data-testid={`publish-metrics-fetch-${r.id}`}
													disabled={busy !== null}
													onClick={() => void fetchMetrics(r.id)}
												>
													지표 읽기
												</button>
												{snap ? (
													<dl
														className="publish-metrics"
														data-testid={`publish-metrics-${r.id}`}
														data-fetched-at={snap.fetchedAt}
													>
														{Object.entries(snap.values).map(([k, v]) => (
															<div
																key={k}
																data-testid={`publish-metric-${r.id}-${k}`}
																data-value={v}
															>
																<dt>{metricLabel(k as MetricName)}</dt>
																<dd>{v}</dd>
															</div>
														))}
														{snap.gaps.map((g) => (
															<div
																key={g.metric}
																className="dim"
																data-testid={`publish-gap-${r.id}-${g.metric}`}
																data-reason={g.reason}
															>
																<dt>{metricLabel(g.metric)}</dt>
																<dd>{GAP_LABEL[g.reason]}</dd>
															</div>
														))}
													</dl>
												) : null}
											</>
										) : null}
									</li>
								);
							})}
						</ul>
					)}
				</div>
			</div>
			<div className="publish-footer" data-testid="publish-actions">
				{youtube && <YouTubeUploadNotice id={noticeId} action={uploadLabel} />}
				<small
					className={`publish-status ${error ? "reference-error" : "dim"}`}
					data-testid="publish-status"
					role="status"
				>
					{error ?? message}
				</small>
				<div className="publish-actions">
					<Button
						data-testid="publish-review"
						disabled={!channel || busy !== null || incomplete}
						icon={busy === "review" ? <LoaderIcon spinning /> : undefined}
						onClick={() => void doReview()}
					>
						{busy === "review"
							? tr("검토 중", "Reviewing")
							: tr("검토", "Review")}
					</Button>
					<Button
						variant="primary"
						data-testid="publish-upload"
						icon={busy === "upload" ? <LoaderIcon spinning /> : undefined}
						aria-describedby={youtube ? noticeId : undefined}
						disabled={
							!review ||
							review.problems.length > 0 ||
							busy !== null ||
							incomplete ||
							(direct && !previewReady)
						}
						onClick={() => void doUpload()}
					>
						{busy === "upload"
							? at && !youtube
								? tr("예약 중", "Scheduling")
								: tr("올리는 중", "Uploading")
							: uploadLabel}
					</Button>
				</div>
			</div>
		</section>
	);
}
