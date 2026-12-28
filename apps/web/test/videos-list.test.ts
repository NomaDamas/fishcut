// 모든 영상 (#1733), the parts with no screen: the sort of the list (최근 연 순 by the daemon's `opened_at`, 이름 순 in
// Korean order with numbers by value), the line under a card (오늘, 어제, 이 해, 지난해), and which items of a
// project's menu are off, with the reason. The screen side is videos.e2e.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { isDone, splitByDone } from "../src/entities/project/lib/done.ts";
import { foldVersions } from "../src/entities/project/lib/versions.ts";
import {
	DEFAULT_WALL_SORT,
	isWallSort,
	sortProjects,
	WALL_SORTS,
} from "../src/pages/projects/lib/sort-projects.ts";
import { projectMenuEntries } from "../src/pages/projects/ui/VideoWall.tsx";
import type { ProjectSummary } from "../src/shared/api/index.ts";
import { lastOpenedLabel } from "../src/shared/lib/time.ts";

const project = (
	name: string,
	opened_at?: string,
	extra: Partial<ProjectSummary> = {},
): ProjectSummary => ({
	id: name,
	name,
	path: `/p/${name}`,
	document_path: `/p/${name}/document.json`,
	opened_at,
	revision: 1,
	saved_revision: 1,
	last_save_error: null,
	can_undo: false,
	can_redo: false,
	undo: [],
	redo: [],
	gesture: null,
	...extra,
});

const names = (list: readonly ProjectSummary[]) => list.map((p) => p.name);

describe("foldVersions: one card for one video (#2250)", () => {
	const video = project("video", "2026-12-01T00:00:00.000Z", {
		version_ids: ["a", "b"],
		done: { done: false, by: null, override: null },
	});
	const a = project("a", "2026-12-03T00:00:00.000Z", { version_id: "a" });
	const published = {
		...a,
		done: { done: true, by: "published", override: null },
	} satisfies ProjectSummary;
	test("an open version has no card, and its video was last opened when it was", () => {
		const cards = foldVersions([a, video]);
		expect(names(cards)).toEqual(["video"]);
		expect(cards[0]?.opened_at).toBe("2026-12-03T00:00:00.000Z");
		const one = project("one", undefined, { version_ids: ["a"] });
		expect(names(foldVersions([a, one]))).toEqual(["one"]);
	});
	test("its video was opened in the app when the last of them was (#2656)", () => {
		const opened = { ...a, app_opened_at: "2026-12-05T00:00:00.000Z" };
		expect(foldVersions([opened, video])[0]?.app_opened_at).toBe(
			"2026-12-05T00:00:00.000Z",
		);
		const later = { ...video, app_opened_at: "2026-12-06T00:00:00.000Z" };
		expect(foldVersions([opened, later])[0]?.app_opened_at).toBe(
			"2026-12-06T00:00:00.000Z",
		);
		expect("app_opened_at" in (foldVersions([a, video])[0] ?? {})).toBe(false);
	});
	test("a version with no listed video keeps its card; a working copy never has one", () => {
		expect(names(foldVersions([a]))).toEqual(["a"]);
		const copy = project("copy", undefined, {
			version_id: "x",
			work_copy: true,
		});
		expect(names(foldVersions([copy, a]))).toEqual(["a"]);
	});
	test("a published version makes its video 완료, unless the person moved the video back", () => {
		const cards = foldVersions([published, video]);
		expect(names(cards)).toEqual(["video"]);
		expect(cards[0]?.done).toEqual({
			done: true,
			by: "published",
			override: null,
		});
		const back = {
			...video,
			done: { done: false, by: null, override: "active" },
		} satisfies ProjectSummary;
		expect(isDone(foldVersions([published, back])[0] as ProjectSummary)).toBe(
			false,
		);
	});
	test("projects linked to their own draft, or to each other's, never hide one another", () => {
		const own = (name: string) =>
			project(name, undefined, { version_id: "a", version_ids: ["a"] });
		expect(names(foldVersions([own("x"), own("y")]))).toEqual(["x", "y"]);
		expect(names(foldVersions([own("x"), video]))).toEqual(["video"]);
		const p = project("p", undefined, { version_id: "a", version_ids: ["b"] });
		const q = project("q", undefined, { version_id: "b", version_ids: ["a"] });
		expect(names(foldVersions([p, q]))).toEqual(["p", "q"]);
	});
	test("a video that opens its newest version has its own project in the menu", () => {
		const ids = (p: ProjectSummary) =>
			projectMenuEntries(p).map((e) => ("id" in e ? e.id : ""));
		expect(ids({ ...video, newest_version: "a" })[0]).toBe("open-video");
		expect(ids(video)).not.toContain("open-video");
	});
});

describe("sortProjects", () => {
	test("최근 연 순 puts the newest opened_at first", () => {
		const list = [
			project("a", "2026-11-20T10:00:00.000Z"),
			project("b", "2026-11-25T10:00:00.000Z"),
			project("c", "2026-11-22T10:00:00.000Z"),
		];
		expect(names(sortProjects(list, "recent"))).toEqual(["b", "c", "a"]);
	});

	test("a project with no time (an older daemon) goes after the timed ones, later places first", () => {
		const list = [
			project("old1"),
			project("timed", "2026-11-01T00:00:00.000Z"),
			project("old2"),
			project("broken", "not a time"),
		];
		expect(names(sortProjects(list, "recent"))).toEqual([
			"timed",
			"broken",
			"old2",
			"old1",
		]);
	});

	// #2656: the home's 이어서 만들기 줄
	test("app order puts what was opened in the app first, then the rest as 최근 연 순", () => {
		const list = [
			project("cli-new", "2026-11-28T00:00:00.000Z"),
			project("mine-old", "2026-11-21T00:00:00.000Z", {
				app_opened_at: "2026-11-21T00:00:00.000Z",
			}),
			project("cli-old", "2026-11-22T00:00:00.000Z"),
			project("mine-new", "2026-11-23T00:00:00.000Z", {
				app_opened_at: "2026-11-23T00:00:00.000Z",
			}),
		];
		expect(names(sortProjects(list, "app"))).toEqual([
			"mine-new",
			"mine-old",
			"cli-new",
			"cli-old",
		]);
		// 모든 영상 keeps its own order
		expect(names(sortProjects(list, "recent"))).toEqual([
			"cli-new",
			"mine-new",
			"cli-old",
			"mine-old",
		]);
	});

	test("app order with nothing opened in the app is 최근 연 순", () => {
		const list = [
			project("old1"),
			project("b", "2026-11-25T10:00:00.000Z"),
			project("a", "2026-11-20T10:00:00.000Z"),
			project("old2"),
		];
		expect(names(sortProjects(list, "app"))).toEqual(
			names(sortProjects(list, "recent")),
		);
	});

	test("equal times keep the later place in the daemon's list first", () => {
		const at = "2026-11-25T10:00:00.000Z";
		const list = [project("x", at), project("y", at)];
		expect(names(sortProjects(list, "recent"))).toEqual(["y", "x"]);
	});

	test("이름 순 is Korean order with numbers by value", () => {
		const list = [
			project("영상 10"),
			project("나비"),
			project("영상 2"),
			project("가방"),
			project("2026-11-25 14.32"),
		];
		expect(names(sortProjects(list, "name"))).toEqual([
			"2026-11-25 14.32",
			"가방",
			"나비",
			"영상 2",
			"영상 10",
		]);
	});

	test("the same name falls back to the newest first", () => {
		const list = [
			project("같은", "2026-11-01T00:00:00.000Z", { id: "old" }),
			project("같은", "2026-11-02T00:00:00.000Z", { id: "new" }),
		];
		expect(sortProjects(list, "name").map((p) => p.id)).toEqual(["new", "old"]);
	});

	test("returns a new list and leaves the input alone", () => {
		const list = [project("b"), project("a")];
		const copy = [...list];
		const sorted = sortProjects(list, "name");
		expect(sorted).not.toBe(list);
		expect(list).toEqual(copy);
	});

	test("the sort ids", () => {
		expect(WALL_SORTS.map((s) => s.label)).toEqual(["최근 연 순", "이름 순"]);
		expect(DEFAULT_WALL_SORT).toBe("recent");
		expect(isWallSort("name")).toBe(true);
		expect(isWallSort("size")).toBe(false);
		expect(isWallSort(null)).toBe(false);
	});
});

describe("lastOpenedLabel", () => {
	// local time on purpose: the line is the person's clock
	const now = new Date(2026, 10, 25, 15, 0);
	const at = (y: number, m: number, d: number, h = 14, min = 32) =>
		new Date(y, m - 1, d, h, min).toISOString();

	test("today, yesterday, this year, earlier years", () => {
		expect(lastOpenedLabel(at(2026, 11, 25), now)).toBe("오늘 14:32");
		expect(lastOpenedLabel(at(2026, 11, 24, 9, 5), now)).toBe("어제 09:05");
		expect(lastOpenedLabel(at(2026, 11, 23), now)).toBe("11월 23일 14:32");
		expect(lastOpenedLabel(at(2025, 11, 23), now)).toBe("2025. 11. 23.");
	});

	test("yesterday also across a month and a year", () => {
		expect(lastOpenedLabel(at(2026, 10, 31), new Date(2026, 10, 1, 8, 0))).toBe(
			"어제 14:32",
		);
		expect(lastOpenedLabel(at(2025, 12, 31), new Date(2026, 0, 1, 8, 0))).toBe(
			"어제 14:32",
		);
	});

	test("no time or a broken one gives no line", () => {
		expect(lastOpenedLabel(undefined, now)).toBeNull();
		expect(lastOpenedLabel("", now)).toBeNull();
		expect(lastOpenedLabel("yesterday-ish", now)).toBeNull();
	});
});

describe("projectMenuEntries", () => {
	afterEach(() => {
		// biome-ignore lint/suspicious/noExplicitAny: the test fakes the page's `window`
		delete (globalThis as any).window;
	});

	const items = (p: ProjectSummary) =>
		projectMenuEntries(p).flatMap((e) => (e.kind === "item" ? [e] : []));

	test("rename, Finder, 완료로 옮기기, take out, and no delete", () => {
		expect(items(project("a")).map((i) => i.id)).toEqual([
			"rename",
			"reveal",
			"done",
			"remove",
		]);
		expect(
			items(project("a"))
				.map((i) => i.label)
				.join(" "),
		).not.toMatch(/삭제|지우기/);
	});

	test("Finder is off with its reason in a browser tab and on in the desktop app", () => {
		const reveal = (p: ProjectSummary) =>
			items(p).find((i) => i.id === "reveal");
		expect(reveal(project("a"))?.disabled).toBe(true);
		expect(reveal(project("a"))?.reason).toBeTruthy();
		// biome-ignore lint/suspicious/noExplicitAny: the test fakes the page's `window`
		(globalThis as any).window = {
			fishcutDesktop: { showFile: async () => true },
		};
		expect(reveal(project("a"))?.disabled).toBeFalsy();
	});

	test("take out is off with its reason while changes are unsaved", () => {
		const remove = (p: ProjectSummary) =>
			items(p).find((i) => i.id === "remove");
		expect(remove(project("a"))?.disabled).toBeFalsy();
		expect(remove(project("a", undefined, { revision: 3 }))?.disabled).toBe(
			true,
		);
		expect(
			remove(project("a", undefined, { last_save_error: "disk full" }))?.reason,
		).toBeTruthy();
	});
});

describe("진행 중 / 완료 (#2083)", () => {
	const flagged = (
		name: string,
		done: boolean | undefined,
		extra: Partial<ProjectSummary> = {},
	) =>
		project(name, undefined, {
			...(done === undefined
				? {}
				: {
						done: {
							done,
							by: done ? "published" : null,
							override: null,
						},
					}),
			...extra,
		});
	const items = (p: ProjectSummary) =>
		projectMenuEntries(p).flatMap((e) => (e.kind === "item" ? [e] : []));

	test("a project is done when the daemon says so; a daemon that says nothing leaves it in progress", () => {
		expect(isDone(flagged("a", true))).toBe(true);
		expect(isDone(flagged("a", false))).toBe(false);
		expect(isDone(flagged("a", undefined))).toBe(false);
	});

	test("the two tabs split the list and each keeps the order it came in", () => {
		const list = [
			flagged("a", true),
			flagged("b", false),
			flagged("c", undefined),
			flagged("d", true),
		];
		const { active, done } = splitByDone(list);
		expect(names(active)).toEqual(["b", "c"]);
		expect(names(done)).toEqual(["a", "d"]);
		expect(splitByDone([])).toEqual({ active: [], done: [] });
	});

	test("the menu offers 완료로 옮기기 in progress and 진행 중으로 되돌리기 once done", () => {
		const move = (p: ProjectSummary) =>
			items(p).find((i) => i.id === "done" || i.id === "reopen");
		expect(move(flagged("a", false))).toMatchObject({
			id: "done",
			label: "완료로 옮기기",
		});
		expect(move(flagged("a", false))?.disabled).toBeFalsy();
		expect(move(flagged("a", true))).toMatchObject({
			id: "reopen",
			label: "진행 중으로 되돌리기",
		});
		expect(move(flagged("a", true))?.disabled).toBeFalsy();
	});

	test("a daemon that sends no done state cannot move a project: the item is off with its reason", () => {
		const entry = items(flagged("a", undefined)).find((i) => i.id === "done");
		expect(entry?.disabled).toBe(true);
		expect(entry?.reason).toBeTruthy();
	});

	test("moving between the tabs stays open while changes are unsaved", () => {
		const entry = items(flagged("a", false, { revision: 3 })).find(
			(i) => i.id === "done",
		);
		expect(entry?.disabled).toBeFalsy();
	});
	// 초안 삭제 (#2084)
	const trashEntry = (p: ProjectSummary) =>
		items(p).find((i) => i.id === "trash-draft");

	test("CapCut 초안 삭제 is only on a 완료 영상 that is a CapCut draft project", () => {
		const draft = { draft_project: true };
		expect(trashEntry(flagged("a", true))).toBeUndefined();
		expect(trashEntry(flagged("a", false, draft))).toBeUndefined();
		expect(
			trashEntry(
				flagged("a", true, {
					...draft,
					capcut_trash: { published: true, trashed_at: null },
				}),
			),
		).toMatchObject({ id: "trash-draft", label: "CapCut 초안 삭제…" });
		// it is the only item that moves a folder, and it sits before 목록에서 빼기
		const ids = items(
			flagged("a", true, {
				...draft,
				capcut_trash: { published: true, trashed_at: null },
			}),
		).map((i) => i.id);
		expect(ids.indexOf("trash-draft")).toBeLessThan(ids.indexOf("remove"));
	});

	test("it is on for a published draft and off, with its reason, when none went out, when it is gone, and for an old daemon", () => {
		const on = trashEntry(
			flagged("a", true, {
				draft_project: true,
				capcut_trash: { published: true, trashed_at: null },
			}),
		);
		expect(on?.disabled).toBeFalsy();
		const notPublished = trashEntry(
			flagged("a", true, {
				draft_project: true,
				capcut_trash: { published: false, trashed_at: null },
			}),
		);
		expect(notPublished?.disabled).toBe(true);
		expect(notPublished?.reason).toContain("게시한 영상");
		const gone = trashEntry(
			flagged("a", true, {
				draft_project: true,
				capcut_trash: { published: true, trashed_at: "2026-12-08T10:00:00Z" },
			}),
		);
		expect(gone?.disabled).toBe(true);
		expect(gone?.reason).toContain("이미 삭제");
		const old = trashEntry(flagged("a", true, { draft_project: true }));
		expect(old?.disabled).toBe(true);
		expect(old?.reason).toBeTruthy();
	});
});
