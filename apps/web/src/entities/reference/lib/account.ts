// The words about one followed account (glossary 팔로우 계정): who read it last, and what its own button does. The Mac's
// 레퍼런스 찾기 and the phone's say the same.
import type { FollowedAccountView } from "@fishcut/core/discovery/follow";
import { dayClockText } from "@/shared/lib";

export type AccountView = FollowedAccountView;

/** Who read this account and when: one line under its name. */
export function accountReadLine(a: AccountView): string {
	if (a.platform === "tiktok")
		return a.checked_at
			? `마지막으로 직접 확인함 ${dayClockText(a.checked_at)}`
			: "아직 확인하지 않음";
	if (!a.checked_at) return "아직 읽지 않음";
	return `${dayClockText(a.checked_at)}에 읽음 · 새 영상 ${a.added}개`;
}

/** What the account's own button says, and whether it can be pressed. */
export function refreshButton(a: AccountView): {
	label: string;
	disabled: boolean;
	hint: string | null;
} {
	if (a.platform === "tiktok")
		return {
			label: "확인함으로 표시",
			disabled: false,
			hint: "TikTok은 다른 계정의 영상을 읽을 수 없습니다. 열어서 본 뒤 새 영상은 링크를 넣어 가져오세요",
		};
	if (a.platform === "instagram")
		return {
			label: "새로 고침 (Instagram 1회 호출)",
			disabled: !a.ready,
			hint: a.ready
				? "누를 때만 Instagram에 한 번 묻습니다. 프로페셔널(비즈니스, 크리에이터) 계정만 읽힙니다"
				: "Instagram 연결이 필요합니다(설정의 게시 채널)",
		};
	return {
		label: "새로 고침",
		disabled: false,
		hint: "YouTube 채널 피드를 읽습니다. 데몬이 켜져 있으면 6시간마다 스스로 읽습니다",
	};
}
