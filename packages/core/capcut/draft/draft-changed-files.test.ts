// `changedDraftFiles` (draft-sync.ts): the JSON files of a written draft that differ from the draft it was made from.
// The result is the same as the plain scan it replaced (#1717: that scan ran once per file, 14k times on a draft with a
// 14k-file cache).
import { describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseJson, serializeJson } from "../json-lossless.ts";
import { syntheticDrafts } from "../synthetic-drafts.ts";
import { type DraftFolder, readDraftFolder } from "./draft-folder.ts";
import { changedDraftFiles } from "./draft-sync.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-changed-files-test-"));
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text, "utf8");
}

/** What the function did before it used a set: the same answer, one scan of `out.files` per file of `draft`. */
function reference(draft: DraftFolder, out: DraftFolder): string[] {
	const before = new Map<string, string>();
	for (const f of draft.files)
		if (f.kind === "json") before.set(f.path, serializeJson(f.doc));
	const paths: string[] = [];
	for (const f of out.files) {
		if (f.kind !== "json") continue;
		if (before.get(f.path) !== serializeJson(f.doc)) paths.push(f.path);
	}
	for (const f of draft.files)
		if (f.kind === "json" && !out.files.some((o) => o.path === f.path))
			paths.push(f.path);
	return paths.sort();
}

function draftWithCache(files: number): DraftFolder {
	const draft = join(temp, `draft-${files}`);
	cpSync(join(temp, "src", "synthetic-basic"), draft, { recursive: true });
	for (let i = 0; i < files; i++) {
		const dir = join(draft, "matting", String(i % 20));
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, `m${i}`), JSON.stringify({ id: i, box: [0, 1] }));
	}
	// every file opened: the cache files are trees here, as the codec's own files are
	return readDraftFolder(draft, { allJson: true });
}

// #1717 (19b750c5a): set-based detection gives the reference scan's exact changed paths for every generated combination.
test("changed paths are independent of cache order and include every rewritten or dropped JSON file", () => {
	const draft = draftWithCache(10);
	for (let mask = 0; mask < 16; mask++) {
		const changed = new Set(
			Array.from({ length: 4 }, (_, i) => `matting/${i}/m${i}`).filter(
				(_, i) => mask & (1 << i),
			),
		);
		const out: DraftFolder = {
			...draft,
			files: [...draft.files]
				.reverse()
				.filter((f) => f.path !== "matting/9/m9")
				.map((f) =>
					f.kind === "json" && changed.has(f.path)
						? { ...f, doc: parseJson('{"changed":true}') }
						: f,
				),
		};
		expect(changedDraftFiles(draft, out)).toEqual(
			[...changed, "matting/9/m9"].sort(),
		);
		expect(changedDraftFiles(draft, out)).toEqual(reference(draft, out));
	}
});

describe("changedDraftFiles", () => {
	test("names a changed JSON file, an added one and a removed one, and nothing else", () => {
		const draft = draftWithCache(50);
		const jsonPaths = draft.files
			.filter((f) => f.kind === "json")
			.map((f) => f.path);
		const changedPath = "matting/3/m3";
		const removedPath = "matting/4/m4";
		expect(jsonPaths).toContain(changedPath);
		const out: DraftFolder = {
			...draft,
			files: [
				...draft.files
					.filter((f) => f.path !== removedPath)
					.map((f) =>
						f.path === changedPath && f.kind === "json"
							? { ...f, doc: parseJson('{"id":3,"box":[0,2]}') }
							: f,
					),
				{
					kind: "json" as const,
					path: "matting/added.json",
					doc: parseJson("{}"),
				},
				{ kind: "raw" as const, path: "a.bin", source: "/x", bytes: 1 },
			],
		};
		const got = changedDraftFiles(draft, out);
		expect(got).toEqual(
			[changedPath, "matting/added.json", removedPath].sort(),
		);
		expect(got).toEqual(reference(draft, out));
		expect(changedDraftFiles(draft, draft)).toEqual([]);
		// a JSON file the write turns into a raw file counts as gone from the JSON files, as before
		const asRaw: DraftFolder = {
			...draft,
			files: draft.files.map((f) =>
				f.path === changedPath
					? { kind: "raw" as const, path: f.path, source: "/x", bytes: 1 }
					: f,
			),
		};
		expect(changedDraftFiles(draft, asRaw)).toEqual(reference(draft, asRaw));
		expect(changedDraftFiles(draft, asRaw)).toEqual([]);
	});

	test("a draft with a cache of many JSON files gives the same answer as the scan", () => {
		const draft = draftWithCache(2000);
		expect(draft.files.filter((f) => f.kind === "json").length).toBeGreaterThan(
			2000,
		);
		const out: DraftFolder = {
			...draft,
			files: draft.files.filter((f) => f.path !== "matting/1/m1"),
		};
		expect(changedDraftFiles(draft, out)).toEqual(["matting/1/m1"]);
		expect(changedDraftFiles(draft, out)).toEqual(reference(draft, out));
	});
});
