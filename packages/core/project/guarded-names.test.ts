// The names are judged as the Mac's file system would see them. What a bundle does with them: apps/server/test/
// bundle-paths.test.ts.
import { expect, test } from "bun:test";
import { foldName, orderName, ownedName } from "./guarded-names.ts";

test("a name is folded as APFS compares it", () => {
	expect(foldName("AGENT\u017f.MD")).toBe("agents.md");
	expect(foldName("s\u200btages.json")).toBe("stages.json");
	expect(foldName("\ufb06ages.json")).toBe("stages.json");
});

test("each name says who keeps it", () => {
	expect(ownedName(["media", "DOCUMENT.json"])).toBe("document");
	expect(ownedName([".fishcut", "history.json"])).toBe("document");
	expect(ownedName(["x", "stages.json"])).toBe("stages");
	// a draft project's link and lock
	for (const name of ["Link.JSON", "edit.lock", "EDIT.lock.break"])
		expect(ownedName([name])).toBe("document");
	expect(ownedName(["media", "a.wav"])).toBeUndefined();
	expect(orderName([".Git", "config"])).toBe("git");
	expect(orderName(["sub", ".claude", "settings.json"])).toBe(
		"agent_instructions",
	);
	expect(orderName(["media", "a.wav"])).toBeUndefined();
});

test("HEAD makes a repository of a folder only as a file", () => {
	expect(orderName(["repo", "head"])).toBe("git");
	expect(orderName(["repo", "HEAD"], () => true)).toBeUndefined();
	expect(orderName(["HEAD", "clip.wav"])).toBeUndefined();
});
