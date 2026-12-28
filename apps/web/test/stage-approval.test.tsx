import { expect, test } from "bun:test";
import { type PiStageApproval, shownText } from "@fishcut/core/agent";
import { renderToStaticMarkup } from "react-dom/server";
import { StageApproval } from "../src/widgets/ai-dock/ui/StageApproval.tsx";

const render = (approval: PiStageApproval, editor = true) =>
	renderToStaticMarkup(
		<StageApproval
			projectId="video"
			conversationId={undefined}
			approval={approval}
			editor={editor ? { href: "#/p/video" } : undefined}
			onAnswering={() => {}}
			onResolved={() => {}}
		/>,
	);
/** The words of the buttons and links, in order. */
const actions = (html: string) =>
	[...html.matchAll(/([^<>]+)<\/(?:button|a)>/g)].map((match) => match[1]);

test("the script card has every line, numbered, whole and as text", () => {
	const lines = [
		"퇴근길은 늘 이렇게 상상합니다.",
		`<b>**굵게**</b> ${"긴 문장 ".repeat(1500)}끝`,
		"뒤집힌\u202e글자",
		...Array.from({ length: 200 }, (_, i) => `${i + 4}번째 문장`),
	];
	const html = render({
		id: "1",
		kind: "script",
		sha256: "a",
		lines: lines.map((line) => shownText(line)),
	});
	expect(html).toContain("대본 승인</h3>");
	expect(html).toContain("나레이션을 만들기 전에 대본을 확인하세요.");
	expect(html).toContain("대본 203줄");
	expect(html.match(/<li>/g)).toHaveLength(203);
	expect(html).toContain("&lt;b&gt;**굵게**&lt;/b&gt;");
	expect(html.includes(`${"긴 문장 ".repeat(1500)}끝</li>`)).toBe(true);
	expect(html).toContain("뒤집힌\\u{202e}글자");
	expect(html).toContain("보이지 않는 문자를 \\u{...}로 적었습니다.");
	expect(html).toContain("203번째 문장</li></ol>");
	expect(actions(html)).toEqual(["승인", "거절"]);
	expect(html).toContain("대본을 고치면 다시 묻습니다.");
	// the box that scrolls has a name and takes the keyboard
	expect(html).toMatch(/<section[^>]*aria-labelledby="[^"]+"[^>]*tabindex="0"/);
});

test("the draft card names the video and its check, and leads to the editor only from outside it", () => {
	const approval: PiStageApproval = {
		id: "2",
		kind: "draft",
		sha256: "a",
		name: { text: "하늘 브이로그" },
		duration_us: 24_000_000,
		checks: [{ text: "visual_check.md" }, { text: "review/sheet.png" }],
	};
	const html = render(approval);
	expect(html).toContain("초안 승인</h3>");
	expect(html).toContain("내보내기 전에 편집기에서 초안을 확인하세요.");
	expect(html).toContain("하늘 브이로그, 24초");
	for (const check of ["visual_check.md", "review/sheet.png"])
		expect(html).toContain(`${check}</div>`);
	expect(actions(html)).toEqual(["승인", "편집기에서 보기", "거절"]);
	expect(html).toContain('href="#/p/video"');
	expect(html).toContain("승인한 뒤 편집하면 다시 묻습니다.");
	expect(actions(render(approval, false))).toEqual(["승인", "거절"]);
});
