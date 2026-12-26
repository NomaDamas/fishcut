// CapCut 9.8.0 writes the same entry into `materials.videos` more than once (same id, equal content) and several 조각
// point at that id. The import must read it, the writer must give the entry back at every position, and an id repeated
// with other content or in another list stays refused. The drafts below are made from synthetic-basic (all values fake).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { type DraftFile, readDraftFolder } from "./draft/draft-folder.ts";
import { documentToDraft } from "./from-document.ts";
import { serializeJson } from "./json-lossless.ts";
import { classifyDraft } from "./resources.ts";
import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "./synthetic-drafts.ts";
import { draftToDocument } from "./to-document.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-repeated-material-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const VIDEO_A = "5EED0020-0000-4000-8000-000000000001";
const SEG_A = "5EED0010-0000-4000-8000-000000000001";
const SEG_B = "5EED0010-0000-4000-8000-000000000002";
const TIMELINE =
	"Timelines/5EED0002-0000-4000-8000-000000000001/draft_info.json";

type Entry = { [k: string]: unknown };
type Info = {
	materials: { [list: string]: Entry[] };
	tracks: { segments: Entry[] }[];
};

let n = 0;
function draftWith(change: (info: Info) => void): string {
	const root = join(temp, `src-${n++}`);
	writeSyntheticDrafts(root);
	const dir = join(root, "synthetic-basic");
	for (const rel of ["draft_info.json", TIMELINE]) {
		const file = join(dir, rel);
		const info = JSON.parse(readFileSync(file, "utf8")) as Info;
		change(info);
		writeFileSync(file, JSON.stringify(info));
	}
	return dir;
}
const media = (r: { path: string }) =>
	r.path.startsWith(SYNTHETIC_MEDIA)
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;
function open(dir: string) {
	const draft = readDraftFolder(dir);
	return { draft, ...draftToDocument(draft, { media } as never) };
}
/** The last character of every id of a `materials` list in the written timeline. */
function written(files: readonly DraftFile[], list: string): string[] {
	const f = files.find((x) => x.path === TIMELINE);
	if (f?.kind !== "json") throw new Error("no timeline");
	const info = JSON.parse(serializeJson(f.doc)) as Info;
	return (info.materials[list] ?? []).map((e) => String(e.id).slice(-1));
}
const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());

/** The entries of `materials.videos` with this id in the written timeline. */
function copies(files: readonly DraftFile[], id: string): Entry[] {
	const f = files.find((x) => x.path === TIMELINE);
	if (f?.kind !== "json") throw new Error("no timeline");
	const info = JSON.parse(serializeJson(f.doc)) as Info;
	return (info.materials.videos ?? []).filter((e) => e.id === id);
}

/** [A, A, B, A]: the entry of the first video is repeated twice, once next to itself and once after another entry. */
const repeated = (info: Info) => {
	const [a, b] = info.materials.videos as Entry[];
	if (!a || !b) throw new Error("no videos");
	info.materials.videos = [a, structuredClone(a), b, structuredClone(a)];
};
/** The second 조각 uses the first video too, and the list holds the entry three times (CapCut's own shape). */
const shared = (info: Info) => {
	const [a] = info.materials.videos as Entry[];
	const seg = info.tracks[0]?.segments[1];
	if (!a || !seg) throw new Error("no videos");
	info.materials.videos = [a, structuredClone(a), structuredClone(a)];
	seg.material_id = VIDEO_A;
};

// #1329 (1d72827ae): copies that share the draft's timeline UUID must open as separate projects.
test("importing generated sibling copies assigns distinct stable project ids", () => {
	const source = readDraftFolder(draftWith(() => {}));
	const ids = new Set<string>();
	for (let number = 0; number < 24; number++) {
		const copy = { ...source, root: join(temp, `복사 ${number}`) };
		const first = draftToDocument(copy, { media }).doc.id;
		expect(draftToDocument(copy, { media }).doc.id).toBe(first);
		expect(ids.has(first)).toBe(false);
		ids.add(first);
	}
});

describe("a material id repeated with equal content in one list", () => {
	test("is read, and the draft writes back as it came, with no edit", () => {
		for (const change of [repeated, shared]) {
			const { draft, doc } = open(draftWith(change));
			expect(doc.tracks.length).toBeGreaterThan(0);
			expect(documentToDraft(doc, draft).files).toEqual(draft.files);
		}
	});

	test("keeps every position through an edit that does not touch the entry", () => {
		const { draft, doc } = open(draftWith(repeated));
		const sped = runner.apply(
			doc,
			[{ type: "segment.set_speed", params: { segment_id: SEG_B, speed: 2 } }],
			{ actor: "ai" },
		);
		expect(sped.ok).toBe(true);
		if (!sped.ok) return;
		const files = documentToDraft(sped.doc, draft).files;
		expect(files).not.toEqual(draft.files);
		expect(written(files, "videos")).toEqual(["1", "1", "2", "1"]);
	});

	test("an edit that changes the repeated entry changes every copy alike", () => {
		const { draft, doc } = open(draftWith(shared));
		const changed = runner.apply(
			doc,
			[
				{
					type: "asset.refresh_props",
					params: { asset_id: VIDEO_A, props: { width: 640, height: 360 } },
				},
			],
			{ actor: "ai" },
		);
		expect(changed.ok).toBe(true);
		if (!changed.ok) return;
		const files = documentToDraft(changed.doc, draft).files;
		expect(written(files, "videos")).toEqual(["1", "1", "1"]);
		expect(copies(files, VIDEO_A).map((e) => e.width)).toEqual([640, 640, 640]);
	});

	test("deleting one user keeps the entry at every position; deleting the last user drops the entry with all its copies", () => {
		const { draft, doc } = open(draftWith(shared));
		const one = runner.apply(
			doc,
			[{ type: "segment.delete", params: { segment_id: SEG_B } }],
			{ actor: "ai" },
		);
		expect(one.ok).toBe(true);
		if (!one.ok) return;
		expect(written(documentToDraft(one.doc, draft).files, "videos")).toEqual([
			"1",
			"1",
			"1",
		]);
		const both = runner.apply(
			doc,
			[
				{ type: "segment.delete", params: { segment_id: SEG_A } },
				{ type: "segment.delete", params: { segment_id: SEG_B } },
			],
			{ actor: "ai" },
		);
		expect(both.ok).toBe(true);
		if (!both.ok) return;
		const left = written(documentToDraft(both.doc, draft).files, "videos");
		expect(left).toEqual([]); // the unused entry goes with all its copies
	});

	test("the classifier counts the repeated entry once", () => {
		const dir = draftWith(repeated);
		const records = classifyDraft(
			JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8")),
			{ cacheRoots: [], exists: () => false },
		).records;
		expect(records.filter((r) => r.id === VIDEO_A).length).toBe(1);
	});
});

// #1414 (193e3cf60): enumerate every four-entry order of two materials where both appear.
test("editing a material updates every occurrence while preserving the generated order", () => {
	for (let bits = 1; bits < 15; bits++) {
		const indices = Array.from({ length: 4 }, (_, i) => (bits >> i) & 1);
		const { doc, draft } = open(
			draftWith((info) => {
				const material = info.materials.videos;
				if (!material?.[1]) throw new Error("synthetic draft needs two videos");
				info.materials.videos = indices.map((i) =>
					structuredClone(material[i] as Entry),
				);
			}),
		);
		const width = 600 + bits;
		const result = runner.apply(
			doc,
			{
				type: "asset.refresh_props",
				params: { asset_id: VIDEO_A, props: { width, height: 360 } },
			},
			{ actor: "ai" },
		);
		if (!result.ok) throw new Error(JSON.stringify(result.errors));
		const files = documentToDraft(result.doc, draft).files;
		expect(written(files, "videos")).toEqual(indices.map((i) => String(i + 1)));
		expect(copies(files, VIDEO_A).map((entry) => entry.width)).toEqual(
			indices.filter((i) => i === 0).map(() => width),
		);
	}
});

describe("a repeated material id that stays refused", () => {
	test("other content in the same list says so", () => {
		const dir = draftWith((info) => {
			const [a] = info.materials.videos as Entry[];
			if (!a) throw new Error("no videos");
			info.materials.videos?.push({ ...a, material_name: "other.mp4" });
		});
		expect(() => open(dir)).toThrow(
			`material id ${VIDEO_A} appears twice in materials.videos with different content`,
		);
	});

	test("another list says so, even with equal content", () => {
		const dir = draftWith((info) => {
			const [a] = info.materials.videos as Entry[];
			if (!a) throw new Error("no videos");
			info.materials.stickers?.push(structuredClone(a));
		});
		expect(() => open(dir)).toThrow(
			`material id ${VIDEO_A} appears twice, in materials.videos and materials.stickers`,
		);
	});
});
