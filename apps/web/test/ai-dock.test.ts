// The AI dock's rules that need no browser (#1956): the first screen's address, the kept open choice, and the one
// meaning of Cmd+\ in the app.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseRoute, routeHash } from "../src/app/router.ts";
import { SHORTCUTS } from "../src/shared/lib/shortcuts.ts";
import {
	AI_DOCK_DEFAULT_OPEN,
	AI_DOCK_DRAWER_QUERY,
	AI_DOCK_KEY,
	storedDockOpen,
} from "../src/widgets/ai-dock/model/use-ai-dock.ts";

import {
	draftAfterTurn,
	handoffInput,
	type Inputs,
	moveInput,
	pickedKeyOf,
} from "../src/widgets/ai-dock/model/workspace-input.ts";

const SRC = join(import.meta.dir, "../src");

test("a late project handoff preserves both active drafts and ignores an older workspace turn", () => {
	const drafts: Inputs = new Map();
	drafts.set(undefined, {
		workspaceConversation: "thread",
		draft: "follow up",
	});
	const project = { draft: "new unsent words", importing: true };
	drafts.set("project", project);
	expect(handoffInput(drafts, "older", "project")).toBe(drafts);
	const next = handoffInput(drafts, "thread", "project");
	expect(next.get("project")).toBe(project);
	expect(next.get(undefined)).toEqual({ draft: "follow up" });
	expect(handoffInput(next, "thread", "project")).toBe(next);
	const fresh = handoffInput(drafts, "thread", "other");
	expect(fresh.has(undefined)).toBe(false);
	expect(fresh.get("other")).toEqual({ draft: "follow up" });
});

test("a request that failed after it created a project is not refilled into the project's composer (#2241)", () => {
	const sent = { draft: "", sent: "make a cat video" };
	// no project: the sent text comes back so it can be sent again
	expect(draftAfterTurn(sent, { error: "failed" })).toBe("make a cat video");
	expect(draftAfterTurn(sent, { error: null })).toBe("");
	// a project exists and the daemon is already carrying the request on there: sending it again would run it twice
	const created = { error: "failed", created_project_id: "video" };
	expect(draftAfterTurn(sent, created)).toBe("");
	// what the project's composer starts with after the handoff
	const inputs: Inputs = new Map([
		[
			undefined,
			{
				workspaceConversation: "thread",
				sent: "make a cat video",
				draft: draftAfterTurn(sent, created),
			},
		],
	]);
	expect(handoffInput(inputs, "thread", "video").get("video")?.draft).toBe("");
	// a typed follow-up is never dropped
	expect(
		draftAfterTurn({ draft: "and a title", sent: "make a cat video" }, created),
	).toBe("and a title");
});

test("a picked video's conversation hands its words to the project it made, wherever it is kept (#2658)", () => {
	const key = pickedKeyOf("youtube:aaa");
	const inputs: Inputs = new Map([
		[undefined, { draft: "of no video" }],
		[key, { workspaceConversation: "thread", draft: "of this video" }],
	]);
	const next = handoffInput(inputs, "thread", "made");
	expect(next.get("made")).toEqual({ draft: "of this video" });
	expect(next.has(key)).toBe(false);
	expect(next.get(undefined)).toEqual({ draft: "of no video" });
});

test("words moved to a 새 판 go after what is typed there, and leave their conversation behind (#2658)", () => {
	const key = pickedKeyOf("youtube:aaa");
	const inputs: Inputs = new Map([
		[key, { workspaceConversation: "thread", draft: "carried" }],
		["taken", { draft: "typed there" }],
	]);
	expect(moveInput(inputs, key, "made").get("made")).toEqual({
		draft: "carried",
	});
	const merged = moveInput(inputs, key, "taken");
	expect(merged.get("taken")).toEqual({ draft: "typed there\ncarried" });
	expect(merged.has(key)).toBe(false);
	expect(moveInput(inputs, "none", "made")).toBe(inputs);
});

describe("the start window's addresses", () => {
	test("the first screen and #/library are the same home; the dock's own address names a project", () => {
		expect(parseRoute("")).toEqual({ page: "home" });
		expect(parseRoute("#/")).toEqual({ page: "home" });
		expect(parseRoute("#/library")).toEqual({ page: "home" });
		expect(parseRoute("#/library?settings=keys")).toEqual({ page: "home" });
		expect(parseRoute("#/assistant/a%2Fb")).toEqual({
			page: "assistant",
			projectId: "a/b",
		});
		expect(routeHash({ page: "home" })).toBe("#/");
		expect(routeHash({ page: "assistant", projectId: "a/b" })).toBe(
			"#/assistant/a%2Fb",
		);
	});

	test("the other views keep their addresses", () => {
		for (const hash of [
			"#/videos",
			"#/references",
			"#/analysis",
			"#/analysis/a%2Fb",
			"#/metrics",
		])
			expect(routeHash(parseRoute(hash))).toBe(hash);
		expect(parseRoute("#/analysis/a%2Fb?settings=keys")).toEqual({
			page: "analysis",
			projectId: "a/b",
		});
		expect(parseRoute("#/analysis/a/b")).toEqual({ page: "home" });
		expect(parseRoute("#/p/abc")).toEqual({ page: "editor", projectId: "abc" });
	});
});

describe("the dock's kept open choice", () => {
	const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	afterEach(() => {
		if (original) Object.defineProperty(globalThis, "localStorage", original);
		else Reflect.deleteProperty(globalThis, "localStorage");
	});
	const keep = (value: string | null) => {
		const store = new Map<string, string>();
		if (value !== null) store.set(AI_DOCK_KEY, value);
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			value: {
				getItem: (key: string) => store.get(key) ?? null,
				setItem: (key: string, v: string) => void store.set(key, v),
				removeItem: (key: string) => void store.delete(key),
			},
		});
	};

	test("the default is one constant, open", () => {
		expect(AI_DOCK_DEFAULT_OPEN).toBe(true);
		keep(null);
		expect(storedDockOpen()).toBe(AI_DOCK_DEFAULT_OPEN);
	});

	test("a kept choice wins over the default; a value that is not ours is the default", () => {
		keep("closed");
		expect(storedDockOpen()).toBe(false);
		keep("open");
		expect(storedDockOpen()).toBe(true);
		keep("maybe");
		expect(storedDockOpen()).toBe(AI_DOCK_DEFAULT_OPEN);
	});

	test("a window without storage gets the default", () => {
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			get() {
				throw new Error("storage is blocked");
			},
		});
		expect(storedDockOpen()).toBe(AI_DOCK_DEFAULT_OPEN);
	});

	test("the drawer covers the desktop window's smallest width (960px), so a column never leaves the page under 456px", () => {
		const max = Number(/max-width: (\d+)px/.exec(AI_DOCK_DRAWER_QUERY)?.[1]);
		expect(max).toBeGreaterThanOrEqual(960);
		// sidebar 248 + the smallest column 320 + the page it must keep
		expect(max + 1 - 248 - 320).toBeGreaterThanOrEqual(456);
	});
});

/** Every .ts and .tsx file under `dir`. */
function sources(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return sources(path);
		return /\.tsx?$/.test(name) ? [path] : [];
	});
}

describe("Cmd+\\ has one meaning (#1956)", () => {
	test("the settings list has one row for it", () => {
		const rows = SHORTCUTS.filter((s) => s.keys.includes("⌘\\"));
		expect(rows).toHaveLength(1);
		expect(rows[0]?.does).toContain("AI 작업실");
	});

	test("one source file takes the Backslash key: the dock's toolbar button", () => {
		const takers = sources(SRC).filter((file) =>
			/Backslash/.test(readFileSync(file, "utf8")),
		);
		expect(takers.map((file) => file.slice(SRC.length + 1))).toEqual([
			"widgets/ai-dock/ui/AiDockToggle.tsx",
		]);
	});
});
