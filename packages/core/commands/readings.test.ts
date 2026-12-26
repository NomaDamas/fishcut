// script.set_reading: a video's own readings (#2168).
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	deepFreeze,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import { mergeReadings, spokenText } from "../providers/speech/readings.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import { type Command, CommandRunner, createDefaultCommands } from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

function ok(doc: VideoDocument, input: Command | Command[]) {
	const r = runner.apply(doc, input, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	expect(validateDocument(r.doc, kinds)).toEqual([]);
	return r.doc;
}

function scripted(): VideoDocument {
	return ok(deepFreeze(createDocument({ name: "t" })), {
		type: "script.set",
		params: {
			lines: [
				{ id: "l1", text: "API 2~3배 빨라요" },
				{ id: "l2", text: "GPU 24시간을 돌려요" },
			],
		},
	});
}

// covers(command): script-reading
describe("script.set_reading", () => {
	test("sets a reading in the document and the synthesis text follows it", () => {
		let doc = scripted();
		expect(doc.script.readings).toBeUndefined();
		doc = ok(doc, {
			type: "script.set_reading",
			params: { written: "24시간", spoken: "하루" },
		});
		expect(doc.script.readings).toEqual([
			{ written: "24시간", spoken: "하루" },
		]);
		const dict = mergeReadings("ko", { project: doc.script.readings });
		expect(spokenText(doc.script.lines[1]?.text ?? "", "ko", dict)).toContain(
			"하루을 돌려요",
		);
	});

	test("the same written form (case and spaces ignored) is replaced, spoken absent removes it", () => {
		let doc = scripted();
		doc = ok(doc, {
			type: "script.set_reading",
			params: { written: "gpu", spoken: "지피유" },
		});
		doc = ok(doc, {
			type: "script.set_reading",
			params: { written: " GPU ", spoken: "쥐피유" },
		});
		expect(doc.script.readings).toEqual([{ written: "GPU", spoken: "쥐피유" }]);
		doc = ok(doc, { type: "script.set_reading", params: { written: "GPU" } });
		// no readings left: the field is gone, the document is as before
		expect("readings" in doc.script).toBe(false);
	});

	test("script.set keeps the readings and the lines' words are untouched", () => {
		let doc = scripted();
		doc = ok(doc, {
			type: "script.set_reading",
			params: { written: "API", spoken: "에이 피 아이" },
		});
		const lines = doc.script.lines;
		doc = ok(doc, {
			type: "script.set",
			params: {
				lines: [
					...lines.map((l) => ({ id: l.id, text: l.text })),
					{ id: "l3", text: "끝" },
				],
			},
		});
		expect(doc.script.readings).toEqual([
			{ written: "API", spoken: "에이 피 아이" },
		]);
		doc = ok(doc, {
			type: "script.insert_line",
			params: { text: "또", after: "l1" },
		});
		expect(doc.script.readings?.length).toBe(1);
	});

	test("refuses an empty or multi-line reading", () => {
		const doc = scripted();
		for (const params of [
			{ written: "", spoken: "a" },
			{ written: "a", spoken: "" },
			{ written: "a", spoken: "b\nc" },
			{ written: "a", spoken: 3 },
		]) {
			const r = runner.apply(
				doc,
				{ type: "script.set_reading", params } as Command,
				{ actor: "human" },
			);
			expect(r.ok, JSON.stringify(params)).toBe(false);
		}
	});

	test("one undoable entry per call and a reading changes the document (diff)", () => {
		const doc = scripted();
		const r = runner.apply(
			doc,
			{
				type: "script.set_reading",
				params: { written: "API", spoken: "에이피아이" },
			},
			{ actor: "human" },
		);
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.changed_ids).toEqual([doc.id]);
	});
});
