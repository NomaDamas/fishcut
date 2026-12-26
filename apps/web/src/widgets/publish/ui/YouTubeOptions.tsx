import { youtubeUploadNotice } from "@fishcut/core/publishing/youtube-notice";
import { YOUTUBE_TERMS_URL } from "@/shared/lib";
import { tr } from "@/shared/lib/page-language.ts";
import { Pick } from "./fields.tsx";

export interface YouTubeDraft {
	made_for_kids?: boolean;
	contains_synthetic_media?: boolean;
}

export function YouTubeOptions({
	value,
	change,
}: {
	value: YouTubeDraft;
	change: (next: YouTubeDraft) => void;
}) {
	return (
		<div className="reference-analysis">
			<h4>{tr("YouTube 콘텐츠 설정", "YouTube content settings")}</h4>
			{(
				[
					["made_for_kids", tr("아동용 영상", "Made for kids")],
					[
						"contains_synthetic_media",
						tr("변경 또는 합성", "Altered or synthetic"),
					],
				] as const
			).map(([key, label]) => (
				<Pick
					key={key}
					label={label}
					data-testid={`publish-${key.replaceAll("_", "-")}`}
					value={String(value[key] ?? false)}
					onPick={(yes) => change({ ...value, [key]: yes === "true" })}
					options={[
						["false", tr("아니요", "No")],
						["true", tr("예", "Yes")],
					]}
				/>
			))}
			<small className="dim">
				{tr(
					"실제처럼 보이거나 들리도록 인물, 사건, 장소를 변경하거나 합성했다면 ‘변경 또는 합성’에 ‘예’를 선택하세요.",
					"Choose Yes for altered or synthetic content if it realistically depicts a person, event or place in a way that did not happen.",
				)}
			</small>
		</div>
	);
}

export function YouTubeUploadNotice({
	id,
	action,
}: {
	id: string;
	action: string;
}) {
	const notice = youtubeUploadNotice(action, tr("ko", "en"));
	return (
		<small
			id={id}
			className="publish-youtube-notice"
			data-testid="publish-youtube-notice"
		>
			{notice.before}
			<a href={YOUTUBE_TERMS_URL} target="_blank" rel="noreferrer">
				{notice.link}
			</a>
			{notice.after}
		</small>
	);
}
