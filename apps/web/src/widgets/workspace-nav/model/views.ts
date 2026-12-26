// The start window's views, in the sidebar's order (#2116, 영상 분석 #2542). The sidebar's rows and the 찾기 창's 화면 rows read
// this one list.
export const WORKSPACE_VIEWS = [
	"home",
	"videos",
	"references",
	"analysis",
	"metrics",
] as const;

export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number];

export const VIEW_LABELS: Record<WorkspaceView, string> = {
	home: "홈",
	videos: "모든 영상",
	references: "레퍼런스 찾기",
	analysis: "영상 분석",
	metrics: "지표",
};
