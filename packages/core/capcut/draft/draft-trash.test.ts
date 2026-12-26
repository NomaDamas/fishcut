// 초안 삭제 (#2084), the part of core: which folder `checkTrashTarget` lets through (and every way it refuses), and the
// record that a draft went to the Trash (`draft-trashed.json`): it counts only while the folder is gone, and a later
// write refuses with that reason (`readDraftGround`).
import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DraftSyncError, readDraftGround } from "./draft-sync.ts";
import {
	checkTrashTarget,
	DRAFT_TRASHED_FILE,
	DraftTrashRefusal,
	readDraftTrashed,
	writeDraftTrashed,
} from "./draft-trash.ts";

const roots: string[] = [];
afterEach(() => {
	for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

interface Layout {
	base: string;
	root: string;
	draft: string;
}

/** A drafts root the way CapCut keeps it (`com.lveditor.draft` with `root_meta_info.json`) and one draft in it. */
function layout(
	o: {
		meta?: { [key: string]: unknown } | null;
		rootPath?: string | null;
		rootMeta?: boolean;
	} = {},
): Layout {
	const base = realpathSync(mkdtempSync(join("/tmp", "fc-trash-core.")));
	roots.push(base);
	const root = join(base, "Projects", "com.lveditor.draft");
	const draft = join(root, "fishcut-test-x");
	mkdirSync(draft, { recursive: true });
	if (o.rootMeta !== false)
		writeFileSync(
			join(root, "root_meta_info.json"),
			JSON.stringify({
				all_draft_store: [],
				...(o.rootPath === null ? {} : { root_path: o.rootPath ?? root }),
			}),
		);
	if (o.meta !== null)
		writeFileSync(
			join(draft, "draft_meta_info.json"),
			JSON.stringify(o.meta ?? { draft_name: "x" }),
		);
	return { base, root, draft };
}

function refusal(draft: string): DraftTrashRefusal {
	try {
		checkTrashTarget(draft);
	} catch (error) {
		if (error instanceof DraftTrashRefusal) return error;
		throw error;
	}
	throw new Error("expected a refusal");
}

describe("checkTrashTarget", () => {
	test("a draft directly in a drafts root that names itself passes, with its real path", () => {
		const l = layout();
		expect(checkTrashTarget(l.draft)).toEqual({
			draft: l.draft,
			root: l.root,
		});
	});

	test("a draft that is not there is `missing`", () => {
		const l = layout();
		expect(refusal(join(l.root, "gone")).code).toBe("missing");
	});

	test("a symbolic link as the draft is refused, also one that points at a good draft", () => {
		const l = layout();
		const link = join(l.root, "link-to-draft");
		symlinkSync(l.draft, link);
		expect(refusal(link).code).toBe("target_invalid");
	});

	test("a symbolic link on the way to the draft is refused", () => {
		const l = layout();
		const alias = join(l.base, "alias");
		symlinkSync(l.root, alias);
		expect(refusal(join(alias, "fishcut-test-x")).code).toBe("target_invalid");
	});

	test("a file, or a draft one level too deep, is refused", () => {
		const l = layout();
		writeFileSync(join(l.root, "a-file"), "x");
		expect(refusal(join(l.root, "a-file")).code).toBe("target_invalid");
		const deep = join(l.draft, "Timelines");
		mkdirSync(deep);
		writeFileSync(join(deep, "draft_meta_info.json"), "{}");
		expect(refusal(deep).code).toBe("target_invalid");
	});

	test("a folder that is not in a folder named com.lveditor.draft is refused", () => {
		const l = layout();
		const other = join(l.base, "Projects", "other-folder");
		mkdirSync(join(other, "d"), { recursive: true });
		writeFileSync(
			join(other, "root_meta_info.json"),
			`{"root_path":"${other}"}`,
		);
		writeFileSync(join(other, "d", "draft_meta_info.json"), "{}");
		expect(refusal(join(other, "d")).code).toBe("target_invalid");
	});

	test("the drafts root is refused without root_meta_info.json, with a damaged one, or with one that names no root_path", () => {
		expect(refusal(layout({ rootMeta: false }).draft).code).toBe(
			"target_invalid",
		);
		const damaged = layout();
		writeFileSync(join(damaged.root, "root_meta_info.json"), "{ not json");
		expect(refusal(damaged.draft).code).toBe("target_invalid");
		expect(refusal(layout({ rootPath: null }).draft).code).toBe(
			"target_invalid",
		);
	});

	test("a root_path that is another folder, or does not exist, is refused", () => {
		const l = layout({ rootPath: "/tmp/not-this-folder-fishcut" });
		expect(refusal(l.draft).code).toBe("target_invalid");
		const m = layout();
		writeFileSync(
			join(m.root, "root_meta_info.json"),
			JSON.stringify({ root_path: m.base }),
		);
		expect(refusal(m.draft).code).toBe("target_invalid");
	});

	test("a root_path that reaches the folder through a symbolic link still names it", () => {
		const l = layout();
		const alias = join(l.base, "root-alias");
		symlinkSync(l.root, alias);
		writeFileSync(
			join(l.root, "root_meta_info.json"),
			JSON.stringify({ root_path: alias }),
		);
		expect(checkTrashTarget(l.draft).draft).toBe(l.draft);
	});

	test("a draft without draft_meta_info.json, or with one that cannot be read, is refused", () => {
		expect(refusal(layout({ meta: null }).draft).code).toBe("target_invalid");
		const l = layout();
		writeFileSync(join(l.draft, "draft_meta_info.json"), "{ not json");
		expect(refusal(l.draft).code).toBe("target_invalid");
		writeFileSync(join(l.draft, "draft_meta_info.json"), "[1]");
		expect(refusal(l.draft).code).toBe("target_invalid");
	});

	test("a draft in CapCut's cloud is refused; an empty or zero entry is not a cloud entry", () => {
		for (const id of ["abc123", 12345, true])
			expect(
				refusal(layout({ meta: { tm_draft_cloud_entry_id: id } }).draft).code,
			).toBe("cloud_synced");
		for (const id of ["", "0", 0, null])
			expect(
				checkTrashTarget(
					layout({ meta: { tm_draft_cloud_entry_id: id } }).draft,
				).draft,
			).toContain("fishcut-test-x");
	});
});

describe("the record that a draft went to the Trash", () => {
	test("counts while the folder is gone, and stops counting when it is put back", () => {
		const l = layout();
		const project = join(l.base, "data", "capcut-drafts", "k");
		mkdirSync(project, { recursive: true });
		expect(readDraftTrashed(project, l.draft)).toBeUndefined();
		writeDraftTrashed(project, l.draft, new Date("2026-12-08T10:00:00Z"));
		// the folder is still there: the record says nothing yet
		expect(readDraftTrashed(project, l.draft)).toBeUndefined();
		const trash = join(l.base, "trash");
		mkdirSync(trash);
		renameSync(l.draft, join(trash, "fishcut-test-x"));
		expect(readDraftTrashed(project, l.draft)?.at).toBe(
			"2026-12-08T10:00:00.000Z",
		);
		// put back: not trashed any more
		renameSync(join(trash, "fishcut-test-x"), l.draft);
		expect(readDraftTrashed(project, l.draft)).toBeUndefined();
	});

	test("a record of another draft, or one that is not a record, is ignored", () => {
		const l = layout();
		const project = join(l.base, "p");
		mkdirSync(project);
		writeDraftTrashed(project, join(l.root, "other"), new Date());
		rmSync(l.draft, { recursive: true });
		expect(readDraftTrashed(project, l.draft)).toBeUndefined();
		writeFileSync(join(project, DRAFT_TRASHED_FILE), "{ not json");
		expect(readDraftTrashed(project, l.draft)).toBeUndefined();
	});

	test("a write into a trashed draft is refused as `draft_missing` with that reason, with or without a source", () => {
		const l = layout();
		const project = join(l.base, "p");
		mkdirSync(project);
		const link = {
			schema: "fishcut.capcut-draft-link" as const,
			draft: l.draft,
			timeline_sha256: "",
			source: join(l.base, "somewhere-else"),
		};
		writeDraftTrashed(project, l.draft, new Date("2026-12-08T10:00:00Z"));
		rmSync(l.draft, { recursive: true });
		let caught: unknown;
		try {
			readDraftGround(link, project);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(DraftSyncError);
		expect((caught as DraftSyncError).code).toBe("draft_missing");
		expect((caught as DraftSyncError).message).toContain("Trash");
		// without the project folder (no record to read) it is the plain missing draft
		try {
			readDraftGround(link);
		} catch (error) {
			expect((error as DraftSyncError).message).not.toContain("Trash");
		}
	});
});
