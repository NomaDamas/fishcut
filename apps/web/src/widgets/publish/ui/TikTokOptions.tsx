import type { Json } from "@fishcut/core/kernel";
import type { TikTokPrivacy } from "@fishcut/core/publishing";
import { useEffect, useRef, useState } from "react";
import { daemon } from "@/shared/api";
import { errorMessage } from "@/shared/lib";
import { tr } from "@/shared/lib/page-language.ts";
import { Button, LoaderIcon } from "@/shared/ui";
import { Check } from "@/shared/ui/Check.tsx";
import { Field, Pick } from "./fields.tsx";

interface Creator {
	nickname: string;
	privacyLevelOptions: TikTokPrivacy[];
	maxVideoPostDurationSec: number;
	commentDisabled: boolean;
	duetDisabled: boolean;
	stitchDisabled: boolean;
}
export interface TikTokDraft {
	direct?: boolean;
	creator?: Creator;
	privacy?: TikTokPrivacy | "";
	comment?: boolean;
	duet?: boolean;
	stitch?: boolean;
	ai?: boolean;
	cover?: string;
	disclosure?: boolean;
	paid?: boolean;
	organic?: boolean;
	consent?: boolean;
}

const audiences: Record<TikTokPrivacy, string> = {
	PUBLIC_TO_EVERYONE: tr("모두", "Everyone"),
	MUTUAL_FOLLOW_FRIENDS: tr("서로 팔로우하는 친구", "Friends"),
	FOLLOWER_OF_CREATOR: tr("팔로워", "Followers"),
	SELF_ONLY: tr("나만 보기", "Only me"),
};

const branded = (level: string) =>
	level === "PUBLIC_TO_EVERYONE" || level === "MUTUAL_FOLLOW_FRIENDS";

export function directProblem(d: TikTokDraft): string | undefined {
	if (!d.direct) return;
	if (!d.creator)
		return tr(
			"직접 게시할 계정의 설정을 확인하세요.",
			"Check the account settings before posting directly.",
		);
	if (!d.privacy || !d.creator.privacyLevelOptions.includes(d.privacy))
		return tr("공개 범위를 선택하세요.", "Choose visibility.");
	if (d.disclosure && !d.paid && !d.organic)
		return tr(
			"내 브랜드 또는 유료 파트너십을 선택하세요.",
			"Select your brand, paid partnership, or both.",
		);
	if (d.paid && !branded(d.privacy))
		return tr(
			"유료 파트너십의 공개 범위를 모두 또는 친구로 설정하세요.",
			"Select everyone or friends for a paid partnership.",
		);
	if (!d.consent)
		return tr(
			"게시 전 TikTok의 이용 조건을 확인하고 동의하세요.",
			"Review the TikTok terms before posting.",
		);
}

export function tiktokParams(d: TikTokDraft): Record<string, Json> {
	if (!d.direct) return {};
	return {
		tiktok_mode: "direct",
		tiktok_privacy: d.privacy ?? "",
		allow_comment: !!d.comment,
		allow_duet: !!d.duet,
		allow_stitch: !!d.stitch,
		ai_generated: !!d.ai,
		tiktok_consent: !!d.consent,
		...(d.organic ? { brand_organic_toggle: true } : {}),
		...(d.paid ? { brand_content_toggle: true } : {}),
		...(d.cover ? { video_cover_timestamp_ms: Number(d.cover) } : {}),
	};
}

export function TikTokOptions({
	channelId,
	value: d,
	change,
}: {
	channelId: string;
	value: TikTokDraft;
	change: (d: TikTokDraft) => void;
}) {
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState("");
	const set = (patch: TikTokDraft) =>
		change({ ...d, consent: false, ...patch });
	const generation = useRef(0);
	useEffect(
		() => () => {
			generation.current++;
		},
		[],
	);
	const lookup = async () => {
		const current = ++generation.current;
		setError("");
		setLoading(true);
		change({ direct: true });
		try {
			const creator = await daemon.publishManageRead<Creator>(
				channelId,
				"creator_info",
			);
			if (generation.current === current) change({ direct: true, creator });
		} catch (e) {
			setError(errorMessage(e));
		} finally {
			setLoading(false);
		}
	};
	const creator = d.creator;
	const problem = directProblem(d);
	return (
		<div className="reference-analysis">
			<h4>{tr("TikTok 게시", "Publish to TikTok")}</h4>
			<Pick
				label={tr("보낼 곳", "Destination")}
				data-testid="publish-tt-mode"
				disabled={loading}
				value={d.direct ? "direct" : "inbox"}
				onPick={(mode) => {
					if (mode === "direct") void lookup();
					else {
						setError("");
						change({});
					}
				}}
				options={[
					["inbox", tr("받은편지함 초안", "Inbox draft")],
					["direct", tr("프로필에 직접 게시", "Post directly to your profile")],
				]}
			/>
			{!d.direct ? (
				<small className="dim">
					{tr(
						"받은편지함에서 영상을 열어 공개 범위를 정하고 게시하세요.",
						"Choose visibility and publish from your TikTok inbox.",
					)}
				</small>
			) : (
				<>
					<div className="publish-row">
						<Button
							disabled={loading}
							icon={loading ? <LoaderIcon spinning /> : undefined}
							data-testid="publish-tt-refresh"
							onClick={() => void lookup()}
						>
							{loading
								? tr("계정 확인 중", "Checking account")
								: tr("계정 설정 다시 확인", "Refresh account settings")}
						</Button>
					</div>
					{error && (
						<small role="alert" className="reference-error">
							{error}{" "}
							{tr(
								"직접 게시 권한이 없으면 채널 연결 옵션에서 TikTok 직접 게시를 선택하고 다시 연결하세요.",
								"If you lack publishing access, select TikTok Direct Post under Channel connection options and reconnect.",
							)}
						</small>
					)}
					{creator && (
						<>
							<small data-testid="publish-tt-creator">
								{creator.nickname} / {tr("최대", "Max")}{" "}
								{creator.maxVideoPostDurationSec}
								{tr("초", "s")}
							</small>
							<Pick<TikTokPrivacy | "">
								label={tr("공개 범위", "Visibility")}
								data-testid="publish-tt-privacy"
								value={d.privacy ?? ""}
								onPick={(privacy) => set({ privacy })}
							>
								<option value="">
									{tr("선택하세요", "Choose visibility")}
								</option>
								{creator.privacyLevelOptions.map((level) => (
									<option
										key={level}
										value={level}
										disabled={!!d.paid && !branded(level)}
									>
										{audiences[level]}
									</option>
								))}
							</Pick>
							<div className="publish-row">
								{(
									[
										[
											"comment",
											tr("댓글", "Allow comments"),
											creator.commentDisabled,
										],
										["duet", tr("듀엣", "Allow Duet"), creator.duetDisabled],
										[
											"stitch",
											tr("스티치", "Allow Stitch"),
											creator.stitchDisabled,
										],
									] as const
								).map(([field, label, disabled]) => (
									<Check
										key={field}
										data-testid={`publish-tt-${field}`}
										disabled={disabled}
										checked={!!d[field]}
										onCheck={(checked) => set({ [field]: checked })}
									>
										{label}
										{tr(" 허용", "")}
									</Check>
								))}
							</div>
							<Field
								label={tr("커버 시각", "Cover time")}
								type="number"
								placeholder={tr("영상 안의 시각 (ms)", "Video timestamp (ms)")}
								min="0"
								value={d.cover ?? ""}
								onText={(cover) => set({ cover })}
							/>
							<Check
								data-testid="publish-tt-ai"
								checked={!!d.ai}
								onCheck={(ai) => set({ ai })}
							>
								{tr("AI 생성 콘텐츠", "AI-generated content")}
							</Check>
							<Check
								data-testid="publish-tt-disclose"
								checked={!!d.disclosure}
								onCheck={(disclosure) =>
									set({ disclosure, organic: false, paid: false })
								}
							>
								{tr(
									"브랜드, 제품 또는 서비스 홍보",
									"Promotes a brand, product or service",
								)}
							</Check>
							{d.disclosure && (
								<>
									<Check
										checked={!!d.organic}
										onCheck={(organic) => set({ organic })}
									>
										{tr("내 브랜드", "Your brand")}
									</Check>
									<Check
										data-testid="publish-tt-paid"
										checked={!!d.paid}
										disabled={!!d.privacy && !branded(d.privacy)}
										onCheck={(paid) => set({ paid })}
									>
										{tr("유료 파트너십", "Paid partnership")}
									</Check>
									<small className="dim">
										{tr(
											"유료 파트너십은 모두 또는 친구에게 공개해야 합니다.",
											"Paid partnerships must be visible to everyone or friends.",
										)}
									</small>
									{(d.organic || d.paid) && (
										<small>
											{d.paid
												? tr(
														"유료 파트너십 표시가 붙습니다.",
														"Your video will be labeled as Paid partnership.",
													)
												: tr(
														"홍보 콘텐츠 표시가 붙습니다.",
														"Your video will be labeled as Promotional content.",
													)}
										</small>
									)}
								</>
							)}
							<Check
								data-testid="publish-tt-consent"
								checked={!!d.consent}
								onCheck={(consent) => set({ consent })}
							>
								<span>
									{tr(
										"게시를 위해 TikTok의",
										"By posting, you agree to TikTok's",
									)}{" "}
									{d.paid && (
										<>
											<a
												href="https://www.tiktok.com/legal/page/global/bc-policy/en"
												target="_blank"
												rel="noreferrer"
											>
												{tr("브랜드 콘텐츠 정책", "Branded Content Policy")}
											</a>
											{tr("과", " and")}{" "}
										</>
									)}
									<a
										href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"
										target="_blank"
										rel="noreferrer"
									>
										{tr("음악 사용 확인", "Music Usage Confirmation")}
									</a>
									{tr("에 동의합니다.", ".")}
								</span>
							</Check>
							<small className="dim">
								{tr(
									"게시 후 프로필에 표시되기까지 몇 분이 걸릴 수 있습니다.",
									"Your post may take a few minutes to appear on your profile.",
								)}
							</small>
							{problem && <small className="reference-error">{problem}</small>}
						</>
					)}
				</>
			)}
		</div>
	);
}
