// The 노트 종류 of a reference's note, as the 레퍼런스 panel names it and 같이 보기 picks its 편집점 marks by it (#2198).
import { expect, test } from "bun:test";
import type { Note } from "@fishcut/core/document";
import { noteKind } from "../src/widgets/reference/lib/analysis-view.ts";

test("human text resembling generated prefixes stays 내가 쓴 것; an agent's note is 다른 노트", () => {
	const note = {
		author: "human",
		text: "편집점: 여기서 쉬면 좋겠다",
	} as Note;
	expect(noteKind(note)).toBe("내가 쓴 것");
	expect(noteKind({ ...note, author: "system" })).toBe("편집점");
	expect(
		noteKind({ ...note, author: "system", text: "전사: 안녕하세요" }),
	).toBe("전사");
	expect(
		noteKind({
			...note,
			author: "system",
			text: "효과음 후보: 배경음 +11 dB",
		}),
	).toBe("효과음 후보");
	expect(noteKind({ ...note, author: "ai", text: "훅이 질문이다" })).toBe(
		"다른 노트",
	);
	expect(
		noteKind({ ...note, author: "system", text: "레퍼런스 후보: 링크" }),
	).toBe("다른 노트");
});
