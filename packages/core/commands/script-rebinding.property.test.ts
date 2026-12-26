import { expect, test } from "bun:test";
import { findSegment } from "../document/index.ts";
import { kinds, sampleDocument } from "../test/fixtures/sample-document.ts";
import { CommandRunner, createDefaultCommands } from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const text = (prefix: string, count: number) =>
	Array.from({ length: count }, (_, i) => prefix + (i + 1)).join(" ");

// 3bc0c59be (#682): a rewritten line could leave a placed caption pointing at obsolete word IDs or ending partway through the new line.
test("captions bound to whole script lines follow their replacements independently", () => {
	for (const original of [1, 2, 4, 7]) {
		for (const translated of [1, 3, 5, 8]) {
			const setup = runner.apply(sampleDocument(), [
				{
					type: "script.set",
					params: {
						lines: [
							{ id: "source", text: text("old", original) },
							{ id: "other", text: "unrelated" },
						],
					},
				},
				{
					type: "segment.set_anchors",
					params: {
						segment_id: "seg_title",
						start: { word_id: "source.w1", edge: "start", offset_us: -12_345 },
						end: {
							word_id: `source.w${original}`,
							edge: "end",
							offset_us: 54_321,
						},
					},
				},
			]);
			if (!setup.ok) throw new Error(JSON.stringify(setup.errors));
			const replacement = runner.apply(setup.doc, {
				type: "script.set",
				params: {
					lines: [
						{ id: "other", text: "unrelated" },
						{ id: "source", text: text("new", translated) },
					],
				},
			});
			if (!replacement.ok) throw new Error(JSON.stringify(replacement.errors));
			const words = replacement.doc.script.lines.find(
				(line) => line.id === "source",
			)?.words;
			expect(words).toHaveLength(translated);
			const first = words?.at(0);
			const last = words?.at(-1);
			if (!first || !last) throw new Error("the replacement line has no words");
			expect(
				findSegment(replacement.doc, "seg_title")?.segment.anchors,
			).toEqual({
				start: { word_id: first.id, edge: "start", offset_us: -12_345 },
				end: { word_id: last.id, edge: "end", offset_us: 54_321 },
			});
		}
	}
});
