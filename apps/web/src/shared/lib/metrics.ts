// Names of the publishing metrics on screen (glossary 게시 지표): one table for the 게시 panel and the 지표 page. The keys
// are the core's types, so a key the daemon does not send does not compile.
import {
	FIELDS_REJECTED,
	type GapReason,
	type MetricGap,
	type MetricName,
	SCOPE_FOLLOWERS_FIELDS,
	SCOPE_VIDEOS_FIELDS,
	type Visibility,
} from "@fishcut/core/publishing/metrics-read";
import { publishNumbers } from "./publish-failure.ts";

export {
	CHANNEL_SYNC_INTERVAL_HOURS,
	INSTAGRAM_ACCOUNT_INSIGHTS_REQUESTS,
	INSTAGRAM_BACKFILL_MEDIA_PER_SYNC,
	INSTAGRAM_INSIGHTS_REQUESTS_PER_REEL,
	INSTAGRAM_SYNC_COMMENTS_MAX,
	INSTAGRAM_SYNC_FALLBACK_REQUESTS,
	INSTAGRAM_SYNC_INSIGHTS_MAX,
	INSTAGRAM_SYNC_REQUESTS_MAX,
	isSyncWarning,
	latestFollowers,
} from "@fishcut/core/publishing/metrics-read";
export type { GapReason, MetricGap, MetricName, Visibility };

export const METRIC_LABEL: Record<MetricName, string> = {
	views: "조회수",
	likes: "좋아요",
	comments: "댓글",
	shares: "공유",
	saves: "저장",
	reach: "도달",
	avgWatchSeconds: "평균 시청(초)",
	retentionPercent: "시청 유지율(%)",
	completionPercent: "완주율(%)",
	engagedViews: "참여 조회수",
	watchMinutes: "시청 시간(분)",
	subscribersGained: "늘어난 구독자",
	subscribersLost: "줄어든 구독자",
	totalInteractions: "반응 합계",
	reposts: "리포스트",
	watchTotalSeconds: "총 시청 시간(초)",
	skipRate: "처음 3초 건너뜀",
	follows: "게시물로 늘어난 팔로워",
	profileVisits: "프로필 방문",
	reportedViews: "보고서 조회수",
};

export const GAP_LABEL: Record<GapReason, string> = {
	scope_missing: "권한 없음(다시 연결)",
	not_available: "서비스가 주지 않음",
	api_disabled: "API가 꺼져 있음",
	no_post_id: "게시 id 없음(초안)",
	rate_limited: "서비스가 호출을 제한함(잠시 뒤 다시)",
	no_answer: "서비스의 답이 없었음(다시 읽기)",
	service_error: "서비스 오류(잠시 뒤 다시)",
};

export const VISIBILITY_LABEL: Record<Visibility, string> = {
	public: "공개",
	unlisted: "일부 공개",
	private: "비공개",
	unknown: "공개 범위 모름",
};

export const metricLabel = (metric: MetricName | "all"): string =>
	metric === "all" ? "모든 지표" : METRIC_LABEL[metric];

/**
 * Why a sync could not read something, in words (glossary 동기화, #1674). The keys are the codes the services and the
 * connections give; a code not listed here shows as "읽지 못함", never as the raw code.
 */
export const SYNC_REASON_LABEL: Readonly<Record<string, string>> = {
	scope_missing: "권한 없음(다시 연결)",
	not_available: "서비스가 주지 않음",
	api_disabled: "API가 꺼져 있음",
	token_rejected: "서비스가 연결을 거절함(다시 연결)",
	not_connected: "연결 안 됨(다시 연결)",
	identity_mismatch: "연결한 계정과 다른 계정(다시 연결)",
	app_missing: "앱 클라이언트가 없음(설정의 게시 채널)",
	rate_limited: "서비스가 호출을 제한함(잠시 뒤 다시)",
	network: "서비스에 닿지 못함",
	service_error: "서비스 오류",
	bad_answer: "서비스의 답을 읽지 못함",
	vault_unavailable: "키체인을 열지 못함",
	keychain_unavailable: "키체인을 열지 못함",
	busy: "다른 작업이 채널을 쓰는 중",
	not_monetized: "파트너 프로그램 채널이 아님",
	bad_request: "서비스가 이 요청을 받아들이지 않음",
	business_setup:
		"설정 > 게시에서 TikTok Business 계정 영상 분석 연결을 확인하세요.",
	refused: "서비스가 요청을 거절함",
	storage_unavailable: "저장 파일을 읽거나 쓰지 못함",
	failed: "이 컴퓨터에서 멈춤",
	unexpected: "이 컴퓨터에서 멈춤",
	needs_reconnect: "분석 읽기 권한이 필요합니다. 채널을 다시 연결하세요.",
	[FIELDS_REJECTED]: "서비스가 거절해 빼고 읽음",
};

/** What a sync could not read, by the part it names (`SyncError.scope`). */
export const SYNC_SCOPE_LABEL: Readonly<Record<string, string>> = {
	videos: "영상 목록",
	followers: "팔로워 수",
	analytics: "평균 시청",
	tiktok_business: "TikTok 비즈니스 분석",
	retention: "시청 유지율 곡선",
	insights: "인사이트",
	reach: "노출 수와 썸네일 클릭률",
	revenue: "수익",
	comments: "댓글 글",
	sync: "채널 전체",
	video_totals: "영상별 참여 조회수와 구독자 변화",
	video_subscribed: "영상별 구독자와 비구독자 조회",
	channel_traffic: "채널의 유입 경로",
	channel_countries: "채널의 국가별 조회",
	channel_demographics: "채널의 연령과 성별",
	channel_subscribed: "채널의 구독자와 비구독자 조회",
	video_daily: "영상별 일별 추이",
	video_traffic: "영상별 유입 경로",
	retention_detail: "시청 유지율 곡선의 다른 지표",
	account_reach: "계정 도달(팔로워와 비팔로워)",
	account_follows: "팔로우와 언팔로우",
	account_profile_taps: "프로필 링크 탭",
	account_engaged: "반응한 계정",
	account_demographics_age: "팔로워 분포(나이)",
	account_demographics_city: "팔로워 분포(도시)",
	account_demographics_country: "팔로워 분포(국가)",
	account_demographics_gender: "팔로워 분포(성별)",
	insights_total_time: "릴스 총 시청 시간",
	insights_skip_rate: "릴스 건너뜀 비율",
	insights_interactions: "게시물 반응 합계와 리포스트",
	insights_follows: "게시물로 늘어난 팔로워",
	insights_file: "분석 파일",
	[SCOPE_VIDEOS_FIELDS]: "영상 목록의 추가 필드",
	[SCOPE_FOLLOWERS_FIELDS]: "팔로워 수 요청의 추가 필드",
};

/** "팔로워 수: 권한 없음(다시 연결)" */
export const syncErrorText = (error: {
	scope: string;
	reason: string;
	service?: unknown;
}): string => {
	if (error.scope === "tiktok_business") {
		if (error.reason === "token_rejected")
			return "TikTok Business에서 접근을 거절했습니다. 설정 > 게시에서 계정 영상 분석 연결을 확인하세요.";
		if (error.reason === "scope_missing")
			return "TikTok Business에서 계정의 영상 분석 권한을 확인하세요.";
	}
	return `${SYNC_SCOPE_LABEL[error.scope] ?? "일부"}: ${SYNC_REASON_LABEL[error.reason] ?? "읽지 못함"}${publishNumbers(error)}`;
};
