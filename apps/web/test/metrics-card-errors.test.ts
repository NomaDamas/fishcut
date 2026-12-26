// What the picked video's card says when the daemon refuses (#2658): one Korean line for every code, never the
// daemon's English.
import { expect, test } from "bun:test";
import { cardError } from "../src/pages/metrics/lib/card-errors.ts";

const FAILED = "프로젝트를 열지 못했습니다.";
const refused = (code: string) =>
	Object.assign(new Error("the daemon's words about 원본"), {
		code,
	});

test("a refusal of the card's own, one the shared table knows, and one nothing knows", () => {
	expect(cardError(refused("post_project_missing"), FAILED)).toStartWith(
		"프로젝트 폴더를 찾을 수 없습니다.",
	);
	expect(cardError(refused("project_locked"), FAILED)).toStartWith(
		"다른 데몬이 이 프로젝트를 열고 있습니다.",
	);
	// a code no table has, and a failure with none
	expect(cardError(refused("workspace_conflict"), FAILED)).toBe(FAILED);
	expect(cardError(new TypeError("x is not a function"), FAILED)).toBe(FAILED);
});

test("a daemon that did not answer keeps the page's own sentence", () => {
	const error = Object.assign(new Error("데몬에 연결할 수 없습니다."), {
		code: "daemon_unavailable",
	});
	expect(cardError(error, FAILED)).toBe("데몬에 연결할 수 없습니다.");
});
