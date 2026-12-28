// A draft whose `fishcut.json` this code cannot read (another version, another schema, not JSON) (#1477). The import
// leaves the file aside; a write would rebuild the namespace from the document and so drop the file's values. The
// codec refuses the write instead. All values plainly fake.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import type { VideoDocument } from "../document/index.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import {
	DraftNamespaceUnknown,
	documentToDraft,
	draftToDocument,
} from "./document.ts";
import { readDraftFolder } from "./draft/draft-folder.ts";
import { writeSyntheticDrafts } from "./synthetic-drafts.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-ns-version-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const runner = new CommandRunner(kinds, createDefaultCommands());
let n = 0;

/** A copy of the synthetic draft with `text` as its fishcut.json (none when undefined). */
function draftWith(text: string | undefined) {
	const dir = join(temp, `d${n++}`);
	writeSyntheticDrafts(dir);
	const root = join(dir, "synthetic-basic");
	if (text !== undefined) writeFileSync(join(root, "fishcut.json"), text);
	const draft = readDraftFolder(root);
	const { doc } = draftToDocument(draft, { media: () => undefined });
	return {
		draft,
		doc: JSON.parse(JSON.stringify(doc)) as VideoDocument,
	};
}

const future = `${JSON.stringify(
	{
		schema: "fishcut.capcut-namespace",
		version: 2,
		segments: { X: { props: { a_later_field: 1 } } },
	},
	null,
	2,
)}\n`;

// #1477 (9a4eb3896, 7744a74ba): every future-version namespace remains readable as a draft and is preserved on refused writes.
test("future namespace versions survive repeated write attempts with their unknown data intact", () => {
	for (let version = 2; version < 70; version *= 2) {
		const bytes = JSON.stringify({
			schema: "fishcut.capcut-namespace",
			version,
			unknown: Array.from({ length: version }, (_, i) => i),
		});
		const { draft, doc } = draftWith(bytes);
		for (let attempt = 0; attempt < 2; attempt++) {
			const edit = runner.apply(
				doc,
				{ type: "document.set_name", params: { name: `rename-${attempt}` } },
				{ actor: "human" },
			);
			if (!edit.ok) throw new Error(JSON.stringify(edit.errors));
			expect(() => documentToDraft(edit.doc, draft)).toThrow(
				DraftNamespaceUnknown,
			);
			expect(() => documentToDraft(edit.doc, draft)).toThrow(
				`its version is ${version}`,
			);
			expect(readFileSync(join(draft.root, "fishcut.json"), "utf8")).toBe(
				bytes,
			);
		}
	}
});

describe("a fishcut.json this code cannot read refuses the write (#1477)", () => {
	for (const [what, text, says] of [
		["another version", future, "2"],
		[
			"another schema",
			`${JSON.stringify({ schema: "someone-else", version: 1 })}\n`,
			"someone-else",
		],
		["not JSON", "not json at all\n", "JSON"],
	] as const) {
		test(`${what}: the codec refuses instead of dropping the file`, () => {
			const { draft, doc } = draftWith(text);
			// a rename shows in CapCut's own files, so the write is a real one
			const r = runner.apply(
				doc,
				{ type: "document.set_name", params: { name: "fishcut-test-x" } },
				{ actor: "human" },
			);
			if (!r.ok) throw new Error(JSON.stringify(r.errors));
			let out: ReturnType<typeof documentToDraft> | undefined;
			let error: unknown;
			try {
				out = documentToDraft(r.doc, draft);
			} catch (e) {
				error = e;
			}
			expect(
				out?.files.some((f) => f.path === "fishcut.json") ?? "refused",
			).toBe("refused");
			expect(error).toBeInstanceOf(DraftNamespaceUnknown);
			expect((error as DraftNamespaceUnknown).file).toBe(
				`${draft.root}/fishcut.json`,
			);
			expect((error as Error).message).toContain(says);
		});
	}

	test("the import still reads the draft (the file is left aside, as before)", () => {
		const { doc } = draftWith(future);
		expect(doc.tracks.length).toBeGreaterThan(0);
	});

	test("version 1 and a draft without the file write as before", () => {
		for (const text of [
			undefined,
			`${JSON.stringify({ schema: "fishcut.capcut-namespace", version: 1 }, null, 2)}\n`,
		]) {
			const { draft, doc } = draftWith(text);
			expect(() => documentToDraft(doc, draft)).not.toThrow();
		}
	});
});
