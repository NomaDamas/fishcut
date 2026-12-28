import type { Json } from "@fishcut/core/kernel";
import { useState } from "react";
import { daemon } from "@/shared/api";
import { tr } from "@/shared/lib/page-language.ts";
import { useWork } from "@/shared/lib/use-work.ts";
import { Button, LoaderIcon, Radio, RadioGroup } from "@/shared/ui";
import { Check } from "@/shared/ui/Check.tsx";
import { Field, Pick } from "./fields.tsx";

type Audio = {
	audio_id: string;
	title: string;
	display_artist?: string;
	ig_username?: string;
	duration_in_ms?: number;
};

export interface InstagramDraft {
	trial?: string;
	cover?: string;
	offset?: string;
	collaborators?: string;
	ai?: boolean;
	audio?: Audio | null;
	musicVolume?: string;
	originalVolume?: string;
	feed?: string;
}

export function instagramParams(draft: InstagramDraft): Record<string, Json> {
	const params: Record<string, Json> = {};
	if (draft.trial) params.trial_params = { graduation_strategy: draft.trial };
	if (draft.cover?.trim()) params.cover_url = draft.cover.trim();
	if (draft.offset) params.thumb_offset = Number(draft.offset);
	if (draft.collaborators?.trim())
		params.collaborators = draft.collaborators
			.split(",")
			.map((s) => s.trim().replace(/^@/, ""));
	if (draft.ai) params.ai_generated = true;
	if (draft.feed) params.share_to_feed = draft.feed === "yes";
	if (draft.audio)
		params.audio_configuration = {
			audio_id: draft.audio.audio_id,
			...(draft.musicVolume ? { audio_volume: Number(draft.musicVolume) } : {}),
			...(draft.originalVolume
				? { video_volume: Number(draft.originalVolume) }
				: {}),
		};
	return params;
}

function AudioSearch({
	channelId,
	value,
	change,
}: {
	channelId: string;
	value: InstagramDraft;
	change: (patch: InstagramDraft) => void;
}) {
	const [kind, setKind] = useState("music");
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<Audio[]>();
	const { busy: loading, error, run } = useWork();
	const search = () =>
		run(async () => {
			setResults(undefined);
			const result = await daemon.publishManageRead<{ audio: Audio[] }>(
				channelId,
				"audio_search",
				{
					audio_type: kind,
					...(query.trim() ? { search_query: query.trim() } : {}),
				},
			);
			setResults(result.audio);
		});
	const volume = (key: "musicVolume" | "originalVolume", label: string) => (
		<Field
			label={label}
			type="number"
			min="1"
			max="100"
			placeholder="1~100"
			value={value[key] ?? ""}
			onText={(percent) => change({ [key]: percent })}
		/>
	);
	return (
		<details>
			<summary>
				{tr("Instagram 음원", "Instagram audio")} {value.audio?.title}
			</summary>
			<small className="dim">
				{tr(
					"음원을 찾을 수 없으면 채널 연결 옵션에서 Instagram 음원을 선택하고 다시 연결하세요.",
					"If audio access is missing, select Instagram audio under Channel connection options and reconnect.",
				)}
			</small>
			<Pick
				label={tr("유형", "Type")}
				disabled={loading}
				value={kind}
				onPick={(next) => {
					setKind(next);
					setResults(undefined);
				}}
				options={[
					["music", tr("음악", "Music")],
					["original_sound", tr("원본 오디오", "Original sound")],
				]}
			/>
			<div className="publish-row">
				<input
					className="insp-input"
					disabled={loading}
					aria-label={tr("음원 검색어", "Audio query")}
					value={query}
					placeholder={tr("비우면 인기 음원", "Leave blank for trending audio")}
					onChange={(e) => {
						setQuery(e.currentTarget.value);
						setResults(undefined);
					}}
				/>
				<Button
					disabled={loading}
					icon={loading ? <LoaderIcon spinning /> : undefined}
					onClick={() => void search()}
				>
					{loading ? tr("찾는 중", "Searching") : tr("음원 찾기", "Find audio")}
				</Button>
			</div>
			{error && (
				<small className="reference-error" role="alert">
					{error}
				</small>
			)}
			{results?.length === 0 && (
				<small className="dim">
					{tr("일치하는 음원이 없습니다.", "No matching audio.")}
				</small>
			)}
			{results?.length ? (
				<RadioGroup
					value={value.audio?.audio_id ?? ""}
					onValueChange={(audioId) => {
						const track = results.find((item) => item.audio_id === audioId);
						if (track) change({ audio: track });
					}}
					aria-label={tr("음원 검색 결과", "Audio search results")}
				>
					{results.map((track) => (
						<label className="reference-check" key={track.audio_id}>
							<Radio value={track.audio_id} disabled={loading} />
							{track.title} {track.display_artist ?? track.ig_username}
						</label>
					))}
				</RadioGroup>
			) : null}
			{value.audio && (
				<>
					<div className="publish-row">
						{value.audio.title}
						<Button onClick={() => change({ audio: null })}>
							{tr("선택 해제", "Clear selection")}
						</Button>
					</div>
					{volume("musicVolume", tr("음원 음량", "Music volume"))}
					{volume("originalVolume", tr("원본 음량", "Video volume"))}
				</>
			)}
		</details>
	);
}

export function InstagramOptions({
	channelId,
	value,
	change,
}: {
	channelId: string;
	value: InstagramDraft;
	change: (patch: InstagramDraft) => void;
}) {
	return (
		<div className="reference-analysis">
			<h4>{tr("릴스 설정", "Reel settings")}</h4>
			<Pick
				label={tr("공개 방식", "Audience")}
				data-testid="publish-ig-trial"
				value={value.trial ?? ""}
				onPick={(trial) => change({ trial })}
				options={[
					["", tr("일반 릴스", "Regular Reel")],
					["MANUAL", tr("트라이얼 / 직접 전체 공개", "Trial / Share manually")],
					[
						"SS_PERFORMANCE",
						tr(
							"트라이얼 / 성과에 따라 자동 공개",
							"Trial / Share based on performance",
						),
					],
				]}
			/>
			{value.trial && (
				<small className="dim">
					{value.trial === "MANUAL"
						? tr(
								"비팔로워에게 먼저 공개합니다. Instagram 앱에서 전체 공개로 전환하세요.",
								"Show to non-followers first. Share with followers later in Instagram.",
							)
						: tr(
								"비팔로워 반응이 좋으면 Instagram이 전체 공개로 전환합니다.",
								"Instagram shares the Reel with followers if it performs well with non-followers.",
							)}
				</small>
			)}
			<Pick
				label={tr("피드 공유", "Share to feed")}
				value={value.feed ?? ""}
				onPick={(feed) => change({ feed })}
				options={[
					["", tr("기본값", "Default")],
					["yes", tr("공유", "Share")],
					["no", tr("공유 안 함", "Do not share")],
				]}
			/>
			<Field
				label={tr("커버 주소", "Cover URL")}
				type="url"
				placeholder={tr("공개 HTTPS 이미지", "Public HTTPS image")}
				disabled={!!value.offset}
				value={value.cover ?? ""}
				data-testid="publish-ig-cover"
				onText={(cover) => change({ cover })}
			/>
			<Field
				label={tr("커버 시각", "Cover time")}
				type="number"
				min="0"
				placeholder={tr("영상 안의 시각 (ms)", "Video timestamp (ms)")}
				disabled={!!value.cover?.trim()}
				value={value.offset ?? ""}
				data-testid="publish-ig-offset"
				onText={(offset) => change({ offset })}
			/>
			<Field
				label={tr("공동 작업자", "Collaborators")}
				placeholder={tr("@아이디를 쉼표로 구분", "Comma-separated @handles")}
				value={value.collaborators ?? ""}
				data-testid="publish-ig-collaborators"
				onText={(collaborators) => change({ collaborators })}
			/>
			<Check checked={!!value.ai} onCheck={(ai) => change({ ai })}>
				{tr("AI 생성 콘텐츠", "AI-generated content")}
			</Check>
			<AudioSearch channelId={channelId} value={value} change={change} />
		</div>
	);
}
