import { expect, test } from "bun:test";
import {
	isPaidApproval,
	isStageApproval,
	type PiPendingApproval,
	shownNote,
	shownText,
	videoLengthLabel,
} from "./agent.ts";

test("text to approve shows what a terminal or a screen would hide, and says so", () => {
	expect(shownText("ls -la\n\techo 한글 👍")).toEqual({
		text: "ls -la\n\techo 한글 👍",
	});
	for (const [raw, text] of [
		["rm \u001b[2K\recho safe", "rm \\u{1b}[2K\\u{d}echo safe"],
		["echo \u202egnp.exe", "echo \\u{202e}gnp.exe"],
		["cat a\u200bb\u2066c", "cat a\\u{200b}b\\u{2066}c"],
		["rm\u00a0-rf\u3164x", "rm\\u{a0}-rf\\u{3164}x"],
		["a\u2028b\u{e0041}\ud800", "a\\u{2028}b\\u{e0041}\\u{d800}"],
	] as const) {
		const shown = shownText(raw);
		expect(shown).toEqual({ text, altered: true });
		expect(shownNote(shown)).toContain("보이지 않는 문자");
	}
});

test("a shortened text says how much is missing and counts characters, not halves", () => {
	expect(shownText("👍👍👍", 2)).toEqual({ text: "👍👍", omitted: 1 });
	expect(shownText("👍👍", 2)).toEqual({ text: "👍👍" });
	expect(shownNote({ text: "x", omitted: 12 })).toContain("12자");
	expect(shownNote({ text: "x" })).toBe("");
});

test("a paid job, the script or the draft, and a permission are told apart", () => {
	const kinds = (approval: PiPendingApproval) => [
		isPaidApproval(approval),
		isStageApproval(approval),
	];
	expect(kinds({ id: "1", model: "a/b", operation: "video.generate" })).toEqual(
		[true, false],
	);
	expect(
		kinds({
			id: "2",
			kind: "read",
			why: "outside_project",
			answers: ["once", "decline"],
			tool: "read",
			path: { text: "/x" },
		}),
	).toEqual([false, false]);
	expect(kinds({ id: "3", kind: "script", sha256: "a", lines: [] })).toEqual([
		false,
		true,
	]);
	expect(
		kinds({
			id: "4",
			kind: "draft",
			sha256: "a",
			name: { text: "x" },
			duration_us: 1,
			checks: [],
		}),
	).toEqual([false, true]);
});

test("a video's length is said in minutes and seconds", () => {
	for (const [us, label] of [
		[0, "0초"],
		[200_000, "1초"],
		[24_400_000, "24초"],
		[59_600_000, "1분"],
		[65_000_000, "1분 5초"],
		[600_000_000, "10분"],
	] as const)
		expect(videoLengthLabel(us)).toBe(label);
});
