// What a disconnect does with the channel's stored data (glossary 보존, 보존 기한; #1769), said in one sentence from the table
// the daemon reads (`PRESERVE_DAYS`, packages/core/publishing/preserve.ts). The settings dialog and the 게시 panel show it
// next to 연결 해제, so the number a person reads is the number the daemon keeps.
import {
	preserveDaysFor,
	YOUTUBE_READ_DAYS,
} from "@fishcut/core/publishing/preserve";

/**
 * The sentence for a service as the daemon's JSON names it; null for a service this build does not know. `hasAccount` is
 * whether the channel has an account id: without one the data cannot be bound to an account, and a disconnect deletes it at
 * once (`PublishingStore.preserveChannelData`).
 */
export function preserveSentence(
	platform: string,
	hasAccount: boolean,
): string | null {
	const days = preserveDaysFor(platform);
	if (days === undefined) return null;
	if (!hasAccount)
		return "연결을 해제하면 이 채널의 게시 기록, 지표, 채널 분석을 바로 지웁니다. 계정 정보가 없어 같은 계정에 묶어 둘 수 없습니다.";
	if (days <= 0)
		return "연결을 해제하면 이 채널의 게시 기록, 지표, 채널 분석을 바로 지웁니다.";
	return `연결을 해제해도 이 채널의 게시 기록, 지표, 채널 분석은 바로 지우지 않고 ${days}일 동안 보존합니다. 같은 계정을 다시 연결하면 이어 붙고, 다른 계정에는 붙지 않습니다. ${days}일이 지나면 지웁니다.${
		platform === "youtube"
			? ` YouTube에서 읽은 지 ${YOUTUBE_READ_DAYS}일이 지난 지표는 ${days}일 안에서도 지웁니다.`
			: ""
	}`;
}

export function PreserveNote({
	platform,
	hasAccount,
	testId,
}: {
	platform: string;
	hasAccount: boolean;
	testId: string;
}) {
	const text = preserveSentence(platform, hasAccount);
	return text ? (
		<p className="dim" data-testid={testId}>
			{text}
		</p>
	) : null;
}
