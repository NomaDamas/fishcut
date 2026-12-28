// CapCut's cache folders (`matting/`: tens of thousands of files, many of them tiny JSON without an extension) are carried
// raw (#1717): a read opens only the JSON files the codec reads or writes, so a write never parses or prints the cache
// again, and every cache file comes out byte for byte. Synthetic draft, no lsof.
import { afterAll, describe, expect, test } from "bun:test";
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { VideoDocument } from "../../document/index.ts";
import { draftToDocument } from "../document.ts";
import { NAMESPACE_FILE } from "../namespace.ts";
import { SYNTHETIC_MEDIA, syntheticDrafts } from "../synthetic-drafts.ts";
import {
	isCodecJsonPath,
	jsonOf,
	readDraftFolder,
	writeDraftFolder,
} from "./draft-folder.ts";
import {
	mediaByStat,
	startDraftProject,
	syncDraft,
	thisMacCache,
} from "./draft-sync.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-cache-raw-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const media = join(temp, "media");
mkdirSync(media);
for (const f of ["fake-clip-1.mp4", "fake-clip-2.mp4", "fake-music.mp3"])
	writeFileSync(join(media, f), `fake bytes of ${f}`);
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text.replaceAll(SYNTHETIC_MEDIA, media), "utf8");
}

let n = 0;
const CACHE = 300;

/** A copy of the synthetic draft with a `matting/` cache: tiny JSON files with no extension, and binaries. */
function draftWithCache(): string {
	const draft = join(temp, "drafts", `fishcut-test-cache-${n++}`);
	cpSync(join(temp, "src", "synthetic-basic"), draft, { recursive: true });
	for (let i = 0; i < CACHE; i++) {
		const dir = join(draft, "matting", `h${i % 10}`, String(i % 7));
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, `f${i}`),
			JSON.stringify({ frame: i, box: [0, 1] }),
		);
		writeFileSync(
			join(dir, `b${i}.zip`),
			Buffer.from([0x50, 0x4b, 0x03, 0x04, i % 256, 0xff]),
		);
	}
	// the odd ones: a JSON file printed with CRLF (its re-print differs), one that is no UTF-8, an empty one, a broken one
	const odd = join(draft, "matting", "odd");
	mkdirSync(odd, { recursive: true });
	writeFileSync(join(odd, "crlf"), '{\r\n  "a": 1,\r\n  "b": [1, 2]\r\n}\r\n');
	writeFileSync(
		join(odd, "latin1"),
		Buffer.from([0x7b, 0x22, 0xe9, 0x22, 0x7d]),
	);
	writeFileSync(join(odd, "empty"), "");
	writeFileSync(join(odd, "broken"), "{not json");
	return draft;
}

/** Every file of a tree with its bytes. */
function bytesOf(dir: string, rel = ""): Map<string, string> {
	const out = new Map<string, string>();
	for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
		const r = rel === "" ? e.name : `${rel}/${e.name}`;
		if (e.isDirectory()) for (const [k, v] of bytesOf(dir, r)) out.set(k, v);
		else out.set(r, readFileSync(join(dir, r), "base64"));
	}
	return out;
}

// #1717 (c52ce8a6f, 92e4bb8a0): arbitrary cache bytes are opaque and independently writable after copying.
test("generated cache files stay raw on read and changes to a copy do not affect the originals", () => {
	const source = join(temp, "src", "synthetic-basic");
	const root = join(temp, "property-cache");
	cpSync(source, root, { recursive: true });
	const dir = join(root, "matting", "generated");
	mkdirSync(dir, { recursive: true });
	for (let i = 0; i < 20; i++) {
		const data = Buffer.from(
			Array.from({ length: i * 3 }, (_, j) => (i * 71 + j * 17) % 256),
		);
		writeFileSync(join(dir, `f${i}.json`), data);
	}
	const draft = readDraftFolder(root);
	const before = bytesOf(root);
	const cache = draft.files.filter((f) =>
		f.path.startsWith("matting/generated/"),
	);
	expect(cache).toHaveLength(20);
	expect(cache.every((f) => f.kind === "raw")).toBe(true);
	const dest = join(temp, "property-cache-copy");
	writeDraftFolder(draft, dest);
	expect(bytesOf(dest)).toEqual(before);
	for (const { path } of cache)
		writeFileSync(join(dest, path), "edited in copy");
	expect(bytesOf(root)).toEqual(before);
});

// #1717 (92e4bb8a0): on every carried raw file ask the filesystem for a copy-on-write clone, with fallback.
test("raw-file copies request clone support for each opaque file independently of its size", () => {
	const root = join(temp, "copy-flags");
	cpSync(join(temp, "src", "synthetic-basic"), root, { recursive: true });
	for (let i = 0; i < 6; i++)
		writeFileSync(join(root, `opaque-${i}.bin`), Buffer.alloc(i * 8, i));
	// The child isolates instrumentation of the Node filesystem API from other test files.
	const child = `
		import {mock} from "bun:test";
		import assert from "node:assert/strict";
		import * as fs from "node:fs";
		const [root, dest, module] = process.argv.slice(1);
		const actual={...fs};
		const calls=new Map();
		mock.module("node:fs",()=>({...actual, copyFileSync(from,to,flags){
			calls.set(from,flags);
			return actual.copyFileSync(from,to,flags);
		}}));
		const {readDraftFolder,writeDraftFolder}=await import(module);
		const source=readDraftFolder(root);
		writeDraftFolder(source,dest);
		const raw=source.files.filter((f)=>f.kind==="raw");
		assert.ok(raw.length>=6);
		for(const file of raw) assert.ok((calls.get(file.source) & actual.constants.COPYFILE_FICLONE) !== 0,file.path);
	`;
	const result = Bun.spawnSync([
		process.execPath,
		"-e",
		child,
		"--",
		root,
		join(temp, "copy-flags-out"),
		join(import.meta.dir, "draft-folder.ts"),
	]);
	expect(result.exitCode, result.stderr.toString()).toBe(0);
});

describe("the JSON files a read opens", () => {
	test("are the ones the codec reads or writes by name", () => {
		for (const path of [
			"draft_info.json",
			"draft_meta_info.json",
			"fishcut.json",
			"Timelines/project.json",
			"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json",
		])
			expect(isCodecJsonPath(path)).toBe(true);
		for (const path of [
			"draft_virtual_store.json",
			"key_value.json",
			"matting/h1/2/f3",
			"matting/draft_info.json",
			"Timelines/a/b/draft_info.json",
			"materials/videoTracking/t1/data.json",
		])
			expect(isCodecJsonPath(path)).toBe(false);
		expect(NAMESPACE_FILE).toBe("fishcut.json");
	});

	test("a cache of many small JSON files is carried raw, and written out byte for byte", () => {
		const draft = draftWithCache();
		const read = readDraftFolder(draft);
		const cache = read.files.filter((f) => f.path.startsWith("matting/"));
		expect(cache).toHaveLength(2 * CACHE + 4);
		// not opened: no tree, and nothing said about why (the reader never looked)
		for (const f of cache) {
			expect(f.kind).toBe("raw");
			expect(f.kind === "raw" && f.note).toBeUndefined();
		}
		// the files the codec reads are trees
		for (const path of [
			"draft_info.json",
			"draft_meta_info.json",
			"Timelines/project.json",
			read.timelinePath,
		])
			expect(read.files.find((f) => f.path === path)?.kind).toBe("json");
		// read with every file opened, the cache JSON files are trees again: that is what this read skips
		const all = readDraftFolder(draft, { allJson: true });
		expect(
			all.files.filter(
				(f) => f.kind === "json" && f.path.startsWith("matting/"),
			).length,
		).toBeGreaterThanOrEqual(CACHE);
		const out = join(temp, "out", `copy-${n++}`);
		writeDraftFolder(read, out);
		expect(bytesOf(out)).toEqual(bytesOf(draft));
	});

	test("a cache file is not opened by a read: one that cannot be read does not stop it", () => {
		if (process.getuid?.() === 0) return;
		const draft = draftWithCache();
		const sealed = join(draft, "matting/h0/0/f0");
		chmodSync(sealed, 0o000);
		try {
			const read = readDraftFolder(draft);
			expect(read.files.find((f) => f.path === "matting/h0/0/f0")?.kind).toBe(
				"raw",
			);
			// reading every file opens it
			expect(() => readDraftFolder(draft, { allJson: true })).toThrow();
		} finally {
			chmodSync(sealed, 0o644);
		}
	});

	test("a file the codec names but the read left raw, such as a tracker's data.json, is opened when asked", () => {
		const draft = draftWithCache();
		const dir = join(draft, "materials/videoTracking/t1");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "data.json"), '{"baseline":[],"data":[]}');
		const read = readDraftFolder(draft);
		const file = read.files.find(
			(f) => f.path === "materials/videoTracking/t1/data.json",
		);
		expect(file?.kind).toBe("raw");
		const doc = jsonOf(read, "materials/videoTracking/t1/data.json");
		expect(doc?.root.t).toBe("obj");
		// once opened it is the same tree each time; a file that is no JSON, or is gone, is nothing
		expect(jsonOf(read, "materials/videoTracking/t1/data.json")).toBe(doc);
		expect(jsonOf(read, "matting/odd/broken")).toBeUndefined();
		expect(jsonOf(read, "matting/h0/0/b0.zip")).toBeUndefined();
		expect(jsonOf(read, "matting/none")).toBeUndefined();
		// a file that is a tree already is given as it is
		expect(jsonOf(read, "draft_meta_info.json")?.root.t).toBe("obj");
	});
});

describe("an in-place write of a draft with a cache", () => {
	test("changes the timeline and leaves every cache file byte for byte", () => {
		const draft = draftWithCache();
		const dir = join(temp, "projects", `p${n++}`);
		const folder = readDraftFolder(draft);
		const doc = JSON.parse(
			JSON.stringify(
				draftToDocument(folder, { media: mediaByStat, cache: thisMacCache([]) })
					.doc,
			),
		) as VideoDocument;
		startDraftProject(dir, { draft, source: folder, doc, documentId: doc.id });
		const withOpacity = (opacity: number) => {
			const next = structuredClone(doc);
			const video = next.tracks
				.flatMap((t) => t.segments)
				.find((s) => s.kind === "video");
			if (!video) throw new Error("the synthetic draft has a video 조각");
			(video.props as Record<string, unknown>).opacity = opacity;
			return next;
		};
		const before = bytesOf(draft);
		for (const [i, opacity] of [0.5, 0.7].entries()) {
			const r = syncDraft(dir, withOpacity(opacity), {
				backup: "project",
				holders: [],
				cacheRoots: [],
				...(i === 0 ? { start: true } : {}),
			});
			expect(r.written).toBe(true);
			expect(r.verified).toBe(true);
		}
		const after = bytesOf(draft);
		expect(after.get("draft_info.json")).not.toBe(
			before.get("draft_info.json"),
		);
		for (const [path, bytes] of before)
			if (path.startsWith("matting/")) expect(after.get(path)).toBe(bytes);
		expect(
			[...after.keys()].filter((p) => p.startsWith("matting/")),
		).toHaveLength(2 * CACHE + 4);
		expect(statSync(draft).isDirectory()).toBe(true);
	});
});
