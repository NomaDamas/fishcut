// A deterministic reviewer for tests of the review loop (#778). No model and no network: it reads the document
// JSON only and fixes one seeded defect per round, in this order:
//   1. a text segment whose words hold a known typo (TYPOS) -> text.set_content with the fixed words
//   2. a visual text segment at opacity 0 (it cannot be seen) -> segment.set_transform opacity 1
// Each fix resolves the open notes anchored to that segment. With no defect left it answers done.
// `mode` turns it into the bad reviewers the error tests need.
import type { Command } from "../../commands/index.ts";
import type { Segment, VideoDocument } from "../../document/index.ts";
import type { ReviewInput, ReviewProposal } from "../../review/index.ts";

export const TYPOS: { readonly [wrong: string]: string } = {
	안녕하새요: "안녕하세요",
};

export type FakeReviewerMode =
	/** fix one defect per round, then done */
	| "fix"
	/** propose an overlapping move the document check rejects, in round 2 */
	| "reject-round-2"
	/** the same bad batch in round 1 */
	| "reject"
	/** never say done: always propose a harmless change */
	| "never-done"
	/** propose nothing and never say done */
	| "silent";

function textSegments(
	doc: VideoDocument,
): { segment: Segment; text: string }[] {
	const out: { segment: Segment; text: string }[] = [];
	for (const track of doc.tracks)
		for (const segment of track.segments) {
			const asset = doc.assets.find((a) => a.id === segment.asset_id);
			if (asset?.kind === "text" && typeof asset.props.text === "string")
				out.push({ segment, text: asset.props.text });
		}
	return out;
}

function resolveFor(input: ReviewInput, segmentId: string, text: string) {
	return input.open_notes
		.filter((n) => n.anchor?.segment_id === segmentId)
		.map((n) => ({ note_id: n.id, text }));
}

export function fakeReview(
	input: ReviewInput,
	mode: FakeReviewerMode = "fix",
): ReviewProposal {
	const doc = input.document;
	if (mode === "silent") return { commands: [], summary: "nothing to say" };
	if (mode === "never-done") {
		const first = textSegments(doc)[0];
		if (!first) return { commands: [] };
		return {
			commands: [
				{
					type: "segment.set_transform",
					params: {
						segment_id: first.segment.id,
						props: { x: (input.round % 2) * 0.01 + 0.01 },
					},
				},
			],
			summary: `nudge round ${input.round}`,
		};
	}
	if ((mode === "reject-round-2" && input.round === 2) || mode === "reject") {
		// two captions on one track at the same time: the document check rejects the batch
		const [a, b] = textSegments(doc).filter((t) =>
			t.segment.id.startsWith("cap_"),
		);
		if (a && b)
			return {
				commands: [
					{
						type: "segment.move",
						params: { segment_id: b.segment.id, at_us: a.segment.at_us },
					},
				],
				summary: "a bad batch",
			};
	}
	for (const { segment, text } of textSegments(doc)) {
		const wrong = Object.keys(TYPOS).find((w) => text.includes(w));
		if (wrong) {
			const fixed = text.replaceAll(wrong, TYPOS[wrong] as string);
			const commands: Command[] = [
				{
					type: "text.set_content",
					params: { segment_id: segment.id, text: fixed },
				},
			];
			return {
				commands,
				resolve: resolveFor(input, segment.id, `오타 "${wrong}" 고침`),
				summary: `${segment.id}: typo ${wrong}`,
			};
		}
	}
	for (const { segment } of textSegments(doc)) {
		if (segment.props.opacity === 0)
			return {
				commands: [
					{
						type: "segment.set_transform",
						params: { segment_id: segment.id, props: { opacity: 1 } },
					},
				],
				resolve: resolveFor(input, segment.id, "보이지 않던 글자를 보이게 함"),
				summary: `${segment.id}: opacity 0`,
			};
	}
	return { commands: [], done: true, summary: "no defect left" };
}
