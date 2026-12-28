// #2222: answers that are `ok: true` and tell of a failure do not end with exit code 0.
import { expect, test } from "bun:test";
import {
	discoverFailed,
	keyCheckFailed,
	providerRefreshFailed,
	starterFailures,
} from "../src/answer-failed.ts";

test("keys test: a checked key that is not connected; a key with no free check is no failure", () => {
	const good = { name: "A", last: { state: "connected" } };
	const bad = { name: "B", last: { state: "rejected" } };
	const away = { name: "C", last: { state: "unreachable" } };
	const unchecked = { name: "D", last: null };
	expect(keyCheckFailed({ keys: [good, unchecked] })).toBe(false);
	expect(keyCheckFailed({ keys: [good, bad] })).toBe(true);
	expect(keyCheckFailed({ keys: [away] })).toBe(true);
	// only the key that was asked for counts
	expect(keyCheckFailed({ keys: [good, bad] }, "A")).toBe(false);
	expect(keyCheckFailed({ keys: [good, bad] }, "B")).toBe(true);
	expect(keyCheckFailed({})).toBe(false);
});

test("providers refresh: an error, not a remark about a list that was read", () => {
	expect(providerRefreshFailed({ provider: { error: null } })).toBe(false);
	expect(
		providerRefreshFailed({ provider: { error: { code: "notice" } } }),
	).toBe(false);
	expect(
		providerRefreshFailed({ provider: { error: { code: "unreachable" } } }),
	).toBe(true);
});

test("discover: a failed search, and a refresh that could not read an account", () => {
	const search = (status: string) => ({ search: { status } });
	expect(discoverFailed("status", search("failed"))).toBe(true);
	expect(discoverFailed("status", search("canceled"))).toBe(true);
	expect(discoverFailed("status", search("running"))).toBe(false);
	expect(discoverFailed("status", search("completed"))).toBe(false);
	// canceling was the request
	expect(discoverFailed("cancel", search("canceled"))).toBe(false);
	const refresh = (...ok: boolean[]) => ({
		results: ok.map((x) => ({ ok: x })),
	});
	expect(discoverFailed("refresh", refresh(true, true))).toBe(false);
	expect(discoverFailed("refresh", refresh(true, false))).toBe(true);
	expect(discoverFailed("refresh", refresh())).toBe(false);
	expect(discoverFailed("saved", { candidates: [] })).toBe(false);
});

test("library.install_starter: the sounds that did not come", () => {
	expect(starterFailures({ installed: 2, failed: [] })).toEqual([]);
	expect(starterFailures(null)).toEqual([]);
	expect(
		starterFailures({ failed: [{ id: "a", error: "not_found: x" }] }),
	).toEqual([{ id: "a", error: "not_found: x" }]);
});
