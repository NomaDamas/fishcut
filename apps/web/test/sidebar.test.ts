// The start window's sidebar toggle and the side panels' motion, the rules that need no browser (#2116): the toggle's
// key, the kept open choice, the one row in the settings' shortcut list, and the two reduced-motion switches.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectSummary } from "../src/shared/api";
import { SHORTCUTS } from "../src/shared/lib/shortcuts.ts";
import {
	findRows,
	isFindShortcut,
	isPageFindShortcut,
} from "../src/widgets/workspace-nav/model/find.ts";
import {
	isSidebarShortcut,
	SIDEBAR_DEFAULT_OPEN,
	SIDEBAR_KEY,
	SIDEBAR_ROW_QUERY,
	storedSidebarOpen,
} from "../src/widgets/workspace-nav/model/use-sidebar.ts";

const SRC = join(import.meta.dir, "../src");

const chord = (init: Partial<KeyboardEvent> & { altGraph?: boolean }) =>
	({
		metaKey: false,
		ctrlKey: false,
		altKey: false,
		shiftKey: false,
		code: "KeyS",
		getModifierState: (name: string) =>
			name === "AltGraph" && init.altGraph === true,
		...init,
	}) as KeyboardEvent;

describe("the sidebar's key (#2116)", () => {
	test("Option+Cmd+S and Alt+Ctrl+S, by the physical key", () => {
		expect(isSidebarShortcut(chord({ metaKey: true, altKey: true }))).toBe(
			true,
		);
		expect(isSidebarShortcut(chord({ ctrlKey: true, altKey: true }))).toBe(
			true,
		);
		// the character Option+S types on a Mac is not what is matched
		expect(
			isSidebarShortcut(chord({ metaKey: true, altKey: true, key: "ß" })),
		).toBe(true);
		// a Mac has no AltGr: Option reported as AltGraph still makes Cmd+Option+S the key
		expect(
			isSidebarShortcut(chord({ metaKey: true, altKey: true, altGraph: true })),
		).toBe(true);
	});

	test("no other chord: not Shift's, not without Option, not another key, not a Windows AltGr", () => {
		expect(
			isSidebarShortcut(chord({ metaKey: true, altKey: true, shiftKey: true })),
		).toBe(false);
		expect(isSidebarShortcut(chord({ metaKey: true }))).toBe(false);
		expect(isSidebarShortcut(chord({ altKey: true }))).toBe(false);
		expect(
			isSidebarShortcut(chord({ metaKey: true, altKey: true, code: "KeyA" })),
		).toBe(false);
		expect(
			isSidebarShortcut(
				chord({ metaKey: true, altKey: true, code: "Backslash" }),
			),
		).toBe(false);
		expect(
			isSidebarShortcut(chord({ ctrlKey: true, altKey: true, altGraph: true })),
		).toBe(false);
	});

	test("the settings list has one row for it, and it does not take the AI 작업실's key", () => {
		const rows = SHORTCUTS.filter((s) => s.keys.includes("⌥⌘S"));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.group).toBe("앱");
		expect(rows[0]?.does).toContain("사이드바");
		expect(SHORTCUTS.filter((s) => s.keys.includes("⌘\\"))).toHaveLength(1);
	});
});

describe("the sidebar's kept open choice", () => {
	const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	afterEach(() => {
		if (original) Object.defineProperty(globalThis, "localStorage", original);
		else Reflect.deleteProperty(globalThis, "localStorage");
	});
	const keep = (value: string | null) => {
		const store = new Map<string, string>();
		if (value !== null) store.set(SIDEBAR_KEY, value);
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			value: { getItem: (key: string) => store.get(key) ?? null },
		});
	};

	test("open at first; a kept choice wins; a value that is not ours is the default", () => {
		expect(SIDEBAR_DEFAULT_OPEN).toBe(true);
		keep(null);
		expect(storedSidebarOpen()).toBe(true);
		keep("closed");
		expect(storedSidebarOpen()).toBe(false);
		keep("open");
		expect(storedSidebarOpen()).toBe(true);
		keep("maybe");
		expect(storedSidebarOpen()).toBe(SIDEBAR_DEFAULT_OPEN);
	});

	test("it is not the editor's left panel or the AI dock's setting", () => {
		expect(SIDEBAR_KEY).toBe("fishcut.start-sidebar");
	});

	test("the row of views (phone layout) is the width where mobile.css puts the sidebar on top", () => {
		const css = readFileSync(join(SRC, "app/styles/mobile.css"), "utf8");
		expect(css).toContain(`@media ${SIDEBAR_ROW_QUERY} {\n\t.mac-window {`);
	});
});

describe("reduced motion (#2116)", () => {
	const tokens = readFileSync(join(SRC, "shared/ui/tokens.css"), "utf8");

	test("both switches take the panel's motion to 0s: the page's own (data-motion) and the system's", () => {
		const own = /:root\[data-motion="reduced"\]\s*\{([^}]*)\}/.exec(
			tokens,
		)?.[1];
		expect(own).toMatch(/--panel-dur:\s*0s/);
		expect(own).toMatch(/--panel-content-dur:\s*0s/);
		const system =
			/@media \(prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(
				tokens,
			)?.[1];
		expect(system).toMatch(/--panel-dur:\s*0s/);
		expect(system).toMatch(/--panel-content-dur:\s*0s/);
	});

	test("the panel's numbers are tokens (Aside's 100ms and 75ms, 8px)", () => {
		expect(tokens).toMatch(/--panel-dur:\s*100ms/);
		expect(tokens).toMatch(/--panel-content-dur:\s*75ms/);
		expect(tokens).toMatch(/--panel-slide:\s*8px/);
	});

	test("the panels' transitions read the tokens, so no stylesheet has a panel time of its own", () => {
		for (const file of [
			"app/styles/start-window.css",
			"widgets/ai-dock/ui/AiDockColumn.module.css",
			"shared/ui/PanelToggle.module.css",
		]) {
			const css = readFileSync(join(SRC, file), "utf8");
			expect(css, file).toMatch(/var\(--panel-(dur|content-dur)\)/);
			expect(css, file).not.toMatch(/\b\d+ms\b/);
		}
	});
});

describe("the 찾기 창 (2026-12-09)", () => {
	const key = (init: Partial<KeyboardEvent>) =>
		({
			metaKey: false,
			ctrlKey: false,
			altKey: false,
			shiftKey: false,
			code: "KeyK",
			...init,
		}) as KeyboardEvent;

	test("Cmd+K and Ctrl+K by the physical key; not the editor's Option+K, not with Shift, not both modifiers", () => {
		expect(isFindShortcut(key({ metaKey: true }))).toBe(true);
		expect(isFindShortcut(key({ ctrlKey: true }))).toBe(true);
		// a Korean layout types ㅏ on the K key: the physical key is what counts
		expect(isFindShortcut(key({ metaKey: true, key: "ㅏ" }))).toBe(true);
		expect(isFindShortcut(key({ altKey: true }))).toBe(false);
		expect(isFindShortcut(key({ metaKey: true, altKey: true }))).toBe(false);
		expect(isFindShortcut(key({ metaKey: true, shiftKey: true }))).toBe(false);
		expect(isFindShortcut(key({ metaKey: true, ctrlKey: true }))).toBe(false);
		expect(isFindShortcut(key({}))).toBe(false);
		expect(isFindShortcut(key({ metaKey: true, code: "KeyL" }))).toBe(false);
	});

	test("⌘F on a Mac and Ctrl+F elsewhere, by the physical key; not a Mac field's Ctrl+F, not the editor's ⇧⌘F", () => {
		const f = (init: Partial<KeyboardEvent>) => key({ code: "KeyF", ...init });
		expect(isPageFindShortcut(f({ metaKey: true }), true)).toBe(true);
		expect(isPageFindShortcut(f({ metaKey: true, key: "ㄹ" }), true)).toBe(
			true,
		);
		expect(isPageFindShortcut(f({ ctrlKey: true }), true)).toBe(false);
		expect(isPageFindShortcut(f({ ctrlKey: true }), false)).toBe(true);
		expect(isPageFindShortcut(f({ metaKey: true }), false)).toBe(false);
		for (const extra of [
			{ shiftKey: true },
			{ altKey: true },
			{ ctrlKey: true },
		])
			expect(isPageFindShortcut(f({ metaKey: true, ...extra }), true)).toBe(
				false,
			);
		expect(isPageFindShortcut(key({ metaKey: true }), true)).toBe(false);
	});

	test("the settings list has one row for ⌘K, and no other row takes it", () => {
		const rows = SHORTCUTS.filter((s) => s.keys.includes("⌘K"));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.group).toBe("앱");
		expect(rows[0]?.does).toContain("찾기 창");
	});

	const project = (
		id: string,
		name: string,
		opened: string,
		done = false,
	): ProjectSummary =>
		({
			id,
			name,
			path: `/projects/${id}`,
			opened_at: opened,
			done: { done },
		}) as unknown as ProjectSummary;
	const projects = [
		project("a", "제품 소개", "2026-12-01T10:00:00Z"),
		project("b", "AI 뉴스", "2026-12-03T10:00:00Z"),
		project("c", "제품 후기", "2026-12-02T10:00:00Z", true),
	];
	const all = { searchReferences: true, newVideo: true, openFolder: true };

	test("no text: the projects in progress, newest first; the five views and 설정; the things to do", () => {
		const rows = findRows("", projects, all);
		expect(rows.videos.map((r) => r.id)).toEqual(["project-b", "project-a"]);
		expect(rows.views.map((r) => r.label)).toEqual([
			"홈",
			"모든 영상",
			"레퍼런스 찾기",
			"영상 분석",
			"지표",
			"설정",
		]);
		expect(rows.actions.map((r) => r.label)).toEqual([
			"새 영상",
			"기존 폴더 열기",
		]);
	});

	test("a text: every matching project (완료 too, with its state), the matching views, the filter and the search rows", () => {
		const rows = findRows("제품", projects, all);
		expect(rows.videos.map((r) => [r.id, r.hint])).toEqual([
			["project-c", "완료"],
			["project-a", "진행 중"],
		]);
		expect(rows.views.map((r) => r.target.kind)).toEqual([
			"filter-videos",
			"search-references",
		]);
		expect(rows.views[0]?.hint).toBe("2개");
		expect(rows.actions).toEqual([]);
		expect(findRows("지표", projects, all).views[0]?.target).toEqual({
			kind: "view",
			view: "metrics",
		});
	});

	test("a row the window cannot do there is left out (the remote address makes no project, a tab picks no folder)", () => {
		const none = {
			searchReferences: false,
			newVideo: false,
			openFolder: false,
		};
		expect(findRows("", projects, none).actions).toEqual([]);
		expect(
			findRows("제품", projects, none).views.map((r) => r.target.kind),
		).toEqual(["filter-videos"]);
	});
});
