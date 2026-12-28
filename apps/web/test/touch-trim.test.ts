// A clip's trim edges on a touch screen (#1814): which presses on an edge start a trim. The screen is touch-trim.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import { edgeStartsTrim } from "../src/widgets/timeline/lib/touch-trim.ts";

describe("which presses on a clip's edge start a trim", () => {
	test("a finger trims only the selected clip; a mouse and a pen trim at once", () => {
		expect(edgeStartsTrim("touch", false)).toBe(false);
		expect(edgeStartsTrim("touch", true)).toBe(true);
		for (const kind of ["mouse", "pen", ""]) {
			expect(edgeStartsTrim(kind, false)).toBe(true);
			expect(edgeStartsTrim(kind, true)).toBe(true);
		}
	});
});
