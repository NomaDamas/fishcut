// CapCut's open-draft marker (`.locked`) stays with the folder CapCut has open (#1503): a new draft written from a
// draft that has it, and a backup of that draft, do not get it. An in-place write keeps its own folder's. Synthetic
// draft, no lsof.
import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { syntheticDrafts } from "../synthetic-drafts.ts";
import { readDraftFolder, writeDraftFolder } from "./draft-folder.ts";
import { backupDraft, draftOpenState } from "./draft-sync.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-locked-copy-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
for (const [rel, text] of Object.entries(syntheticDrafts())) {
	const file = join(temp, "src", rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text, "utf8");
}
const basic = join(temp, "src", "synthetic-basic");
writeFileSync(join(basic, ".locked"), "");

// #1503 (fca91c916): new folders and backups shed the source folder's lock while preserving its media.
test("copies of locked drafts preserve generated cache contents while dropping the open marker", () => {
	for (let count = 0; count < 5; count++) {
		const source = join(temp, `locked-src-${count}`);
		writeDraftFolder(readDraftFolder(basic), source);
		writeFileSync(join(source, ".locked"), "source");
		const names = Array.from({ length: count }, (_, i) => `cache-${i}.bin`);
		for (const name of names) writeFileSync(join(source, name), name);
		const copy = join(temp, `locked-out-${count}`);
		writeDraftFolder(readDraftFolder(source), copy);
		const backup = backupDraft(source, join(temp, `locked-backups-${count}`));
		for (const dir of [copy, backup]) {
			expect(readdirSync(dir).sort()).toEqual(
				readdirSync(source)
					.filter((name) => name !== ".locked")
					.sort(),
			);
			expect(draftOpenState(dir, []).open).toBe(false);
		}
		expect(draftOpenState(source, []).open).toBe(true);
	}
});

describe("the open-draft marker is not copied (#1503)", () => {
	test("a new draft written from a draft CapCut has open has no .locked and is not open", () => {
		expect(draftOpenState(basic, []).open).toBe(true);
		const draft = readDraftFolder(basic);
		const out = join(temp, "out-new");
		const written = writeDraftFolder(draft, out, { relocateMeta: true });
		expect(existsSync(join(out, ".locked"))).toBe(false);
		expect(written.files).toBe(draft.files.length - 1);
		expect(readdirSync(out).sort()).toEqual(
			readdirSync(basic)
				.filter((n) => n !== ".locked")
				.sort(),
		);
		expect(draftOpenState(out, []).open).toBe(false);
		// the source is untouched
		expect(existsSync(join(basic, ".locked"))).toBe(true);
	});

	test("a backup of the draft has no .locked and still matches the draft", () => {
		const dest = backupDraft(basic, join(temp, "backups"));
		expect(existsSync(join(dest, ".locked"))).toBe(false);
		expect(draftOpenState(dest, []).open).toBe(false);
		expect(existsSync(join(dest, "draft_info.json"))).toBe(true);
	});

	test("an in-place write keeps the marker of its own folder", () => {
		const own = join(temp, "own");
		writeDraftFolder(readDraftFolder(basic), own, { relocateMeta: true });
		writeFileSync(join(own, ".locked"), "");
		writeDraftFolder(readDraftFolder(own), own, { inPlace: true });
		expect(existsSync(join(own, ".locked"))).toBe(true);
	});
});
