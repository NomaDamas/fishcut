import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectAnalysisStore } from "../src/project-analysis.ts";

const page = (id: string) => ({
	url: `https://www.youtube.com/watch?v=${id}`,
	video_id: `youtube:${id}`,
});

test("a write keeps the entries and fields this version cannot read, so their chats stay restricted", () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-analysis-store-"));
	try {
		const store = new ProjectAnalysisStore(dir);
		// an entry whose link no longer reads, and one with a field of a later version
		const unreadable = {
			id: "old",
			path: "/nowhere/old",
			url: "https://example.com/v/1",
			video_id: "other:1",
		};
		writeFileSync(
			store.file,
			JSON.stringify({
				projects: [
					unreadable,
					{
						id: "kept",
						path: "/nowhere/kept",
						...page("AAAAAAAAAAA"),
						skill: null,
						later: "field",
					},
				],
			}),
		);
		expect(store.read().map((e) => e.id)).toEqual(["kept"]);
		expect(store.mayBeAnalysis("old")).toBe(true);

		store.set({
			id: "new",
			path: "/nowhere/new",
			...page("BBBBBBBBBBB"),
			skill: null,
		});
		store.seenAt("kept", "/moved/kept");
		store.recordSkill(
			[{ sha256: "0".repeat(64), url: page("AAAAAAAAAAA").url }],
			"made",
			() => undefined,
		);

		const { projects } = JSON.parse(readFileSync(store.file, "utf8"));
		expect(projects).toEqual([
			unreadable,
			{
				id: "kept",
				path: "/moved/kept",
				...page("AAAAAAAAAAA"),
				skill: "made",
				later: "field",
			},
			{ id: "new", path: "/nowhere/new", ...page("BBBBBBBBBBB"), skill: null },
		]);
		for (const id of ["old", "kept", "new"])
			expect(store.mayBeAnalysis(id)).toBe(true);
		expect(store.mayBeAnalysis("ordinary")).toBe(false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a second copy is restricted but is never found by its video nor written to by an install", () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-analysis-copy-"));
	try {
		const store = new ProjectAnalysisStore(dir);
		store.set({
			id: "copy",
			path: "/nowhere/copy",
			...page("AAAAAAAAAAA"),
			skill: null,
			copy: true,
		});
		expect(store.mayBeAnalysis("copy")).toBe(true);
		expect(store.of("copy")?.copy).toBe(true);
		expect(
			store.find("youtube:AAAAAAAAAAA", new Set(["copy"])),
		).toBeUndefined();
		store.recordSkill(
			[{ sha256: "0".repeat(64), url: page("AAAAAAAAAAA").url }],
			"made",
			() => undefined,
		);
		expect(store.of("copy")?.skill).toBeNull();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a file that cannot be read restricts every project, is logged once and is not written over", () => {
	const dir = mkdtempSync(join(tmpdir(), "fc-analysis-broken-"));
	const log = spyOn(console, "error").mockImplementation(() => {});
	const entry = {
		id: "new",
		path: "/nowhere/new",
		...page("BBBBBBBBBBB"),
		skill: null,
	};
	try {
		const store = new ProjectAnalysisStore(dir);
		writeFileSync(store.file, "{ broken");
		for (let i = 0; i < 3; i++) {
			expect(store.mayBeAnalysis("ordinary")).toBe(true);
			expect(store.read()).toEqual([]);
		}
		expect(() => store.set(entry)).toThrow("project-analysis.json");
		expect(log.mock.calls).toHaveLength(1);
		expect(String(log.mock.calls[0]?.[0])).toContain("project-analysis.json");
		expect(readFileSync(store.file, "utf8")).toBe("{ broken");
		// fixed, then broken again: said again
		writeFileSync(store.file, JSON.stringify({ projects: [] }));
		expect(store.mayBeAnalysis("ordinary")).toBe(false);
		writeFileSync(store.file, "[]");
		expect(store.mayBeAnalysis("ordinary")).toBe(true);
		expect(log.mock.calls).toHaveLength(2);
	} finally {
		log.mockRestore();
		rmSync(dir, { recursive: true, force: true });
	}
});
