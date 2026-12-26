import { expect, test } from "bun:test";
import {
	PI_PERMISSION_WHY_LABELS,
	type PiPermissionRequest,
	type PiPermissionWhy,
	shownText,
} from "@fishcut/core/agent";
import { renderToStaticMarkup } from "react-dom/server";
import { permissionTitle } from "../src/widgets/ai-dock/model/permission-title.ts";
import { PermissionRequest } from "../src/widgets/ai-dock/ui/PermissionRequest.tsx";

const render = (request: PiPermissionRequest, waiting = 0) =>
	renderToStaticMarkup(
		<PermissionRequest
			projectId="video"
			conversationId={undefined}
			request={request}
			waiting={waiting}
			onAnswering={() => {}}
			onResolved={() => {}}
		/>,
	);

test("a command is shown whole and as text, with where it runs and what the agent says about it", () => {
	const command = `echo '<b>**bold**</b>' && \\\n${"x".repeat(5000)}\u202e # end`;
	const html = render(
		{
			id: "1",
			kind: "command",
			why: "outside_sandbox",
			answers: ["once", "conversation", "decline"],
			command: shownText(command),
			folder: { text: "/videos/example/Movies/영상" },
			reason: { text: "**Fishcut**이 확인한 명령입니다" },
		},
		2,
	);
	expect(html).toContain("샌드박스 밖에서 실행</h3>");
	expect(html).toContain("&lt;b&gt;**bold**&lt;/b&gt;");
	expect(html.includes(`${"x".repeat(5000)}\\u{202e} # end`)).toBe(true);
	expect(html).not.toContain("\u202e");
	expect(html).toContain("보이지 않는 문자를 \\u{...}로 적었습니다.");
	expect(html).toContain("/videos/example/Movies/영상");
	// the agent's own words are named as such, and are not formatted
	expect(html).toContain("에이전트가 적은 이유");
	expect(html).toContain("**Fishcut**이 확인한 명령입니다");
	expect(html).toContain("다음 요청 2개");
	for (const answer of ["이번만 실행", "이 대화에서 같은 명령 허용", "거절"])
		expect(html).toContain(`${answer}</button>`);
	// the box of a command never scrolls: nothing of it is out of sight in its own box
	expect(html.includes("aria-labelledby")).toBe(false);
});

test("a file and an unknown tool show what is read, written or passed, and only the answers they take", () => {
	const answers = ["once", "decline"] as const;
	const read = render({
		id: "1",
		kind: "read",
		why: "outside_project",
		tool: "read",
		path: { text: "/videos/example/a.srt" },
		answers,
	});
	expect(read).toContain("프로젝트 밖 파일 읽기</h3>");
	expect(read).toContain("/videos/example/a.srt");
	expect(read).toContain("이번만 읽기</button>");
	expect(read).not.toContain("이 대화에서");
	const write = render({
		id: "2",
		kind: "write",
		why: "agent_instructions",
		tool: "edit",
		path: { text: "/videos/example/AGENTS.md" },
		content: { text: "- a\n+ b", omitted: 7 },
		answers,
	});
	expect(write).toContain("에이전트 지침 파일 쓰기</h3>");
	expect(write).toContain("- a\n+ b");
	expect(write).toContain("뒤의 7자를 줄였습니다.");
	expect(write).toContain("이번만 쓰기</button>");
	const tool = render({
		id: "3",
		kind: "tool",
		why: "unclassified",
		tool: "remote_control",
		input: { text: '{"a":1}' },
		answers,
	});
	expect(tool).toContain("remote_control");
	expect(tool).toContain("{&quot;a&quot;:1}");
	expect(tool).toContain("이번만 실행</button>");
});

test("every reason the daemon gives has its own heading", () => {
	const asked: Record<PiPermissionWhy, PiPermissionRequest["kind"]> = {
		outside_sandbox: "command",
		no_sandbox: "command",
		outside_project: "read",
		agent_instructions: "write",
		git: "write",
		hard_link: "write",
		unclassified: "tool",
	};
	const titles = Object.entries(asked).map(([why, kind]) =>
		permissionTitle({ kind, why: why as PiPermissionWhy }),
	);
	expect(titles).toHaveLength(Object.keys(PI_PERMISSION_WHY_LABELS).length);
	expect(new Set(titles).size).toBe(titles.length);
	for (const plain of ["명령 실행", "파일 읽기", "파일 쓰기", "도구 실행"])
		expect(titles).not.toContain(plain);
	// a daemon of a newer build may give a reason this page does not know
	expect(
		permissionTitle({ kind: "write", why: "new" as PiPermissionWhy }),
	).toBe("파일 쓰기");
});
