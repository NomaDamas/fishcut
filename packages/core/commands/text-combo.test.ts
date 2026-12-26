// text.insert_combo (glossary 글자 조합, #1162): every text of a combo on its own new 글자 track, one history entry.
import { describe, expect, test } from "bun:test";
import {
	createDocument,
	findAsset,
	type VideoDocument,
	validateDocument,
} from "../document/index.ts";
import {
	comboPlacement,
	findCombo,
	findPreset,
	TEXT_COMBOS,
	TEXT_TRACK_NAME,
} from "../templates/index.ts";
import { kinds } from "../test/fixtures/sample-document.ts";
import { CommandRunner, createDefaultCommands } from "./index.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

function apply(doc: VideoDocument, params: unknown) {
	return runner.apply(doc, { type: "text.insert_combo", params } as never, {
		actor: "human",
	});
}

const texts = (doc: VideoDocument) =>
	doc.tracks
		.filter((t) => t.segments.length > 0)
		.sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0))
		.map((t) => {
			const s = t.segments[0];
			if (!s) throw new Error("empty track");
			const a = findAsset(doc, s.asset_id);
			return { track: t.name, s, text: a?.props.text, props: a?.props };
		});

describe("text.insert_combo", () => {
	test("every combo file is a valid set of texts on a fresh document", () => {
		for (const combo of TEXT_COMBOS) {
			const r = apply(createDocument({ name: "c" }), {
				combo_id: combo.id,
				at_us: 0,
			});
			expect(r.ok, `${combo.id} ${JSON.stringify(r.ok ? "" : r.errors)}`).toBe(
				true,
			);
			if (!r.ok) continue;
			expect(validateDocument(r.doc, kinds)).toEqual([]);
			expect(texts(r.doc).length).toBe(combo.layers.length);
		}
	});

	test("the headline combo: two 글자 tracks bottom first, offsets from x, y, the preset under the layer's props, starts inside the combo", () => {
		const combo = findCombo("combo.headline");
		if (!combo) throw new Error("no combo.headline");
		const r = apply(createDocument({ name: "c" }), {
			combo_id: "combo.headline",
			at_us: 1_000_000,
			y: 0.5,
			texts: ["", "새 제목"],
		});
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		const [kicker, title] = texts(r.doc);
		expect(kicker?.track).toBe(TEXT_TRACK_NAME);
		expect(title?.track).toBe(TEXT_TRACK_NAME);
		// an empty text keeps the combo's words
		expect(kicker?.text).toBe("오늘의 소식");
		expect(title?.text).toBe("새 제목");
		expect(kicker?.s.props.y).toBe(0.37);
		expect(title?.s.props.y).toBe(0.5);
		expect(kicker?.s.at_us).toBe(1_000_000);
		expect(kicker?.s.duration_us).toBe(3_000_000);
		// 200 ms after the combo's start, ending with it
		expect(title?.s.at_us).toBe(1_200_000);
		expect(title?.s.duration_us).toBe(2_800_000);
		const preset = findPreset("sample.title");
		expect(title?.props?.style_preset).toBe("sample.title");
		expect(title?.props?.stroke_width).toBe(
			preset?.props.stroke_width as never,
		);
		expect(title?.props?.font_size).toBe(104);
		expect(title?.s.props.text_in).toBe("rise");
		expect(kicker?.props?.background_radius).toBe(14);
	});

	test("one history entry; refused for an unknown combo, too many texts and no length", () => {
		const doc = createDocument({ name: "c" });
		const r = runner.apply(
			doc,
			[
				{
					type: "text.insert_combo",
					params: { combo_id: "combo.glow", at_us: 0 },
				},
			] as never,
			{ actor: "ai" },
		);
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		expect(texts(r.doc).length).toBe(2);
		const bad = (params: unknown) => {
			const x = apply(doc, params);
			return x.ok ? "ok" : x.errors[0]?.code;
		};
		expect(bad({ combo_id: "combo.nope", at_us: 0 })).toBe("not_found");
		expect(
			bad({ combo_id: "combo.glow", at_us: 0, texts: ["a", "b", "c"] }),
		).toBe("bad_params");
		expect(bad({ combo_id: "combo.glow", at_us: 0, duration_us: 0 })).toBe(
			"bad_params",
		);
		// the second text starts 100 ms in: a 50 ms combo has no room for it
		expect(bad({ combo_id: "combo.glow", at_us: 0, duration_us: 50_000 })).toBe(
			"bad_params",
		);
	});

	test("one placement's texts are its 단락: a shared combo_group, numbered from the first layer; segment_ids name them", () => {
		const doc = createDocument({ name: "c" });
		const r = apply(doc, {
			combo_id: "combo.headline",
			at_us: 0,
			segment_ids: ["seg_kicker", "seg_title"],
		});
		if (!r.ok) throw new Error(JSON.stringify(r.errors));
		const [kicker, title] = texts(r.doc);
		expect(kicker?.s.id).toBe("seg_kicker");
		expect(title?.s.id).toBe("seg_title");
		expect(kicker?.props?.combo_id).toBe("combo.headline");
		expect(kicker?.props?.combo_paragraph).toBe(1);
		expect(title?.props?.combo_paragraph).toBe(2);
		expect(kicker?.props?.combo_group).toBe(title?.props?.combo_group as never);
		const placement = comboPlacement(r.doc, "seg_title");
		expect(placement?.combo_id).toBe("combo.headline");
		expect(
			placement?.paragraphs.map((p) => [p.paragraph, p.segment_id, p.text]),
		).toEqual([
			[1, "seg_kicker", "오늘의 소식"],
			[2, "seg_title", "제목을 입력하세요"],
		]);
		// a second placement is its own group
		const again = apply(r.doc, { combo_id: "combo.headline", at_us: 0 });
		if (!again.ok) throw new Error(JSON.stringify(again.errors));
		expect(comboPlacement(again.doc, "seg_kicker")?.paragraphs.length).toBe(2);
		// a look applied to a 단락 keeps it in the placement
		const styled = runner.apply(again.doc, {
			type: "text.apply_style",
			params: {
				segment_id: "seg_title",
				preset_id: "effect.blue-glow",
				props: { glow_color: "#4DD9FF" },
			},
		} as never);
		if (!styled.ok) throw new Error(JSON.stringify(styled.errors));
		expect(comboPlacement(styled.doc, "seg_title")?.paragraphs.length).toBe(2);
		// segment_ids must name every text
		const bad = apply(doc, {
			combo_id: "combo.headline",
			at_us: 0,
			segment_ids: ["seg_a"],
		});
		expect(bad.ok ? "ok" : bad.errors[0]?.code).toBe("bad_params");
		// a plain text is in no placement
		expect(comboPlacement(doc, "seg_nope")).toBeUndefined();
	});
});
