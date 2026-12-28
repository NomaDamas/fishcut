import type { PiPermissionRequest, PiPermissionWhy } from "@fishcut/core/agent";

type Kind = PiPermissionRequest["kind"];

const TITLES: Readonly<Record<Kind, string>> = {
	command: "명령 실행",
	read: "파일 읽기",
	write: "파일 쓰기",
	tool: "도구 실행",
};
const WHY_TITLES: Readonly<
	Record<Kind, Partial<Record<PiPermissionWhy, string>>>
> = {
	command: {
		outside_sandbox: "샌드박스 밖에서 실행",
		no_sandbox: "샌드박스 없이 실행",
	},
	read: { outside_project: "프로젝트 밖 파일 읽기" },
	write: {
		outside_project: "프로젝트 밖 파일 쓰기",
		agent_instructions: "에이전트 지침 파일 쓰기",
		git: "Git 저장소 파일 쓰기",
		hard_link: "다른 이름으로도 연결된 파일 쓰기",
	},
	tool: { unclassified: "권한을 정하지 않은 도구 실행" },
};

/** The card's heading: what would happen, and which bound it crosses. */
export const permissionTitle = ({
	kind,
	why,
}: Pick<PiPermissionRequest, "kind" | "why">): string =>
	WHY_TITLES[kind][why] ?? TITLES[kind];
