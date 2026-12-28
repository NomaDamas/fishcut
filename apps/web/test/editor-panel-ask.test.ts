// 가져가 분석 (#2196) asks the editor it opens to start on its 레퍼런스 tab and the 분석 작업면 of the reference it brought
// (#2198), across windows through localStorage: the ask is taken once, only by that project's editor, and an old ask
// moves nothing.
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import {
	askEditorPanel,
	takeEditorPanel,
} from "../src/shared/lib/editor-panel-ask.ts";
import { compactCount, serviceName } from "../src/shared/lib/services.ts";

const memory = new Map<string, string>();
const storage = {
	getItem: (k: string) => memory.get(k) ?? null,
	setItem: (k: string, v: string) => void memory.set(k, v),
	removeItem: (k: string) => void memory.delete(k),
};
const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
	memory.clear();
	Object.defineProperty(globalThis, "localStorage", {
		value: storage,
		configurable: true,
	});
});
afterEach(() => {
	setSystemTime();
	if (had) Object.defineProperty(globalThis, "localStorage", had);
	else Reflect.deleteProperty(globalThis, "localStorage");
});

test("the asked project's editor takes the 레퍼런스 tab once", () => {
	askEditorPanel("p1", "reference");
	expect(takeEditorPanel("p2")).toBeNull();
	expect(takeEditorPanel("p1")).toEqual({ panel: "reference" });
	expect(takeEditorPanel("p1")).toBeNull();
});

test("the ask names the reference whose 분석 작업면 opens", () => {
	askEditorPanel("p1", "reference", "ref_a");
	expect(takeEditorPanel("p1")).toEqual({
		panel: "reference",
		reference: "ref_a",
	});
});

test("an ask older than a minute opens the editor on its usual panel", () => {
	setSystemTime(new Date("2026-12-10T00:00:00Z"));
	askEditorPanel("p1", "reference");
	setSystemTime(new Date("2026-12-10T00:01:01Z"));
	expect(takeEditorPanel("p1")).toBeNull();
});

test("service names are the names people write; an unknown id stays as it is", () => {
	expect(serviceName("youtube")).toBe("YouTube");
	expect(serviceName("tiktok")).toBe("TikTok");
	expect(serviceName("instagram")).toBe("Instagram");
	expect(serviceName("vimeo")).toBe("vimeo");
	expect(compactCount(12_345)).toBe("1.2만");
});
