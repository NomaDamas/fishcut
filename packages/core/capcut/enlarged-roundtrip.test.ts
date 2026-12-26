// 크게 보이기 (#1672) through a CapCut draft: the mark `props.enlarged` has no CapCut field, so it rides in
// fishcut.json (the namespace) and comes back; the picture's placement is CapCut's own transform; the title pieces
// the rule cuts around an enlarged segment (`<id>`, `<id>.2`) are ordinary segments of the draft that read back with the
// same times (the `.2` id is a new CapCut id that fishcut.json maps; a frame's tracks are found by id, so a re-read
// frame document is a limit this change does not move, docs/decisions.md 2026-11-24). All values plainly fake.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRunner, createDefaultCommands } from "../commands/index.ts";
import {
	type Segment,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import { documentToDraft, draftToDocument } from "./document.ts";
import { readDraftFolder, writeDraftFolder } from "./draft/draft-folder.ts";
import { NAMESPACE_FILE } from "./namespace.ts";
import { SYNTHETIC_MEDIA, writeSyntheticDrafts } from "./synthetic-drafts.ts";

const temp = mkdtempSync(join(tmpdir(), "capcut-enlarged-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
writeSyntheticDrafts(join(temp, "src"));

const runner = new CommandRunner(kinds, createDefaultCommands());
const media = (r: { path: string }) =>
	r.path.startsWith(`${SYNTHETIC_MEDIA}/`)
		? { rel: `media/${r.path.split("/").pop()}`, sha256: "a".repeat(64) }
		: undefined;
const N = (n: number) =>
	`5EED0010-0000-4000-8000-${n.toString(16).toUpperCase().padStart(12, "0")}`;
const PICTURE = N(1);
const CAPTION = N(3);

const seg = (doc: VideoDocument, id: string): Segment => {
	for (const t of doc.tracks)
		for (const s of t.segments) if (s.id === id) return s;
	throw new Error(`no segment ${id}`);
};

describe("a frame project's 크게 보이기 in a CapCut draft", () => {
	const draft = readDraftFolder(join(temp, "src", "synthetic-basic"));
	const imported = JSON.parse(
		JSON.stringify(draftToDocument(draft, { media }).doc),
	) as VideoDocument;

	// the picture is marked enlarged and placed like the command does; the caption is cut like the title rule cuts a line
	const split = runner.apply(
		imported,
		{
			type: "segment.split",
			params: {
				segment_id: CAPTION,
				at_us: seg(imported, CAPTION).at_us + 500_000,
				new_id: `${CAPTION}.2`,
			},
		},
		{ actor: "ai" },
	);
	if (!split.ok) throw new Error(JSON.stringify(split.errors));
	const doc: VideoDocument = {
		...split.doc,
		tracks: split.doc.tracks.map((t) => ({
			...t,
			segments: t.segments.map((s) =>
				s.id === PICTURE
					? { ...s, props: { ...s.props, enlarged: true, y: -0.25 } }
					: s,
			),
		})),
	};
	test("the edited document is valid", () => {
		expect(validateDocument(doc, kinds)).toEqual([]);
	});

	const out = documentToDraft(doc, draft);
	const dir = join(temp, "out");
	writeDraftFolder(out, dir);
	const info = readFileSync(join(dir, draft.timelinePath), "utf8");

	test("the mark is not written into CapCut's own file, the placement is", () => {
		expect(info).not.toContain("enlarged");
		const ns = JSON.parse(readFileSync(join(dir, NAMESPACE_FILE), "utf8")) as {
			segments: { [id: string]: { props?: { enlarged?: boolean } } };
		};
		expect(ns.segments[PICTURE]?.props?.enlarged).toBe(true);
	});

	test("read back: the mark and the placement are there, and the cut caption is two segments with the same times", () => {
		const back = JSON.parse(
			JSON.stringify(draftToDocument(readDraftFolder(dir), { media }).doc),
		) as VideoDocument;
		expect(validateDocument(back, kinds)).toEqual([]);
		expect(seg(back, PICTURE).props).toMatchObject({
			enlarged: true,
			y: -0.25,
		});
		// a node the core named (`<id>.2`) is a new CapCut id in the draft, which fishcut.json maps; the draft's own id
		// is the segment's id again on the way back, so the cut reads as two segments at the same times
		const ns = JSON.parse(readFileSync(join(dir, NAMESPACE_FILE), "utf8")) as {
			ids: { [core: string]: string };
		};
		const right = ns.ids[`${CAPTION}.2`];
		expect(right).toMatch(/^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/);
		if (right === undefined)
			throw new Error("the cut caption has no mapped id");
		const pairs: [string, string][] = [
			[CAPTION, CAPTION],
			[`${CAPTION}.2`, right],
		];
		for (const [was, now] of pairs)
			expect([seg(back, now).at_us, seg(back, now).duration_us]).toEqual([
				seg(doc, was).at_us,
				seg(doc, was).duration_us,
			]);
		// the other segments carry no mark
		expect("enlarged" in seg(back, CAPTION).props).toBe(false);
	});

	test("turning the mark off writes nothing into fishcut.json for it", () => {
		const off: VideoDocument = {
			...doc,
			tracks: doc.tracks.map((t) => ({
				...t,
				segments: t.segments.map((s) => {
					if (s.id !== PICTURE) return s;
					const { enlarged: _drop, ...props } = s.props;
					return { ...s, props };
				}),
			})),
		};
		const back = documentToDraft(off, draft);
		const file = back.files.find((f) => f.path === NAMESPACE_FILE);
		expect(JSON.stringify(file ?? {})).not.toContain("enlarged");
	});
});
