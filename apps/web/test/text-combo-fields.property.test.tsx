import { expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import { createDocument } from "@fishcut/core/document";
import { TEXT_COMBOS } from "@fishcut/core/templates";
import { renderToStaticMarkup } from "react-dom/server";
import { kinds } from "../../../packages/core/test/fixtures/sample-document.ts";
import { DocumentEditor } from "../src/features/edit/model/editor.ts";
import { ComboFields } from "../src/widgets/inspector/ui/ComboFields.tsx";

// 2b2d62ce4, noted by 5121feb05: the inspector lists only the selected placement's paragraphs, in reading order, for every combo.
test("the inspector lists the selected text combination once, in order, regardless of track order", () => {
	expect(TEXT_COMBOS.length).toBeGreaterThan(0);
	const runner = new CommandRunner(kinds, createDefaultCommands());
	const editor = new DocumentEditor("fixture");
	for (const combo of TEXT_COMBOS) {
		let doc = createDocument({ name: "Fixture" });
		const ids: string[][] = [];
		const labels: string[][] = [];
		for (const instance of [0, 1]) {
			const group = combo.layers.map((_, i) => `segment_${instance}_${i}`);
			const words = group.map(
				(_, i) => `Placement ${instance} paragraph ${i + 1}`,
			);
			const inserted = runner.apply(
				doc,
				{
					type: "text.insert_combo",
					params: {
						combo_id: combo.id,
						at_us: instance * 5_000_000,
						segment_ids: group,
						texts: words,
					},
				},
				{ actor: "human" },
			);
			if (!inserted.ok) throw Error(JSON.stringify(inserted.errors));
			doc = inserted.doc;
			ids.push(group);
			labels.push(words);
		}
		for (const order of [doc.tracks, [...doc.tracks].reverse()]) {
			const shuffled = { ...doc, tracks: order };
			for (const [i, group] of ids.entries())
				for (const id of group) {
					const selected = order
						.flatMap((t) => t.segments)
						.find((s) => s.id === id);
					if (!selected) throw Error("fixture segment absent");
					const html = renderToStaticMarkup(
						<ComboFields doc={shuffled} segment={selected} editor={editor} />,
					);
					const boxes = [
						...html.matchAll(/<textarea\b[^>]*>([^<]*)<\/textarea>/g),
					].map((match) => match[1]);
					expect(boxes).toEqual(labels[i] ?? []);
					expect(
						[
							...html.matchAll(
								/class="insp-combo-paragraph is-on" data-segment-id="([^"]+)"/g,
							),
						].map((m) => m[1]),
					).toEqual([id]);
				}
		}
	}
});
