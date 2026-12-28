// The keys as the settings dialog lists them. The editor's handler is `pages/editor/ui/EditorPage.tsx` (`onKey`, the
// timeline menu's keys too), the value graph's ⌥K (`widgets/timeline`, KeyframeMarks), the preview's nudge and its
// 보기 keys (`widgets/preview`, PreviewViewButton) and the full-screen preview's Esc (`features/playback`, PreviewFullscreen); this
// table is what the person reads, so a key the handler takes belongs here too
// (⌘Y and Backspace were missing, #947). One action per row, under a short group name (#1126). `keys` holds only keys
// that do the very same thing (synonyms, drawn as caps joined by 또는); opposite directions are rows of their own.
export interface Shortcut {
	group: ShortcutGroup;
	keys: readonly string[];
	does: string;
}

export const SHORTCUT_GROUPS = ["재생", "편집", "미리보기", "앱"] as const;
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

export const SHORTCUTS: readonly Shortcut[] = [
	{ group: "재생", keys: ["Space"], does: "재생 / 정지" },
	{ group: "재생", keys: ["←"], does: "한 프레임 뒤로" },
	{ group: "재생", keys: ["→"], does: "한 프레임 앞으로" },
	{ group: "재생", keys: ["⇧←"], does: "1초 뒤로" },
	{ group: "재생", keys: ["⇧→"], does: "1초 앞으로" },
	{ group: "편집", keys: ["⌘Z"], does: "되돌리기" },
	{ group: "편집", keys: ["⇧⌘Z", "⌘Y"], does: "다시 실행" },
	{ group: "편집", keys: ["S", "⌘B"], does: "재생 헤드에서 자르기" },
	{
		group: "편집",
		keys: ["⇧⌘B"],
		does: "모든 트랙 분할: 재생 헤드 아래 모든 조각 자르기",
	},
	{
		group: "편집",
		keys: ["B"],
		does: "분할 모드: 누른 조각을 그 자리에서 자르기",
	},
	{ group: "편집", keys: ["A"], does: "선택 모드로 돌아가기" },
	{ group: "편집", keys: ["P"], does: "메인 트랙 자석 켜고 끄기" },
	{
		group: "편집",
		keys: ["N"],
		does: "자동 스냅 켜고 끄기: 끌 때 다른 조각의 가장자리에 붙기",
	},
	{ group: "편집", keys: ["Delete", "Backspace"], does: "고른 조각 지우기" },
	{ group: "편집", keys: ["Esc"], does: "선택 풀기" },
	{ group: "편집", keys: ["Esc"], does: "끌기 취소" },
	{
		group: "편집",
		keys: ["Q"],
		does: "왼쪽 지우기: 고른 조각에서 재생 헤드 앞을 지우기",
	},
	{
		group: "편집",
		keys: ["W"],
		does: "오른쪽 지우기: 고른 조각에서 재생 헤드 뒤를 지우기",
	},
	// the timeline menu's keys (#1168): EditorPage runs them as the menu's items on the selected segment, and ⌥K is the
	// value graph's (KeyframeMarks); timeline-menu.test.ts checks that every key the menus show is a row here
	{ group: "편집", keys: ["⌘C"], does: "고른 조각 복사" },
	{ group: "편집", keys: ["⌘X"], does: "고른 조각 잘라내기" },
	{ group: "편집", keys: ["⌘V"], does: "재생 헤드에 붙여넣기" },
	{ group: "편집", keys: ["⇧⌘C"], does: "고른 조각의 특성 복사" },
	{ group: "편집", keys: ["⇧⌘V"], does: "고른 조각에 특성 붙여넣기" },
	{ group: "편집", keys: ["V"], does: "고른 조각 끄기 / 켜기" },
	{ group: "편집", keys: ["⇧X"], does: "고른 조각으로 범위 정하기" },
	{ group: "편집", keys: ["⌃⇧S"], does: "고른 영상 조각에서 오디오 추출" },
	{ group: "편집", keys: ["⌥K"], does: "고른 조각의 값 그래프 보기 / 숨기기" },
	// a picked keyframe's keys (KeyframeMarks): they come before the segment's own Delete, ⌘C and ⌘V
	{
		group: "편집",
		keys: ["Delete", "Backspace"],
		does: "고른 키프레임 지우기",
	},
	{ group: "편집", keys: ["⌘C"], does: "고른 키프레임 복사" },
	{
		group: "편집",
		keys: ["⌘V"],
		does: "복사한 키프레임을 재생 헤드에 붙여넣기",
	},
	{
		group: "미리보기",
		keys: ["화살표"],
		does: "고른 화면 조각을 화살표 방향으로 1px 옮기기",
	},
	{
		group: "미리보기",
		keys: ["⇧ 화살표"],
		does: "고른 화면 조각을 화살표 방향으로 10px 옮기기",
	},
	{ group: "미리보기", keys: ["두 번 누르기"], does: "글자 고치기" },
	{ group: "미리보기", keys: ["⌘'"], does: "격자 켜고 끄기" },
	{ group: "미리보기", keys: ["⇧R"], does: "눈금자 켜고 끄기" },
	{ group: "미리보기", keys: ["⌘;"], does: "플랫폼 화면 켜고 끄기" },
	{ group: "미리보기", keys: ["⇧⌘F"], does: "미리보기를 전체 화면으로 보기" },
	{ group: "미리보기", keys: ["Esc", "⇧⌘F"], does: "전체 화면 나가기" },
	{ group: "앱", keys: ["⌘,"], does: "설정 열기" },
	// the start window's Option+Cmd+S (Alt+Ctrl+S off a Mac): `widgets/workspace-nav` WorkspaceWindow, on the pages that
	// have the sidebar (every view of the start window) when it is a column (#2116)
	{ group: "앱", keys: ["⌥⌘S"], does: "시작 창의 사이드바 열기 / 닫기" },
	// the start window's Cmd+K (Ctrl+K off a Mac): `widgets/workspace-nav` WorkspaceWindow, on every view of the start
	// window, whether the sidebar is open or not. The editor has no 찾기 창 and its ⌥K is another key
	{ group: "앱", keys: ["⌘K"], does: "시작 창의 찾기 창 열기 / 닫기" },
	// Cmd+F (Ctrl+F off a Mac) there too: 모든 영상's own field, the 찾기 창 on the views without one
	{ group: "앱", keys: ["⌘F"], does: "시작 창에서 영상 찾기" },
	// the workspace's Cmd+\ (Ctrl+\ off a Mac): `widgets/ai-dock` AiDockToggle, only where the AI 작업실 panel is (#1956)
	{ group: "앱", keys: ["⌘\\"], does: "AI 작업실 열기 / 닫기" },
	// the region walk (#1739, pages/editor/lib/regions.ts): opposite directions are rows of their own; the regions
	// are in the README and the glossary (a row is one action with no list in it, settings.test.ts)
	{ group: "앱", keys: ["F6"], does: "다음 영역으로 건너뛰기" },
	{ group: "앱", keys: ["⇧F6"], does: "이전 영역으로 건너뛰기" },
];
