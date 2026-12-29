// Opening an editor at a second (#2865): the address that carries it, the check at its boundaries, and what the page
// that opens a browser editor window sends to a new one and to one already open. The editor's side in a real browser is
// editor-open-at.e2e.test.ts.
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { openBrowserEditor } from "../src/app/project-windows.ts";
import { go, parseRoute } from "../src/app/router.ts";
import { REOPEN_EDITOR_EVENT } from "../src/shared/lib/desktop.ts";
import {
	EDITOR_AT_MAX_SECONDS,
	editorSeconds,
	editorSecondsOf,
	hashAt,
	hashWithoutAt,
} from "../src/shared/lib/editor-at.ts";
import { settingsOf } from "../src/shared/lib/settings-nav.ts";

describe("the second in an address", () => {
	test("is a number from 0 to one day, and nothing else", () => {
		for (const ok of [0, 0.001, 49.5, EDITOR_AT_MAX_SECONDS])
			expect(editorSeconds(ok)).toBe(ok);
		for (const bad of [
			-0.001,
			EDITOR_AT_MAX_SECONDS + 1,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			"5",
			null,
			undefined,
			{},
		])
			expect(editorSeconds(bad)).toBeUndefined();
	});

	test("is read from `?at=` after the page's hash, written beside the settings parameter and taken off alone", () => {
		expect(editorSecondsOf("#/p/abc?at=49.5")).toBe(49.5);
		expect(editorSecondsOf("#/p/abc?settings=keys&at=0")).toBe(0);
		for (const hash of [
			"#/p/abc",
			"#/p/abc?at=",
			"#/p/abc?at=-1",
			"#/p/abc?at=1e3",
			"#/p/abc?at=0x10",
			"#/p/abc?at=%205",
			"#/p/abc?at=90000",
			"#/p/at=5",
		])
			expect(editorSecondsOf(hash)).toBeUndefined();

		expect(hashAt("#/p/abc", 49.5)).toBe("#/p/abc?at=49.5");
		expect(hashAt("#/p/abc", 0)).toBe("#/p/abc?at=0");
		expect(hashAt("#/p/abc", 1e-7)).toBe("#/p/abc?at=0");
		expect(hashAt("#/p/abc", 2.0004)).toBe("#/p/abc?at=2");
		for (const none of [undefined, -1, Number.NaN])
			expect(hashAt("#/p/abc", none)).toBe("#/p/abc");

		const asked = hashAt("#/p/a%2Fb?settings=keys&key=PIXABAY_API_KEY", 3);
		expect(settingsOf(asked)).toBe("keys");
		expect(hashWithoutAt(asked)).toBe(
			"#/p/a%2Fb?settings=keys&key=PIXABAY_API_KEY",
		);
		expect(hashWithoutAt("#/p/abc?at=3")).toBe("#/p/abc");
		expect(hashWithoutAt("#/p/abc")).toBe("#/p/abc");
		expect(parseRoute("#/p/abc?at=3")).toEqual({
			page: "editor",
			projectId: "abc",
		});
	});
});

type Sent = { type: string; detail: unknown };
/** A browser window as far as openBrowserEditor reads one. */
function fakeChild(name: string, hash: string) {
	const sent: Sent[] = [];
	const loaded: string[] = [];
	return {
		sent,
		loaded,
		closed: false,
		name,
		location: {
			origin: "http://127.0.0.1:1",
			pathname: hash ? "/" : "blank",
			hash,
			replace: (href: string) => loaded.push(href),
		},
		dispatchEvent: (e: Event) => {
			sent.push({ type: e.type, detail: (e as CustomEvent).detail });
			return true;
		},
		focus: () => {},
	};
}

describe("a browser editor window", () => {
	const names = ["window", "location", "navigator"] as const;
	const saved = names.map(
		(name) =>
			[name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
	);
	const put = (name: (typeof names)[number], value: unknown) =>
		Object.defineProperty(globalThis, name, { value, configurable: true });
	let child = fakeChild("", "");
	const page = {
		origin: "http://127.0.0.1:1",
		pathname: "/",
		hash: "#/",
	};
	beforeAll(() => {
		put("location", page);
		put("navigator", { userAgent: "Macintosh", platform: "MacIntel" });
		put("window", {
			name: "",
			matchMedia: () => ({ matches: false }),
			open: () => child,
		});
	});
	beforeEach(() => {
		child = fakeChild("", "");
		page.hash = "#/";
	});
	afterAll(() => {
		for (const [name, was] of saved)
			if (was) Object.defineProperty(globalThis, name, was);
			else delete (globalThis as Record<string, unknown>)[name];
	});

	test("a new one is loaded at the second asked for", () => {
		expect(openBrowserEditor("A", 12.5)).toBe(true);
		expect(child.loaded).toEqual(["http://127.0.0.1:1/#/p/A?at=12.5"]);
		child = fakeChild("", "");
		openBrowserEditor("A");
		expect(child.loaded).toEqual(["http://127.0.0.1:1/#/p/A"]);
		expect(child.sent).toEqual([]);
	});

	test("one already open is told the second and is not loaded again", () => {
		// an address that still holds the last second, or the settings screen, is the same window
		for (const hash of ["#/p/A", "#/p/A?at=3", "#/p/A?settings=keys"]) {
			child = fakeChild("fishcut-editor-A", hash);
			openBrowserEditor("A", 7);
			openBrowserEditor("A");
			openBrowserEditor("A", -1);
			expect(child.loaded).toEqual([]);
			expect(child.sent).toEqual([
				{ type: REOPEN_EDITOR_EVENT, detail: 7 },
				{ type: REOPEN_EDITOR_EVENT, detail: undefined },
				{ type: REOPEN_EDITOR_EVENT, detail: undefined },
			]);
		}
	});

	test("in place, going to the editor carries the second in the page's own address", () => {
		go({ page: "editor", projectId: "A" }, 4);
		expect(page.hash).toBe("#/p/A?at=4");
		go({ page: "editor", projectId: "A" });
		expect(page.hash).toBe("#/p/A");
	});
});
