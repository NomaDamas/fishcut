import { describe, expect, test } from "bun:test";
import type { Note } from "@fishcut/core/document";
import {
	annotationLanes,
	currentNote,
	defaultRangeEnd,
	noteKind,
	pinnedTimes,
	sourceRange,
	sourceSeconds,
} from "../src/widgets/reference/lib/analysis-view.ts";

describe("reference source annotations", () => {
	test("overlapping point and span annotations retain separate clickable rows without changing source times", () => {
		const span = { id: "span", at_us: 500000, end_us: 1500000 } as Note;
		const point = { id: "point", at_us: 1000000 } as Note;
		const after = { id: "after", at_us: 2500000 } as Note;
		const placed = annotationLanes([span, point, after], 3000000);
		expect(placed.map((p) => p.lane)).toEqual([0, 1, 0]);
		expect(placed[1]?.note).toBe(point);
		expect(point.end_us).toBeUndefined();
	});
	test("source ranges reject malformed, reversed and out-of-media times instead of creating production ranges", () => {
		for (const [start, end] of [
			["", ""],
			["NaN", ""],
			["0", "Infinity"],
			["2", "1"],
			["-1", "2"],
			["3.1", ""],
			["0", "3.1"],
		])
			expect(sourceRange(start ?? "", end ?? "", 3_000_000)).toBeUndefined();
		expect(sourceRange("1.2345674", "2.5", 3_000_000)).toEqual({
			start: 1_234_567,
			end: 2_500_000,
		});
		expect(sourceRange("3", "", 3_000_000)).toEqual({ start: 3_000_000 });
	});
	test("a duration with a sub-ms part still accepts the whole-video end and the current time near the end", () => {
		const duration = 12_345_678;
		expect(sourceSeconds(duration)).toBe("12.346");
		expect(sourceRange("0", sourceSeconds(duration), duration)).toEqual({
			start: 0,
			end: duration,
		});
		expect(sourceRange(sourceSeconds(duration), "", duration)).toEqual({
			start: duration,
		});
		expect(sourceRange("0", "12.347", duration)).toBeUndefined();
	});
	test("a selected note keeps its exact microseconds while its time fields are unchanged", () => {
		const note = { at_us: 1_033_333, end_us: 2_500_001 } as Note;
		const pinned = pinnedTimes(note);
		expect(sourceRange("1.033", "2.5", 3_000_000, pinned)).toEqual({
			start: 1_033_333,
			end: 2_500_001,
		});
		expect(sourceRange("1.033", "2.6", 3_000_000, pinned)).toEqual({
			start: 1_033_333,
			end: 2_600_000,
		});
		expect(sourceRange("1.1", "2.5", 3_000_000, pinned)).toEqual({
			start: 1_100_000,
			end: 2_500_001,
		});
	});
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
	test("the list follows the player: the current note is the last one started at or before its time", () => {
		const at = (id: string, at_us: number, end_us?: number) =>
			({ id, at_us, end_us, author: "system", text: "" }) as Note;
		const notes = [
			at("a", 100_000),
			at("b", 1_000_000, 2_500_000),
			at("c", 2_000_000),
		];
		expect(currentNote(notes, 0)).toBeUndefined();
		expect(currentNote(notes, 100_000)?.id).toBe("a");
		expect(currentNote(notes, 1_999_999)?.id).toBe("b");
		expect(currentNote(notes, 2_000_000)?.id).toBe("c");
		expect(currentNote([], 5_000_000)).toBeUndefined();
	});
	test("a new note's range starts as the first 3 s, or the whole video when it is shorter (#904)", () => {
		expect(defaultRangeEnd(10_000_000)).toBe("3");
		expect(defaultRangeEnd(2_400_000)).toBe("2.4");
		expect(defaultRangeEnd(undefined)).toBe("3");
	});
});

// bc61f1d5e: a note displayed to millisecond precision keeps its exact boundaries when only the text changes.
test("every sub-millisecond remainder preserves pinned endpoints and caps typed rounding at the media end", () => {
	for (let remainder = 0; remainder < 1000; remainder++) {
		const start = 1000000 + remainder;
		const end = 3456000 + 999 - remainder;
		const pinned = pinnedTimes({ at_us: start, end_us: end } as Note);
		if (!pinned) throw new Error("expected note times");
		expect(
			sourceRange(pinned.start, pinned.end, end, pinned),
			String(remainder),
		).toEqual({ start, end });
		const rounded = Math.round(end / 1000) * 1000;
		expect(sourceRange("0", sourceSeconds(end), end), String(end)).toEqual({
			start: 0,
			end: Math.min(rounded, end),
		});
	}
});
