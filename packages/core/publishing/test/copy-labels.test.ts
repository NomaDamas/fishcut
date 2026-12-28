// The names of a project's saved words: the daemon names a history step with the table, and a step saved while the
// labels were English field keys reads through the same table.
import { describe, expect, test } from "bun:test";
import {
	COPY_DEFAULT_LABEL,
	COPY_FIELD_NAMES,
	COPY_FIELDS,
	COPY_RESTORE_LABEL,
	copyLabelText,
	copyStepLabel,
} from "../copy-labels.ts";

describe("saved words: step names", () => {
	// fb1e8c10a: old field-key labels and new history rows must agree for every subset of tracked fields.
	test("every generated field change reads identically from old or current history", () => {
		for (let mask = 0; mask < 2 ** COPY_FIELDS.length; mask++) {
			const changed = COPY_FIELDS.filter((_, i) => (mask & (1 << i)) !== 0);
			const expected =
				changed.map((key) => COPY_FIELD_NAMES[key]).join(", ") ||
				COPY_DEFAULT_LABEL;
			expect(copyStepLabel(changed)).toBe(expected);
			expect(copyLabelText(changed.join(", ") || "words")).toBe(expected);
			expect(copyLabelText(expected)).toBe(expected);
		}
	});

	test("a step is named by the changed fields in the table's order; no named field is the default", () => {
		expect(copyStepLabel(["title"])).toBe("제목");
		expect(copyStepLabel(["title", "pinnedComment"])).toBe("제목, 고정 댓글");
		expect(copyStepLabel(["overrides"])).toBe("채널별 글");
		expect(copyStepLabel([])).toBe(COPY_DEFAULT_LABEL);
		expect<string[]>([...COPY_FIELDS]).toEqual(Object.keys(COPY_FIELD_NAMES));
	});

	test("a label saved with English keys reads through the table; other labels stay", () => {
		expect(copyLabelText("title")).toBe("제목");
		expect(copyLabelText("title, description, tags")).toBe("제목, 설명, 태그");
		expect(copyLabelText("pinnedComment")).toBe("고정 댓글");
		expect(copyLabelText("words")).toBe(COPY_DEFAULT_LABEL);
		expect(copyLabelText("restore 0")).toBe(COPY_RESTORE_LABEL);
		expect(copyLabelText("restore 12")).toBe(COPY_RESTORE_LABEL);
		// a person's own label, an already readable name and a label with an unknown key are not touched
		expect(copyLabelText("첫 글")).toBe("첫 글");
		expect(copyLabelText("제목, 설명")).toBe("제목, 설명");
		expect(copyLabelText("title, summary")).toBe("title, summary");
		expect(copyLabelText("toString")).toBe("toString");
	});
});
