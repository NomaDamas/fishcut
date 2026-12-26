// A video's own readings (`script.readings`, #2168) ride in fishcut.json with the script: the draft CapCut reads
// (draft_info.json and the files next to it) is byte-equal with or without them, and they come back on import.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VideoDocument } from "../document/index.ts";
import { documentToDraft, draftToDocument } from "./document.ts";
import { readDraftFolder } from "./draft/draft-folder.ts";
import { serializeJson } from "./json-lossless.ts";
import { NAMESPACE_FILE } from "./namespace.ts";
import { writeSyntheticDrafts } from "./synthetic-drafts.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-readings-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function imported(): {
	draft: ReturnType<typeof readDraftFolder>;
	doc: VideoDocument;
} {
	writeSyntheticDrafts(temp);
	const draft = readDraftFolder(join(temp, "synthetic-basic"));
	const { doc } = draftToDocument(draft, {
		media: () => ({ rel: "media/fixture.mp4", sha256: "a".repeat(64) }),
	});
	return { draft, doc };
}

describe("script.readings in the CapCut namespace", () => {
	test("the draft files other than fishcut.json do not change, and the readings come back", () => {
		const { draft, doc } = imported();
		const lines = [
			{
				id: "l1",
				text: "API 2~3배",
				words: [
					{ id: "w1", text: "API" },
					{ id: "w2", text: "2~3배" },
				],
			},
		];
		const plain: VideoDocument = { ...doc, script: { lines } };
		const withReadings: VideoDocument = {
			...doc,
			script: {
				lines,
				readings: [
					{ written: "API", spoken: "에이 피 아이" },
					{ written: "2~3배", spoken: "이삼 배" },
				],
			},
		};
		const a = documentToDraft(plain, draft);
		const b = documentToDraft(withReadings, draft);
		const others = (o: typeof a) =>
			o.files
				.filter((f) => f.path !== NAMESPACE_FILE)
				.map(
					(f) =>
						`${f.path}:${f.kind === "json" ? serializeJson(f.doc) : f.kind}`,
				);
		expect(others(b)).toEqual(others(a));
		expect(b.files.some((f) => f.path === NAMESPACE_FILE)).toBe(true);
		// back from the namespace file: the same readings
		const reread = draftToDocument(b, {
			media: () => ({ rel: "media/fixture.mp4", sha256: "a".repeat(64) }),
		});
		expect(reread.doc.script.readings).toEqual(withReadings.script.readings);
	});
});
