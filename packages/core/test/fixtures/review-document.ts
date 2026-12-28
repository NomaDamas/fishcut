// A document for the review list, notes and the review loop (#766, #680, #778): two script lines with aligned
// words, a caption per line bound to the line's words, and a free text segment before them. The first caption
// carries a seeded typo ("안녕하새요") the review loop tests fix.

import {
	type Command,
	CommandRunner,
	createDefaultCommands,
} from "../../commands/index.ts";
import {
	createDocument,
	deepFreeze,
	type VideoDocument,
} from "../../document/index.ts";
import { kinds } from "./sample-document.ts";

const runner = new CommandRunner(kinds, createDefaultCommands());

function ok(doc: VideoDocument, input: Command[]): VideoDocument {
	const r = runner.apply(doc, input, { actor: "ai" });
	if (!r.ok) throw new Error(JSON.stringify(r.errors));
	return r.doc;
}

/**
 * The batch that builds the document from an empty one: two script lines, a caption per line bound to the
 * line's words, and a free text segment before them. Plain command JSON, so the CLI tests send the same batch.
 */
export const REVIEW_COMMANDS: readonly Command[] = [
	{
		type: "script.set",
		params: {
			lines: [
				{ id: "l1", text: "안녕하새요 여러분" },
				{ id: "l2", text: "오늘은 편집" },
			],
		},
	},
	{ type: "track.add", params: { id: "trk_cap", type: "visual", layer: 1 } },
	{ type: "track.add", params: { id: "trk_top", type: "visual", layer: 2 } },
	...["l1", "l2"].map((l, i) => ({
		type: "segment.add",
		params: {
			track_id: "trk_cap",
			id: `cap_${l}`,
			asset: {
				id: `txt_${l}`,
				kind: "text",
				props: { text: l === "l1" ? "안녕하새요 여러분" : "오늘은 편집" },
			},
			at_us: 1_000_000 + i * 2_000_000,
			duration_us: 2_000_000,
		},
	})),
	{
		type: "segment.add",
		params: {
			track_id: "trk_top",
			id: "intro",
			asset: { id: "txt_intro", kind: "text", props: { text: "인트로" } },
			at_us: 0,
			duration_us: 1_000_000,
		},
	},
	...["l1", "l2"].map((l) => ({
		type: "segment.set_anchors",
		params: {
			segment_id: `cap_${l}`,
			start: { word_id: `${l}.w1`, edge: "start" },
			end: { word_id: `${l}.w2`, edge: "end" },
		},
	})),
	{
		type: "script.set_word_times",
		params: {
			times: [
				{ word_id: "l1.w1", start_us: 1_000_000, end_us: 1_800_000 },
				{ word_id: "l1.w2", start_us: 1_900_000, end_us: 2_800_000 },
				{ word_id: "l2.w1", start_us: 3_000_000, end_us: 3_600_000 },
				{ word_id: "l2.w2", start_us: 3_700_000, end_us: 4_500_000 },
			],
		},
	},
];

/** The second seeded defect (the first is the typo): the second caption cannot be seen (opacity 0). */
export const SEEDED_DEFECT_COMMANDS: readonly Command[] = [
	{
		type: "segment.set_transform",
		params: { segment_id: "cap_l2", props: { opacity: 0 } },
	},
];

export function reviewDocument(): VideoDocument {
	return ok(deepFreeze(createDocument({ name: "review" })), [
		...REVIEW_COMMANDS,
	]);
}
