import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AssistantReply } from "../src/widgets/ai-dock/ui/AssistantReply.tsx";

const render = (text: string) =>
	renderToStaticMarkup(<AssistantReply text={text} />);

test("Pi's editing notes keep headings, lists, timecodes and links readable", () => {
	const html = render(
		"### 첫 장면\n\n1. **제목** 유지\n2. `00:03` 자르기\n\n[기록](https://example.org/notes)",
	);
	expect(html).toContain("<h3>첫 장면</h3>");
	expect(html).toContain("<ol");
	expect(html).toContain("<li><strong>제목</strong> 유지</li>");
	expect(html).toContain("<code>00:03</code>");
	expect(html).toContain('href="https://example.org/notes"');
});

test("HTML examples and referenced media stay text inside the reply", () => {
	const html = render(
		"예시 <button>확인</button>\n\n![장면](https://example.org/scene.jpg)",
	);
	expect(html).toContain("&lt;button&gt;");
	expect(html).toContain("장면");
	expect(html).not.toContain("<button");
	expect(html).not.toContain("<img");
});
