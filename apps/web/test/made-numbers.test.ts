import { expect, test } from "bun:test";
import type { MadeVideo, ShelfEntry } from "@fishcut/core/discovery/shelf";
import {
	madeNumbers,
	viewsLine,
} from "../src/pages/projects/lib/made-numbers.ts";
import type { ProjectSummary } from "../src/shared/api/index.ts";

const project = (id: string, more: object = {}) =>
	({ id, name: id, ...more }) as unknown as ProjectSummary;
const video = (project_id: string | undefined, more: object = {}) =>
	({
		key: `key-${project_id}`,
		title: "예시",
		posted: true,
		...(project_id ? { project_id } : {}),
		...more,
	}) as MadeVideo;
const entry = (id: string, made: MadeVideo[]) =>
	({ id, made }) as unknown as ShelfEntry;

test("a row takes the numbers of the video that names its project, for this 출처 only", () => {
	const rows = [project("a"), project("b")];
	const found = madeNumbers(
		[
			entry("youtube:OTHER", [video("a", { views: 1 })]),
			entry("youtube:THIS", [
				video("a", { views: 900 }),
				video(undefined, { views: 5 }),
			]),
		],
		"youtube:THIS",
		rows,
		rows,
	);
	expect([...found.keys()]).toEqual(["a"]);
	expect(found.get("a")?.views).toBe(900);
});

test("a video's row is found by a version of it, and the first of two is taken", () => {
	const original = project("a", {
		version_id: "v0",
		version_ids: ["v0", "v1"],
	});
	const version = project("a1", {
		version_id: "v1",
		version_ids: ["v0", "v1"],
	});
	const found = madeNumbers(
		[
			entry("youtube:THIS", [
				video("a1", { views: 70 }),
				video("a1", { views: 3 }),
			]),
		],
		"youtube:THIS",
		[original],
		[original, { ...version, version_ids: undefined } as ProjectSummary],
	);
	expect(found.get("a")?.views).toBe(70);
});

test("views are written when they are known, and never made up", () => {
	expect(viewsLine(undefined)).toBeNull();
	expect(viewsLine(video("a"))).toBeNull();
	expect(viewsLine(video("a", { posted: false }))).toEqual({
		words: "아직 안 올림",
	});
	expect(viewsLine(video("a", { views: 0, tone: "new" }))).toEqual({
		words: "0회",
	});
	expect(viewsLine(video("a", { views: 4435, tone: "low" }))).toEqual({
		words: "4,435회",
		tone: "low",
	});
	expect(viewsLine(video("a", { views: 1_040_000, tone: "high" }))).toEqual({
		words: "104만회",
		tone: "high",
	});
	expect(viewsLine(video("a", { views: 35_000, tone: "middle" }))).toEqual({
		words: "3.5만회",
	});
});
