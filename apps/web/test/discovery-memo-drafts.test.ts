// The unsaved 내 메모 of a 후보 상세 is kept per candidate on this device (#2420): written back to a view setting, one
// entry per candidate, the oldest one dropped past the limit, a broken value read as no drafts.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	readMemoDraft,
	writeMemoDraft,
} from "../src/pages/projects/lib/memo-drafts.ts";

const memory = new Map<string, string>();
const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
	memory.clear();
	Object.defineProperty(globalThis, "localStorage", {
		value: {
			getItem: (k: string) => memory.get(k) ?? null,
			setItem: (k: string, v: string) => void memory.set(k, v),
			removeItem: (k: string) => void memory.delete(k),
		},
		configurable: true,
	});
});
afterEach(() => {
	if (had) Object.defineProperty(globalThis, "localStorage", had);
	else Reflect.deleteProperty(globalThis, "localStorage");
});

test("a draft is kept per candidate and taken away when it is saved", () => {
	expect(readMemoDraft("youtube:a")).toBeUndefined();
	writeMemoDraft("youtube:a", "첫 컷이 0.8초");
	writeMemoDraft("youtube:b", "다른 후보");
	expect(readMemoDraft("youtube:a")).toBe("첫 컷이 0.8초");
	expect(readMemoDraft("youtube:b")).toBe("다른 후보");
	writeMemoDraft("youtube:a", null);
	expect(readMemoDraft("youtube:a")).toBeUndefined();
	expect(readMemoDraft("youtube:b")).toBe("다른 후보");
	writeMemoDraft("youtube:b", null);
	expect(memory.size).toBe(0);
});

test("an emptied memo is a draft too (the saved memo may be non-empty)", () => {
	writeMemoDraft("youtube:a", "");
	expect(readMemoDraft("youtube:a")).toBe("");
});

test("past 50 drafts the oldest goes first", () => {
	for (let i = 0; i < 52; i++) writeMemoDraft(`youtube:${i}`, `메모 ${i}`);
	expect(readMemoDraft("youtube:0")).toBeUndefined();
	expect(readMemoDraft("youtube:1")).toBeUndefined();
	expect(readMemoDraft("youtube:2")).toBe("메모 2");
	expect(readMemoDraft("youtube:51")).toBe("메모 51");
});

test("a broken or foreign value reads as no drafts", () => {
	memory.set("fishcut.discovery-memo-drafts", "{not json");
	expect(readMemoDraft("youtube:a")).toBeUndefined();
	memory.set("fishcut.discovery-memo-drafts", JSON.stringify(["a"]));
	expect(readMemoDraft("youtube:a")).toBeUndefined();
	memory.set(
		"fishcut.discovery-memo-drafts",
		JSON.stringify({ "youtube:a": 3, "youtube:b": "ok" }),
	);
	expect(readMemoDraft("youtube:a")).toBeUndefined();
	expect(readMemoDraft("youtube:b")).toBe("ok");
});
