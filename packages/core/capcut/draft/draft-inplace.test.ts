// writeDraftFolder with `inPlace`: the draft replaces itself through a swap, never half written (synthetic draft).
import { afterAll, describe, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSyntheticDrafts } from "../synthetic-drafts.ts";
import {
	DraftWriteRefused,
	leftoverOldFolders,
	readDraftFolder,
	writeDraftFolder,
} from "./draft-folder.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-inplace-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
writeSyntheticDrafts(join(temp, "src"));
const copy = (name: string) => {
	const dir = join(temp, name, "my-draft");
	cpSync(join(temp, "src", "synthetic-basic"), dir, { recursive: true });
	return dir;
};

describe("inPlace", () => {
	test("replaces the draft's own folder and leaves no swap folder behind", () => {
		const dir = copy("a");
		const draft = readDraftFolder(dir);
		const before = readFileSync(join(dir, "draft_info.json"), "utf8");
		const r = writeDraftFolder(draft, dir, { inPlace: true });
		expect(r.target).toBe(dir);
		expect(readFileSync(join(dir, "draft_info.json"), "utf8")).toBe(before);
		expect(readdirSync(join(temp, "a"))).toEqual(["my-draft"]);
	});

	test("refuses any other target, and without inPlace refuses the source itself", () => {
		const dir = copy("b");
		const draft = readDraftFolder(dir);
		expect(() =>
			writeDraftFolder(draft, join(temp, "b", "other"), { inPlace: true }),
		).toThrow(DraftWriteRefused);
		expect(existsSync(join(temp, "b", "other"))).toBe(false);
		expect(() => writeDraftFolder(draft, dir)).toThrow(DraftWriteRefused);
	});
});

describe("empty folders of a draft (#1416)", () => {
	test("survive a write into a new folder and an in-place write", () => {
		const dir = copy("e");
		mkdirSync(join(dir, "Resources", "nothing-yet"), { recursive: true });
		mkdirSync(join(dir, "audio_record"));
		const draft = readDraftFolder(dir);
		const out = join(temp, "e", "fishcut-test-copy");
		writeDraftFolder(draft, out);
		expect(existsSync(join(out, "Resources", "nothing-yet"))).toBe(true);
		expect(existsSync(join(out, "audio_record"))).toBe(true);
		writeDraftFolder(draft, dir, { inPlace: true });
		expect(existsSync(join(dir, "Resources", "nothing-yet"))).toBe(true);
		expect(existsSync(join(dir, "audio_record"))).toBe(true);
	});
});

// #1416 (287b58bbe): a throwing verifier restores each subset of omitted files.
test("verification failure restores every omitted member of a synthetic draft", () => {
	const removable = [
		"key_value.json",
		"draft_virtual_store.json",
		"timeline_layout.json",
	];
	for (let mask = 1; mask < 8; mask++) {
		const root = copy(`verification-${mask}`);
		const draft = readDraftFolder(root);
		const omitted = removable.filter((_, i) => mask & (1 << i));
		const before = omitted.map((name) => readFileSync(join(root, name)));
		const changed = {
			...draft,
			files: draft.files.filter((f) => !omitted.includes(f.path)),
		};
		expect(() =>
			writeDraftFolder(changed, root, {
				inPlace: true,
				check: () => {
					throw new Error("read-back unavailable");
				},
			}),
		).toThrow("read-back unavailable");
		expect(omitted.map((name) => readFileSync(join(root, name)))).toEqual(
			before,
		);
	}
});

describe("a check that throws (#1416)", () => {
	test("puts the replaced draft back and leaves nothing beside it", () => {
		const dir = copy("t1");
		const draft = readDraftFolder(dir);
		// a draft that differs from the one on disk, so a write that stayed would show
		const changed = {
			...draft,
			files: draft.files.filter((f) => f.path !== "key_value.json"),
		};
		expect(() =>
			writeDraftFolder(changed, dir, {
				inPlace: true,
				check: () => {
					throw new Error("the read-back itself failed");
				},
			}),
		).toThrow("the read-back itself failed");
		expect(existsSync(join(dir, "key_value.json"))).toBe(true);
		expect(readdirSync(join(temp, "t1"))).toEqual(["my-draft"]);
	});

	test("removes a new folder it made", () => {
		const dir = copy("t2");
		const out = join(temp, "t2", "fishcut-test-new");
		expect(() =>
			writeDraftFolder(readDraftFolder(dir), out, {
				check: () => {
					throw new Error("the read-back itself failed");
				},
			}),
		).toThrow("the read-back itself failed");
		expect(readdirSync(join(temp, "t2"))).toEqual(["my-draft"]);
	});
});

describe("staging folders a killed write left (#1416)", () => {
	// macOS gives no process an id above 99998: this one is never alive
	const dead = "99999-deadbeef";
	const live = `${process.pid}-11111111`;
	const leave = (parent: string, name: string) => {
		mkdirSync(join(parent, name));
		writeFileSync(join(parent, name, "draft_info.json"), "{}");
	};

	// #1416 (42ee12eae, 15438ca5f): cleanup depends jointly on draft name, writer liveness, and staging purpose.
	test("a generated set of interrupted writes only removes dead staging for this draft", () => {
		const dir = copy("property-staging");
		const parent = join(temp, "property-staging");
		const kept = ["my-draft"];
		for (const owner of ["my-draft", "other-draft"]) {
			for (const purpose of ["writing", "old"]) {
				for (const proc of [dead, live]) {
					const name = `.${owner}.fishcut-${purpose}-${proc}`;
					leave(parent, name);
					if (owner !== "my-draft" || purpose !== "writing" || proc !== dead)
						kept.push(name);
				}
			}
		}
		writeDraftFolder(readDraftFolder(dir), dir, { inPlace: true });
		expect(readdirSync(parent).sort()).toEqual(kept.sort());
	});

	test("a dead writer's temp folder is removed before a write of the same draft; a live writer's, another draft's and a swap folder stay", () => {
		const dir = copy("s1");
		const parent = join(temp, "s1");
		leave(parent, `.my-draft.fishcut-writing-${dead}`);
		leave(parent, `.my-draft.fishcut-old-${dead}`);
		leave(parent, `.my-draft.fishcut-writing-${live}`);
		leave(parent, `.other-draft.fishcut-writing-${dead}`);
		writeDraftFolder(readDraftFolder(dir), dir, { inPlace: true });
		// the swap folder is the draft as it was before the killed write: never removed by Fishcut, even with the draft
		// in place (that folder may have been made again by something else)
		expect(readdirSync(parent).sort()).toEqual([
			`.my-draft.fishcut-old-${dead}`,
			`.my-draft.fishcut-writing-${live}`,
			`.other-draft.fishcut-writing-${dead}`,
			"my-draft",
		]);
	});

	test("a swap folder stays when the draft itself is missing: it may be the only copy", () => {
		const dir = copy("s2");
		const parent = join(temp, "s2");
		leave(parent, `.fishcut-test-new.fishcut-writing-${dead}`);
		leave(parent, `.fishcut-test-new.fishcut-old-${dead}`);
		writeDraftFolder(readDraftFolder(dir), join(parent, "fishcut-test-new"));
		expect(readdirSync(parent).sort()).toEqual([
			`.fishcut-test-new.fishcut-old-${dead}`,
			"fishcut-test-new",
			"my-draft",
		]);
	});
});

describe("swap folders a stopped write left are found, never touched (#1478)", () => {
	const leave = (parent: string, name: string) => {
		mkdirSync(join(parent, name));
		writeFileSync(join(parent, name, "draft_info.json"), "{}");
	};

	test("a dead process's, this process's and the older pid-less name are left over; a live write's is not", () => {
		const dir = copy("o1");
		const parent = join(temp, "o1");
		// macOS gives no process an id above 99998: this one is never alive
		leave(parent, ".my-draft.fishcut-old-99999-deadbeef");
		// this process writes synchronously: none of its own writes runs while it looks
		leave(parent, `.my-draft.fishcut-old-${process.pid}-11111111`);
		leave(parent, ".my-draft.fishcut-old");
		// a write another live process may be running right now
		leave(parent, `.my-draft.fishcut-old-${process.ppid}-22222222`);
		leave(parent, ".my-draft.fishcut-writing-99999-deadbeef");
		leave(parent, ".other-draft.fishcut-old-99999-deadbeef");
		const before = readdirSync(parent).sort();
		expect(leftoverOldFolders(dir)).toEqual(
			[
				".my-draft.fishcut-old",
				`.my-draft.fishcut-old-${process.pid}-11111111`,
				".my-draft.fishcut-old-99999-deadbeef",
			]
				.map((n) => join(parent, n))
				.sort(),
		);
		expect(readdirSync(parent).sort()).toEqual(before);
	});

	test("none: an empty list, also when the draft's folder is not there", () => {
		expect(leftoverOldFolders(copy("o2"))).toEqual([]);
		expect(leftoverOldFolders(join(temp, "nowhere", "my-draft"))).toEqual([]);
	});
});
