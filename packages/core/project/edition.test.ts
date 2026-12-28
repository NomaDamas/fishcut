// 새 판 (#2673): the document half. The daemon's folder copy is apps/server/test/project-edition.test.ts, and the daemon
// with the CLI apps/cli/test/project-edition.e2e.test.ts.
import { describe, expect, test } from "bun:test";
import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../commands/index.ts";
import {
	createDocument,
	hashDocument,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { createDefaultKinds } from "../kinds/index.ts";
import { deriveEdition, type EditionError, editionName } from "./index.ts";

const runner = new CommandRunner(createDefaultKinds(), createDefaultCommands());

function apply(doc: VideoDocument, commands: Command[]): VideoDocument {
	const r = runner.apply(doc, commands, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors, null, 1));
	return r.doc;
}

const link = {
	path: "/drafts/invented",
	name: "invented",
	linked_at: "2026-01-02T03:04:05.000Z",
	sounds: [],
};

function video(): VideoDocument {
	const doc = apply(createDocument({ name: "터미널 쇼츠" }), [
		{ type: "frame.apply", params: { frame: "letterbox" } },
		{
			type: "script.set",
			params: {
				lines: [
					{ id: "l1", text: "터미널 한 줄로 쇼츠 만들기" },
					{ id: "l2", text: "명령 몇 개면 끝남" },
				],
			},
		},
		{
			type: "frame.set_title",
			params: {
				frame: "letterbox",
				style: "dev-demo",
				lines: ["터미널 한 줄로", "쇼츠 만들기"],
			},
		},
	]);
	return {
		...doc,
		language: "ko",
		draft_links: [link],
		capcut: { id: "TIMELINE", a_field_fishcut_does_not_know: { kept: 1 } },
		derived_from: {
			document_id: "earlier",
			path: "/earlier",
			revision: 1,
			document_hash: "a".repeat(64),
		},
	};
}

const code = (run: () => unknown): string => {
	try {
		run();
		return "ok";
	} catch (error) {
		return (error as EditionError).code;
	}
};

describe("a new edition's document", () => {
	test("keeps everything but its id, name, derived_from and draft links", () => {
		const source = video();
		const before = structuredClone(source);
		const edition = deriveEdition(source, {
			name: "터미널 쇼츠 새 판",
			id: "11111111-2222-4333-8444-555555555555",
			source: { path: "/videos/source", revision: 7 },
		});
		expect(source).toEqual(before);
		const { draft_links: _l, derived_from: _d, id, name, ...kept } = source;
		const { derived_from, id: newId, name: newName, ...rest } = edition;
		expect(rest).toEqual(kept);
		expect("draft_links" in edition).toBe(false);
		expect([newId, newName]).toEqual([
			"11111111-2222-4333-8444-555555555555",
			"터미널 쇼츠 새 판",
		]);
		expect(derived_from).toEqual({
			document_id: id,
			path: "/videos/source",
			revision: 7,
			document_hash: hashDocument(source),
			language: "ko",
		});
		expect(name).toBe("터미널 쇼츠");
		expect(validateDocument(edition, runner.kinds)).toEqual([]);
	});

	test("a project with no 조각 is refused, and says when the video is in a CapCut draft", () => {
		const empty = createDocument({ name: "빈 것" });
		const options = { name: "새 판", source: { path: "/v", revision: 0 } };
		expect(code(() => deriveEdition(empty, options))).toBe("edition_empty");
		expect(
			code(() => deriveEdition({ ...empty, draft_links: [link] }, options)),
		).toBe("edition_content_in_capcut");
	});

	test("its name counts on from the first video's", () => {
		const name = (source: string, ...taken: string[]) =>
			editionName(source, new Set([source, ...taken]));
		expect(name("가")).toBe("가 새 판");
		expect(name("가", "가 새 판")).toBe("가 새 판 2");
		expect(name("가 새 판")).toBe("가 새 판 2");
		expect(name("가 새 판 2", "가 새 판", "가 새 판 3")).toBe("가 새 판 4");
		// only the end an edition has is taken off
		expect(name("새 판 소개")).toBe("새 판 소개 새 판");
	});
});
