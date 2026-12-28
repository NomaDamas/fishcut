import { expect, test } from "bun:test";
import {
	isPiAgentSteerMode,
	isPiThinkingLevel,
	PI_THINKING_LEVELS,
	type PiCliActivity,
	piAgentActionLabel,
	piCliActivity,
} from "./agent.ts";

test("activity separates project asset lookup, external search and import", () => {
	expect(piAgentActionLabel({ tool: "media_search" })).toBe(
		"프로젝트 에셋 검색",
	);
	expect(piAgentActionLabel({ tool: "fishcut_guide" })).toBe("제작 안내 읽기");
	const commands = [
		{ args: ["giphy", "search", "private query"], label: "GIPHY 검색" },
		{ args: ["giphy", "import", "private-id"], label: "GIPHY 가져오기" },
		{ args: ["discover", "search", "private query"], label: "외부 영상 검색" },
		{ args: ["job", "visual_search.fetch"], label: "에셋 가져오기" },
		{ args: ["stage", "check", "--for", "export"], label: "제작 단계 확인" },
		{ args: ["stage", "done", "draft"], label: "제작 단계 기록" },
		{ args: ["apply", "--dry-run"], label: "편집 미리 보기" },
		{ args: ["create", "--lang", "en"], label: "언어판 만들기" },
		{
			args: ["stage", "approve", "draft_approval"],
			label: "승인 요청",
		},
		{
			args: ["export", "--out", "/private/render.mp4"],
			label: "영상 내보내기",
		},
	];
	for (const { args, label } of commands) {
		const operation = piCliActivity(args);
		expect(operation).toBeDefined();
		expect(piAgentActionLabel({ tool: "fishcut_cli", operation })).toBe(label);
	}
});

test("older records and unknown operations fall back without displaying arbitrary text", () => {
	expect(piAgentActionLabel({ tool: "project_inspect" })).toBe("프로젝트 확인");
	expect(piAgentActionLabel({ tool: "fishcut_cli" })).toBe("Fishcut CLI 실행");
	expect(piAgentActionLabel({ tool: "untrusted tool" })).toBe("프로젝트 작업");
	expect(piAgentActionLabel({ tool: "__proto__" })).toBe("프로젝트 작업");
	expect(
		piAgentActionLabel({
			tool: "fishcut_cli",
			operation: "untrusted output" as PiCliActivity,
		}),
	).toBe("Fishcut CLI 실행");
	expect(
		piAgentActionLabel({ tool: "media_search", operation: "render" }),
	).toBe("프로젝트 에셋 검색");
	for (const argv of [
		undefined,
		[],
		"giphy search",
		{ argv: ["export"] },
		["unknown", "export"],
		["giphy", ["search"]],
		["giphy", "search", 123],
		["giphy", "private label"],
		["visual-search", "sources"],
		["__proto__"],
		["constructor"],
	]) {
		expect(piCliActivity(argv)).toBeUndefined();
	}
});

test("local coding, background shell, subagent action labels and thinking/steer validators work", () => {
	expect(piAgentActionLabel({ tool: "bash" })).toBe("명령 실행");
	expect(piAgentActionLabel({ tool: "read" })).toBe("파일 읽기");
	expect(piAgentActionLabel({ tool: "write" })).toBe("파일 쓰기");
	expect(piAgentActionLabel({ tool: "edit" })).toBe("파일 수정");
	expect(piAgentActionLabel({ tool: "grep" })).toBe("내용 검색");
	expect(piAgentActionLabel({ tool: "find" })).toBe("파일 찾기");
	expect(piAgentActionLabel({ tool: "ls" })).toBe("폴더 보기");
	expect(piAgentActionLabel({ tool: "bash_background" })).toBe(
		"백그라운드 명령 시작",
	);
	expect(piAgentActionLabel({ tool: "bash_status" })).toBe(
		"백그라운드 명령 확인",
	);
	expect(piAgentActionLabel({ tool: "bash_stop" })).toBe(
		"백그라운드 명령 중지",
	);
	expect(piAgentActionLabel({ tool: "subagent_run" })).toBe(
		"하위 에이전트 실행",
	);
	for (const level of PI_THINKING_LEVELS)
		expect(isPiThinkingLevel(level)).toBe(true);
	expect(isPiThinkingLevel("ultra")).toBe(false);
	expect(isPiThinkingLevel(null)).toBe(false);
	expect(isPiAgentSteerMode("steer")).toBe(true);
	expect(isPiAgentSteerMode("follow_up")).toBe(true);
	expect(isPiAgentSteerMode("cancel")).toBe(false);
});
