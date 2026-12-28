import {
	POST_FILE_BYTES,
	POST_FILE_MIB,
} from "@fishcut/core/publishing/manage-limits";
import { type ChangeEvent, useEffect, useState } from "react";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { tr as label } from "@/shared/lib/page-language.ts";
import { whileLive } from "@/shared/lib/while-live.ts";
import { Button, Skeleton, SkeletonBlock, SkeletonLine } from "@/shared/ui";
import s from "./ManagePost.module.css";
import {
	type EditorProps,
	fieldsFor,
	futureTime,
	localTime,
	metadataChanges,
	type VideoInfo,
} from "./manage-post-model.ts";

const FORMS = [
	["metadata", Metadata],
	["schedule", Schedule],
	["thumbnail", Thumbnail],
	["caption", Caption],
] as const;
export type VideoTab = (typeof FORMS)[number][0];

export function ManageVideo({
	channelId,
	videoId,
	tab,
	review,
}: EditorProps & { tab: VideoTab }) {
	const [video, setVideo] = useState<VideoInfo>();
	const [error, setError] = useState("");
	useEffect(
		() =>
			whileLive(
				daemon.publishManageRead<VideoInfo>(channelId, "video_get", {
					video_id: videoId,
				}),
				(info) => {
					if (info.video_id !== videoId)
						setError(
							label(
								"선택한 영상의 정보를 확인할 수 없습니다.",
								"Could not verify the selected video.",
							),
						);
					else
						setVideo({
							...info,
							title: info.title ?? "",
							description: info.description ?? "",
						});
				},
				(e) => setError(errorMessage(e)),
			),
		[channelId, videoId],
	);
	if (error)
		return (
			<div role="alert" className={s.error}>
				{error}
			</div>
		);
	if (!video)
		return (
			<Skeleton label={label("영상 정보를 읽는 중", "Loading video…")}>
				<SkeletonBlock height={120} />
				<SkeletonLine width="80%" />
				<SkeletonLine width="60%" />
			</Skeleton>
		);
	return (
		<>
			{tab !== "metadata" && <strong>{video.title}</strong>}
			{FORMS.map(([id, Form]) => (
				<div key={id} hidden={tab !== id}>
					<Form video={video} review={review} />
				</div>
			))}
			{(tab === "thumbnail" || tab === "metadata") && (
				<div className={s.hint}>
					<a
						href={`https://studio.youtube.com/video/${encodeURIComponent(videoId)}/edit`}
						target="_blank"
						rel="noreferrer"
					>
						{label("YouTube Studio에서 열기", "Open in YouTube Studio")}
					</a>{" "}
					{label(
						"제목과 썸네일 A/B 테스트는 지원되는 일반 영상에서만 가능합니다. Shorts는 제외됩니다.",
						"Studio offers title and thumbnail A/B tests for eligible long-form videos. Shorts are excluded.",
					)}
				</div>
			)}
		</>
	);
}

interface VideoProps {
	video: VideoInfo;
	review: EditorProps["review"];
}

function Metadata({ video, review }: VideoProps) {
	const [fields, setFields] = useState(() => fieldsFor(video));
	const edit = (key: keyof typeof fields) => ({
		value: fields[key],
		onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
			setFields({ ...fields, [key]: e.target.value }),
	});
	const change = metadataChanges(video, fields);
	const disabled =
		!Object.keys(change).length ||
		!fields.title.trim() ||
		(change.category_id !== undefined && !/^\d{1,10}$/.test(fields.category));
	return (
		<div className={s.form}>
			<label>
				{label("제목", "Title")}
				<input {...edit("title")} />
			</label>
			<label>
				{label("설명", "Description")}
				<textarea rows={4} {...edit("description")} />
			</label>
			<label>
				{label("태그 (한 줄에 하나)", "Tags (one per line)")}
				<textarea rows={2} {...edit("tags")} />
			</label>
			<label>
				{label("YouTube 카테고리 ID", "YouTube category ID")}
				<input inputMode="numeric" {...edit("category")} />
			</label>
			<div className={s.row}>
				<Button
					variant="primary"
					disabled={disabled}
					onClick={() =>
						review({
							...change,
							action: "metadata_update",
							video_id: video.video_id,
						})
					}
				>
					{label("게시 글 변경 검토", "Review details")}
				</Button>
			</div>
		</div>
	);
}

function Schedule({ video, review }: VideoProps) {
	const current = video.publish_at;
	const [time, setTime] = useState(current ? localTime(current) : "");
	const instant = futureTime(time);
	if (video.privacy !== "private")
		return (
			<div className={s.hint}>
				{label(
					"한 번도 공개한 적 없는 비공개 영상만 예약 공개할 수 있습니다.",
					"Only private videos that have never been published can be scheduled.",
				)}
			</div>
		);
	return (
		<div className={s.form}>
			<span>
				{current
					? label("현재 예약 시각", "Current schedule") +
						" " +
						new Date(current).toLocaleString()
					: label(
							"예약하지 않은 비공개 영상입니다.",
							"Private video with no scheduled release.",
						)}
			</span>
			<label>
				{label("공개 시각", "Publish at")} (
				{Intl.DateTimeFormat().resolvedOptions().timeZone})
				<input
					type="datetime-local"
					value={time}
					onChange={(e) => setTime(e.target.value)}
				/>
			</label>
			{time && !instant && (
				<span className={s.error}>
					{label(
						"앞으로 공개할 시각을 확인하세요.",
						"Choose a valid time in the future.",
					)}
				</span>
			)}
			{current && (
				<span className={s.hint}>
					{label(
						"예약을 취소하면 영상은 비공개로 유지됩니다.",
						"Canceling the schedule keeps the video private.",
					)}
				</span>
			)}
			<div className={s.row}>
				{current && (
					<Button
						onClick={() =>
							review({ action: "schedule_cancel", video_id: video.video_id })
						}
					>
						{label("예약 취소 검토", "Review cancellation")}
					</Button>
				)}
				<Button
					variant="primary"
					disabled={!instant || (!!current && time === localTime(current))}
					onClick={() => {
						const publishAt = futureTime(time);
						if (publishAt)
							review({
								action: "schedule_set",
								video_id: video.video_id,
								publish_at: publishAt,
							});
					}}
				>
					{label("예약 공개 검토", "Review schedule")}
				</Button>
			</div>
		</div>
	);
}

// Nothing leaves the browser until the user requests a review.
function useFile(image: boolean) {
	const [file, setFile] = useState<File>();
	const [value, setValue] = useState("");
	const [error, setError] = useState("");
	useEffect(() => {
		if (!file) return;
		if (!file.size || file.size > POST_FILE_BYTES) {
			setError(
				label(
					`비어 있지 않은 ${POST_FILE_MIB} MiB 이하 파일을 선택하세요.`,
					`Choose a nonempty file up to ${POST_FILE_MIB} MiB.`,
				),
			);
			return;
		}
		const reader = new FileReader();
		reader.onload = () => setValue(String(reader.result));
		reader.onerror = () =>
			setError(label("파일을 읽지 못했습니다.", "Could not read the file."));
		if (image) reader.readAsDataURL(file);
		else reader.readAsText(file);
		return () => reader.abort();
	}, [file, image]);

	return {
		value,
		setValue,
		input: (
			<>
				<label>
					{image
						? label("썸네일 이미지 (JPEG, PNG)", "Thumbnail image (JPEG, PNG)")
						: label("자막 파일 (SRT, VTT)", "Caption file (SRT, VTT)")}
					<input
						type="file"
						accept={image ? "image/jpeg,image/png" : ".srt,.vtt"}
						onChange={(e) => {
							setValue("");
							setError("");
							setFile(e.currentTarget.files?.[0]);
						}}
					/>
				</label>
				{error && (
					<span role="alert" className={s.error}>
						{error}
					</span>
				)}
			</>
		),
	};
}

function Thumbnail({ video, review }: VideoProps) {
	const { input, value } = useFile(true);
	const image = /^data:image\/(jpeg|png);base64,/.test(value);
	const processing = video.processing_status !== "succeeded";
	return (
		<div className={s.form}>
			{processing && (
				<span className={s.hint}>
					{label(
						"YouTube에서 영상 처리를 마친 뒤 다시 열어 주세요.",
						"Reopen once YouTube has finished processing the video.",
					)}
				</span>
			)}
			{input}
			{value &&
				(image ? (
					<img
						className={s.image}
						src={value}
						alt={label("새 썸네일 미리보기", "New thumbnail preview")}
					/>
				) : (
					<span className={s.error}>
						{label(
							"JPEG 또는 PNG 파일을 선택하세요.",
							"Select a JPEG or PNG image.",
						)}
					</span>
				))}
			<div className={s.row}>
				<Button
					variant="primary"
					disabled={!image || processing}
					onClick={() =>
						review({
							action: "thumbnail_set",
							video_id: video.video_id,
							image_base64: value.slice(value.indexOf(",") + 1),
						})
					}
				>
					{label("썸네일 변경 검토", "Review thumbnail")}
				</Button>
			</div>
		</div>
	);
}

function Caption({ video, review }: VideoProps) {
	const [language, setLanguage] = useState("");
	const [name, setName] = useState("");
	const { input, value, setValue } = useFile(false);
	return (
		<div className={s.form}>
			<label>
				{label("자막 언어 코드", "Caption language code")}
				<input
					value={language}
					placeholder="ko, en, es"
					onChange={(e) => setLanguage(e.target.value)}
				/>
			</label>
			<label>
				{label("자막 이름 (선택)", "Track name (optional)")}
				<input value={name} onChange={(e) => setName(e.target.value)} />
			</label>
			{input}
			<label>
				{label("시간 정보가 있는 자막", "Timed caption text")}
				<textarea
					rows={5}
					value={value}
					onChange={(e) => setValue(e.target.value)}
				/>
			</label>
			<div className={s.row}>
				<Button
					variant="primary"
					disabled={!language.trim() || !value.trim()}
					onClick={() =>
						review({
							action: "caption_add",
							video_id: video.video_id,
							language: language.trim(),
							...(name.trim() ? { name: name.trim() } : {}),
							text: value,
						})
					}
				>
					{label("자막 추가 검토", "Review captions")}
				</Button>
			</div>
		</div>
	);
}
