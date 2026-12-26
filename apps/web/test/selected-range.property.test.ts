import { expect, test } from "bun:test";
import { validateDocument } from "@fishcut/core/document";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import { Clipboard, DocumentEditor } from "../src/features/edit/index.ts";
import { Selection } from "../src/features/select-segment/model/selection.ts";
import { runMenuAction } from "../src/widgets/timeline/model/menu-actions.ts";
import { timelineRange } from "../src/widgets/timeline/model/range.ts";

// #1168, 6f383d871. Invoking the range action from empty space uses the selection, irrespective of where the menu opened.
test("an empty-area menu sets the range to the selected segment across track, start and length changes", async () => {
	const base = sampleDocument();
	const selection = new Selection();
	const old = timelineRange.get();
	const menuOnly = () => {
		throw new Error("a range action must not launch a dialog");
	};
	try {
		for (const duration of [500_001, 999_999, 1_500_000]) {
			const doc = {
				...base,
				tracks: base.tracks.map((t) => ({
					...t,
					segments: t.segments.map((s) => ({
						...s,
						at_us: s.at_us + duration,
						duration_us: duration,
					})),
				})),
			};
			expect(validateDocument(doc, kinds)).toEqual([]);
			const deps = {
				projectId: doc.id,
				doc: () => doc,
				selection,
				clipboard: new Clipboard(),
				editor: new DocumentEditor(doc.id),
				playheadUs: () => 97_000_000,
				openCrop: menuOnly,
				openExport: menuOnly,
				openTrim: menuOnly,
				replace: menuOnly,
			};
			for (const track of doc.tracks)
				for (const segment of track.segments) {
					selection.select(segment.id);
					for (const at_us of [0, 8_000_003]) {
						await runMenuAction(
							"range-segment",
							{
								kind: "empty",
								trackId: track.id === "trk_main" ? "trk_text" : "trk_main",
								at_us,
							},
							deps,
						);
						expect(timelineRange.get()).toEqual({
							in_us: segment.at_us,
							out_us: segment.at_us + duration,
						});
					}
				}
		}
	} finally {
		timelineRange.set(old);
	}
});
