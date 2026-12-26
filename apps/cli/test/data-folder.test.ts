import { describe, expect, test } from "bun:test";
import { defaultDataDir } from "@fishcut/core/data-folder";

describe("workspace data folder", () => {
	test("the canonical data folder is ~/.fishcut", () => {
		expect(defaultDataDir("/h/me")).toBe("/h/me/.fishcut");
	});
});
