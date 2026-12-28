// A CapCut draft project's controls are asked about the batch they would send (#1534). These tests check the "would
// send" side without a daemon: what the screen asks about is built by the function the handler sends through, so a
// verdict is about the edit the person makes. Which edits are refused is the daemon's, never written here.
import { describe, expect, test } from "bun:test";
import { CommandRunner, createDefaultCommands } from "@fishcut/core/commands";
import type { VideoDocument } from "@fishcut/core/document";
import {
	kinds,
	sampleDocument,
} from "../../../packages/core/test/fixtures/sample-document.ts";
import {
	Clipboard,
	type DocumentEditor,
	deleteAllMarkCommands,
	deleteMarkCommands,
	keyframeMarks,
} from "../src/features/edit/index.ts";
import { Selection } from "../src/features/select-segment/index.ts";
import type { CommandJson } from "../src/shared/api/index.ts";
import { segmentMenu } from "../src/widgets/timeline/lib/menu.ts";
import {
	runMenuAction,
	segmentItemEdit,
} from "../src/widgets/timeline/model/menu-actions.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());
const run = (doc: VideoDocument, c: CommandJson | CommandJson[]) => {
	const r = runner.apply(doc, c as never, { actor: "human" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
};

function itemIds(entries: ReturnType<typeof segmentMenu>): string[] {
	return entries.flatMap((e) =>
		e.kind === "item" ? [e.id, ...itemIds([...(e.submenu ?? [])])] : [],
	);
}

describe("what a control asks about is what it sends (#1534)", () => {
	test("each plain item of the clip menu sends exactly the batch the menu asks about", async () => {
		const doc = sampleDocument();
		const track = doc.tracks.find((t) =>
			t.segments.some((s) => s.id === "seg_clip_a"),
		);
		const segment = track?.segments.find((s) => s.id === "seg_clip_a");
		if (!track || !segment) throw new Error("no clip");
		const ids = itemIds(
			segmentMenu(
				{
					doc,
					playheadUs: 0,
					hasCopy: false,
					hasAttributes: false,
					range: null,
					canShowAsset: false,
					graphFor: null,
					mac: true,
					selected: segment.id,
				},
				segment,
				track,
			),
		);
		const clipboard = new Clipboard();
		let checked = 0;
		for (const id of ids) {
			const asked = segmentItemEdit(id, segment, clipboard.state.attributes);
			if (!asked) continue;
			const sent: (CommandJson | CommandJson[])[] = [];
			const editor = {
				apply: async (c: CommandJson | CommandJson[]) => {
					sent.push(c);
					return undefined;
				},
				job: async () => undefined,
				fail: () => {},
			} as unknown as DocumentEditor;
			await runMenuAction(
				id,
				{ kind: "segment", segmentId: segment.id, at_us: 0 } as never,
				{
					projectId: "p1",
					editor,
					selection: new Selection(),
					clipboard,
					doc: () => doc,
					playheadUs: () => 0,
					openExport: () => {},
					openTrim: () => {},
					openCrop: () => {},
					replace: () => {},
				},
			);
			expect({ id, sent }).toEqual({ id, sent: [asked.commands] });
			checked++;
		}
		// the menu has plain items (끄기, 반전, 회전, 지우기, 속도 효과...): the loop is not empty
		expect(checked).toBeGreaterThan(3);
	});

	test("the keyframe menu's way out removes every keyframe of the diamond's values, one batch", () => {
		let doc = sampleDocument();
		const title = () => {
			for (const t of doc.tracks)
				for (const s of t.segments) if (s.id === "seg_title") return s;
			throw new Error("no title");
		};
		const marks = keyframeMarks(title());
		expect(marks.length).toBeGreaterThan(1);
		const mark = marks[0];
		if (!mark) throw new Error("no mark");
		expect(deleteAllMarkCommands(title(), mark).length).toBeGreaterThan(
			deleteMarkCommands(title(), mark).length,
		);
		doc = run(doc, deleteAllMarkCommands(title(), mark));
		for (const prop of mark.props)
			expect(title().keyframes?.[prop] ?? []).toEqual([]);
	});
});
