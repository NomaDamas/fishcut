// `draft.link` (glossary 초안 연결, 소리 기록, #1533): the link, its sounds and the document check.
import { describe, expect, test } from "bun:test";
import {
	type DraftSound,
	parseDocument,
	serializeDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import type { Json } from "../kernel/index.ts";
import { kinds, sampleDocument } from "../test/fixtures/sample-document.ts";
import { type Command, CommandRunner, createDefaultCommands } from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const DRAFT =
	"/fake/Movies/CapCut/User Data/Projects/com.lveditor.draft/fake-draft";
const SHA = "c".repeat(64);

const sound = (key: string, over: Partial<DraftSound> = {}): DraftSound => ({
	key,
	name: `fake ${key}`,
	path: `/fake/${key}.wav`,
	sha256: SHA,
	origin: "file",
	recorded_at: "2026-11-19T10:00:00.000Z",
	...over,
});

const link = (
	sounds: readonly DraftSound[],
	over: { [k: string]: unknown } = {},
): Command => ({
	type: "draft.link",
	params: {
		path: DRAFT,
		name: "fake-draft",
		draft_id: "FAKE-ID",
		linked_at: "2026-11-19T10:00:00.000Z",
		sounds: sounds as unknown as Json,
		...over,
	},
});

function ok(doc: VideoDocument, c: Command): VideoDocument {
	const r = runner.apply(doc, c, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}

describe("draft.link", () => {
	test("a first call links the draft and records its sounds", () => {
		const doc = ok(sampleDocument(), link([sound("a"), sound("b")]));
		expect(doc.draft_links).toEqual([
			{
				path: DRAFT,
				name: "fake-draft",
				draft_id: "FAKE-ID",
				linked_at: "2026-11-19T10:00:00.000Z",
				sounds: [sound("a"), sound("b")],
			},
		]);
	});

	test("a later call keeps the first times, updates a known key and adds a new one; nothing is removed", () => {
		let doc = ok(sampleDocument(), link([sound("a"), sound("b")]));
		doc = ok(
			doc,
			link(
				[
					sound("a", {
						origin: "library",
						source: { id: "mix_1", license: "Fake License" },
						recorded_at: "2027-01-01T00:00:00.000Z",
					}),
					sound("c", { recorded_at: "2027-01-01T00:00:00.000Z" }),
				],
				{ linked_at: "2027-01-01T00:00:00.000Z" },
			),
		);
		const l = doc.draft_links?.[0];
		expect(l?.linked_at).toBe("2026-11-19T10:00:00.000Z");
		expect(l?.sounds.map((s) => s.key)).toEqual(["a", "b", "c"]);
		expect(l?.sounds[0]).toMatchObject({
			origin: "library",
			source: { id: "mix_1" },
			recorded_at: "2026-11-19T10:00:00.000Z",
		});
		expect(l?.sounds[2]?.recorded_at).toBe("2027-01-01T00:00:00.000Z");
	});

	test("the same facts again leave the document as it was (no history entry)", () => {
		const doc = ok(sampleDocument(), link([sound("a")]));
		const again = runner.apply(
			doc,
			link([sound("a", { recorded_at: "2030-01-01T00:00:00.000Z" })], {
				linked_at: "2030-01-01T00:00:00.000Z",
			}),
			{ actor: "ai" },
		);
		expect(again.ok && again.doc).toBe(doc);
	});

	test("two drafts are two links", () => {
		let doc = ok(sampleDocument(), link([sound("a")]));
		doc = ok(doc, link([sound("a")], { path: `${DRAFT}-v2`, name: "v2" }));
		expect(doc.draft_links?.map((l) => l.name)).toEqual(["fake-draft", "v2"]);
	});

	test("the result reports the project as changed (the draft link is a document change)", () => {
		const before = sampleDocument();
		const r = runner.apply(before, link([sound("a")]), { actor: "ai" });
		expect(r.ok && Object.keys(r.changes)).toEqual([before.id]);
	});

	test("a bad call is refused with the document check's path", () => {
		const bad = (sounds: unknown, over: { [k: string]: unknown } = {}) =>
			runner.apply(sampleDocument(), link(sounds as DraftSound[], over), {
				actor: "ai",
			});
		expect(bad("not a list").ok).toBe(false);
		expect(bad([{ name: "no key" }]).ok).toBe(false);
		const origin = bad([sound("a", { origin: "wrong" as never })]);
		expect(!origin.ok && origin.errors[0]?.path).toBe(
			"draft_links[0].sounds[0].origin",
		);
		const sha = bad([sound("a", { sha256: "XYZ" })]);
		expect(!sha.ok && sha.errors[0]?.path).toBe(
			"draft_links[0].sounds[0].sha256",
		);
		expect(bad([sound("a")], { path: "relative/draft" }).ok).toBe(false);
		expect(bad([sound("a")], { extra: 1 }).ok).toBe(false);
		expect(bad([sound("a"), sound("a")]).ok).toBe(false);
	});

	test("the field survives a save and a read", () => {
		const doc = ok(sampleDocument(), link([sound("a")]));
		const read = parseDocument(serializeDocument(doc), { kinds });
		expect(read.ok && read.doc.draft_links).toEqual(doc.draft_links);
	});

	test("an unknown field of a link or a sound is refused", () => {
		const doc = JSON.parse(
			serializeDocument(ok(sampleDocument(), link([sound("a")]))),
		);
		doc.draft_links[0].extra = 1;
		doc.draft_links[0].sounds[0].mood = "calm";
		doc.draft_links[0].sounds[0].source = { license: "x", price: 1 };
		const r = parseDocument(JSON.stringify(doc), { kinds });
		expect(!r.ok && r.errors.map((e) => e.code)).toEqual([
			"unknown_field",
			"unknown_field",
			"unknown_field",
		]);
	});
});
