import { describe, expect, test } from "bun:test";
import { ClientPathError, resolveClientPath } from "./client-path.ts";

const home = "/h/me";
const problem = (fn: () => unknown) => {
	try {
		fn();
	} catch (e) {
		return e instanceof ClientPathError ? e.problem : "other";
	}
	return "none";
};

describe("resolveClientPath (#1008)", () => {
	test("~ and ~/x are the home folder", () => {
		expect(resolveClientPath("~", { home })).toBe("/h/me");
		expect(resolveClientPath("~/Movies/Fishcut/asda", { home })).toBe(
			"/h/me/Movies/Fishcut/asda",
		);
	});
	test("absolute paths are normalised", () => {
		expect(resolveClientPath("/a/b/../c/./d", { home })).toBe("/a/c/d");
		expect(resolveClientPath("~/a/../../x", { home })).toBe("/h/x");
	});
	test("relative is refused without a cwd and resolved against it with one", () => {
		expect(problem(() => resolveClientPath("demo/x", { home }))).toBe(
			"not_absolute",
		);
		expect(problem(() => resolveClientPath("", { home }))).toBe("not_absolute");
		expect(resolveClientPath("./demo", { home, cwd: "/w" })).toBe("/w/demo");
	});
	test("~user is refused, not expanded", () => {
		expect(problem(() => resolveClientPath("~bob/x", { home }))).toBe(
			"user_home",
		);
		expect(problem(() => resolveClientPath("~bob", { home, cwd: "/w" }))).toBe(
			"user_home",
		);
	});
});
